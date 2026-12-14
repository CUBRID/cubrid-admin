import {
  copyVolumePathKey,
  AddVolDbRequest,
  AddVolDbResponse,
  CheckDatabaseRequest,
  CheckDatabaseResponse,
  CompactDatabaseRequest,
  CompactDatabaseResponse,
  CopyDbRequest,
  CmsSuccessClientResponse,
  GetAddVolStatusResponse,
  LoadDatabaseRequest,
  LoadDatabaseResponse,
  LockDatabaseRequest,
  LockDatabaseResponse,
  GetTransactionInfoRequest,
  GetTransactionInfoResponse,
  KillTransactionRequest,
  KillTransactionResponse,
  OptimizeDatabaseRequest,
  OptimizeDatabaseResponse,
  RenameDatabaseRequest,
  StartInfoClientResponse,
  UnloadDatabaseRequest,
  UnloadInfoClientResponse,
  WarningDetail,
} from '@api-interfaces';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { DatabaseInfoService } from '@database/info/database-info.service';
import { DatabaseUserService } from '@database/user/database-user.service';
import { HaService } from '@ha';
import { listLockObjects, lockOverview, summarizeLocks } from './lock-summary';
import { isHostHaModeOnFromCubridConf } from '@util';
import { CmsConfigService } from '@cms-config/cms-config.service';
import { DatabaseConfigService } from '@database/config/database-config.service';
import { CMS_CONFNAME_CUBRID } from '@database/database.constants';
import {
  BaseService,
  HandleCmsErrors,
  Warning,
  checkCmsStatusError,
  warningFields,
} from '@common';
import { DatabaseError } from '@error/database/database-error';
import { HostService } from '@host';
import { unloadObjectTypeWarningClasses } from './unload-object-type-warning';
import { Injectable } from '@nestjs/common';
import {
  AddVolDbCmsRequest,
  CheckDatabaseCmsRequest,
  CompactDatabaseCmsRequest,
  CopyDbCmsRequest,
  GetAddVolStatusCmsRequest,
  LoadDatabaseCmsRequest,
  LockDatabaseCmsRequest,
  GetTransactionInfoCmsRequest,
  KillTransactionCmsRequest,
  OptimizeDatabaseCmsRequest,
  RenameDatabaseCmsRequest,
  UnloadDatabaseCmsRequest,
  UnloadInfoCmsRequest,
} from '@type/cms-request';
import {
  AddVolDbCmsResponse,
  CheckDatabaseCmsResponse,
  CompactDatabaseCmsResponse,
  CopyDbCmsResponse,
  GetAddVolStatusCmsResponse,
  LoadDatabaseCmsResponse,
  LockDatabaseCmsResponse,
  GetTransactionInfoCmsResponse,
  KillTransactionCmsResponse,
  OptimizeDatabaseCmsResponse,
  RenameDatabaseCmsResponse,
  UnloadDatabaseCmsResponse,
  UnloadInfoCmsResponse,
} from '@type/cms-response';

/**
 * Service for managing database management operations.
 * Handles database unloading, loading, optimization, checking, and related management tasks.
 *
 * @category Business Services
 * @since 1.0.0
 */
@Injectable()
export class DatabaseManagementService extends BaseService {
  constructor(
    hostService: HostService,
    cmsClient: CmsHttpsClientService,
    private readonly databaseInfoService: DatabaseInfoService,
    private readonly databaseUserService: DatabaseUserService,
    private readonly cmsConfigService: CmsConfigService,
    private readonly databaseConfigService: DatabaseConfigService,
    private readonly haService: HaService
  ) {
    super(hostService, cmsClient);
  }

  /**
   * optimizedb, when the target database is online, calls CMS's `_op_db_login`
   * which does a real db_login against a per-connection credential cache
   * ("conlist") on the CMS host, populated only by a prior dbmtuserlogin call —
   * not from optimizedb's own request fields. Log in first so the cache is
   * populated before running the operation. Skipped when dbuser isn't provided
   * (offline databases run through a CLI path on the CMS side that doesn't
   * need this). checkdb/compactdb never consult this cache in any mode
   * (pure CLI wrappers), so this must only be called for optimizedb.
   */
  private async loginIfCredentialsProvided(
    userId: string,
    hostUid: string,
    dbname: string,
    dbuser?: string,
    dbpasswd?: string
  ): Promise<void> {
    if (!dbuser) return;
    await this.databaseUserService.loginDatabase(userId, hostUid, dbname, dbuser, dbpasswd);
  }

  /**
   * Copy a database (CMS task: copydb).
   * volume is only included when advanced is "on" (or "y").
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param request Client request (srcdbname, destdbname, destdbpath, exvolpath, logpath, overwrite, move, advanced, volume?)
   * @returns Empty object on success
   */
  @HandleCmsErrors()
  async copyDb(
    userId: string,
    hostUid: string,
    request: CopyDbRequest
  ): Promise<CmsSuccessClientResponse & { warnings?: string[]; warningDetails?: WarningDetail[] }> {
    const response = await this.copyDbCmsResponse(userId, hostUid, request);
    checkCmsStatusError(response);
    return { success: true, ...warningFields(await this.finishCopy(userId, hostUid, request)) };
  }

  /**
   * Bookkeeping after a successful copydb. The copy did happen, so nothing
   * here fails it; what could not be done comes back as warnings for the
   * user (as for a rename, see updateAutoStartAfterRename):
   * - move=y deletes the source, so it is a rename as far as cubrid.conf and
   *   the stored logins are concerned;
   * - on an HA-configured host the copy gets `[@dest] ha_mode=off`, as a
   *   created database does — otherwise `cubrid server start` refuses it
   *   (HA mode) and it can't be deleted either.
   */
  async finishCopy(userId: string, hostUid: string, request: CopyDbRequest): Promise<Warning[]> {
    const warnings: Warning[] = [];
    if (request.move === 'y') {
      await this.bestEffort(`clear stored login of moved database ${request.srcdbname}`, () =>
        this.clearDbAliasCachesAfterRename(userId, hostUid, request.srcdbname, request.destdbname));
      warnings.push(...await this.updateAutoStartAfterRename(userId, hostUid, request.srcdbname, request.destdbname));
    }
    try {
      const conf = await this.cmsConfigService.getAllSystemParam(userId, hostUid, CMS_CONFNAME_CUBRID);
      if (isHostHaModeOnFromCubridConf(conf)) {
        await this.databaseConfigService.ensureDbHaModeOff(userId, hostUid, request.destdbname);
      }
    } catch (err: unknown) {
      this.logger.warn(`Failed to set ha_mode=off for copied database ${request.destdbname}: ${String(err)}`);
      warnings.push({ code: 'COPY_HA_MODE_NOT_SET', dbname: request.destdbname, message: `Database copied to "${request.destdbname}", but cubrid.conf could not be checked or given [@${request.destdbname}] ha_mode=off. On an HA host, add that section by hand before starting it.` });
    }
    return warnings;
  }

  private async bestEffort(what: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err: unknown) {
      this.logger.warn(`Failed to ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async copyDbCmsResponse(
    userId: string,
    hostUid: string,
    request: CopyDbRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<CopyDbCmsResponse> {
    // "Delete source" removes an HA member locally while ha_db_list and the
    // peers still name it — the reason rename and delete are blocked for HA.
    if (request.move === 'y' && (await this.databaseInfoService.effectiveHaDbForDbname(userId, hostUid, request.srcdbname))) {
      throw DatabaseError.RenameNotSupportedForHaDatabase({ dbname: request.srcdbname });
    }
    if (request.destdbname.trim() === request.srcdbname.trim()) {
      throw DatabaseError.InvalidParameter('Destination database name must be different from the source', {
        reason: 'COPY_DEST_SAME_AS_SOURCE',
        dbname: request.srcdbname,
      });
    }
    const advanced = request.advanced === 'on' || request.advanced === 'y';
    let volume: Record<string, string>[] | undefined;
    if (advanced) {
      if (!Array.isArray(request.volume) || request.volume.length === 0) {
        throw DatabaseError.InvalidParameter('Individual-volume copy requires volume mappings', {
          reason: 'COPY_VOLUME_MAPPINGS_REQUIRED',
        });
      }
      volume = [];
      const sources = new Set<string>();
      const destinations = new Set<string>();
      for (const item of request.volume) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length === 0) {
          throw DatabaseError.InvalidParameter('Invalid copy volume mapping', { reason: 'COPY_VOLUME_MAPPING_INVALID' });
        }
        for (const [source, destination] of Object.entries(item)) {
          if (!source.trim() || typeof destination !== 'string' || !destination.trim() ||
              sources.has(copyVolumePathKey(source)) || destinations.has(copyVolumePathKey(destination))) {
            throw DatabaseError.InvalidParameter('Copy volume paths must be non-empty and unique', {
              reason: 'COPY_VOLUME_PATHS_NOT_UNIQUE',
            });
          }
          sources.add(copyVolumePathKey(source));
          destinations.add(copyVolumePathKey(destination));
          // Preserve the caller's physical volume order through CMS's JSON
          // conversion, which sorts keys within an object but retains arrays.
          volume.push({ [source]: destination });
        }
      }
      // copydb formats each target file, removing whatever is there first,
      // so a target that is a source volume (its own or another volume's)
      // would destroy the source while it is being copied.
      const onSource = [...destinations].find((key) => sources.has(key));
      if (onSource) {
        throw DatabaseError.InvalidParameter(`Volume ${onSource} would be copied onto a source volume`, {
          hostUid,
          dbname: request.srcdbname,
          reason: 'COPY_VOLUME_ONTO_SOURCE',
          path: onSource,
        });
      }
    }
    await this.databaseUserService.ensureDbLogin(userId, hostUid, request.srcdbname);

    const cmsRequest: CopyDbCmsRequest = {
      task: 'copydb',
      srcdbname: request.srcdbname,
      destdbname: request.destdbname,
      destdbpath: request.destdbpath,
      exvolpath: request.exvolpath,
      logpath: request.logpath,
      overwrite: request.overwrite,
      move: request.move,
      advanced: advanced ? 'on' : request.advanced,
    };
    if (volume) {
      cmsRequest.volume = volume;
    }

    // Refused while an HA job holds the node (CMS refuses it too).
    return this.haService.withHaJobLock(userId, hostUid, (fields) => this.executeAsyncCmsJobRequest<CopyDbCmsRequest, CopyDbCmsResponse>(
      userId,
      hostUid,
      { ...cmsRequest, ...fields },
      { skipStatusCheck: true, onUuid }
    ));
  }

  async getDatabaseStartInfo(userId: string, hostUid: string): Promise<StartInfoClientResponse> {
    return this.databaseInfoService.startInfo(userId, hostUid);
  }

  /**
   * Unload a database.
   * Returns empty object on success.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing unload information
   * @returns Empty object on success
   * @throws DatabaseError If request fails or parameters are invalid
   */
  @HandleCmsErrors()
  async unloadDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: UnloadDatabaseRequest
  ): Promise<UnloadDatabaseCmsResponse['result']> {
    const response = await this.unloadDatabaseCmsResponse(userId, hostUid, dbname, request);
    // Files written, failed by CMS only on the OBJECT-type warning: no result rows.
    if (unloadObjectTypeWarningClasses(response)) return [];
    checkCmsStatusError(response);
    return response.result;
  }

  /**
   * Full CMS response for background jobs (caller checks CMS `status`, not WM error codes).
   */
  async unloadDatabaseCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: UnloadDatabaseRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<UnloadDatabaseCmsResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    let target: 'schema' | 'object' | 'both';

    if (request.isSchemaIncluded && request.isDataIncluded) {
      target = 'both';
    } else if (request.isSchemaIncluded) {
      target = 'schema';
    } else if (request.isDataIncluded) {
      target = 'object';
    } else {
      throw DatabaseError.InvalidParameter(
        'Both isSchemaIncluded and isDataIncluded cannot be false',
        {
          reason: 'UNLOAD_NOTHING_SELECTED',
          isSchemaIncluded: request.isSchemaIncluded,
          isDataIncluded: request.isDataIncluded,
        }
      );
    }

    const cmsRequest: UnloadDatabaseCmsRequest = {
      task: 'unloaddb',
      dbname: dbname,
      targetdir: request.targetdir,
      target: target,
      dbuser: request.dbuser,
      dbpasswd: request.dbpasswd,
      usehash: request.usehash,
      hashdir: request.hashdir,
      class: request.class,
      ref: request.ref,
      classonly: request.classonly,
      'as-dba': request['as-dba'],
      'skip-index-detail': request['skip-index-detail'],
      'split-schema-files': request['split-schema-files'],
      delimit: request.delimit,
      estimate: request.estimate,
      // Without a prefix the engine names its files after the name it was
      // given, which for an HA database is db@host (CMS adds the host), while
      // CMS reads the result log and writes unloaddb.info as <db>_...: the
      // result table came back empty. The database name as the prefix makes
      // both sides use <db>_..., which is also the default for the others.
      prefix: request.prefix || dbname,
      cach: request.cach,
    };

    return this.executeAsyncCmsJobRequest<UnloadDatabaseCmsRequest, UnloadDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest,
      { skipStatusCheck: true, onUuid }
    );
  }

  /**
   * Get unload information for databases on a host.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @returns UnloadInfoClientResponse Unload information without CMS envelope fields
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async getUnloadInfo(
    userId: string,
    hostUid: string
  ): Promise<UnloadInfoClientResponse> {
    const request: UnloadInfoCmsRequest = {
      task: 'unloadinfo',
    };

    const response = await this.executeCmsRequest<
      UnloadInfoCmsRequest,
      UnloadInfoCmsResponse
    >(userId, hostUid, request);

    const dataOnly = this.extractDomainData(response);

    return {
      database: dataOnly.database || [],
    };
  }

  /**
   * Load a database from schema and object files.
   * Returns empty object on success.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing load configuration
   * @returns LoadDatabaseResponse Empty object on success
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async loadDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: LoadDatabaseRequest
  ): Promise<LoadDatabaseResponse> {
    const response = await this.loadDatabaseCmsResponse(userId, hostUid, dbname, request);
    checkCmsStatusError(response);
    return { success: true };
  }

  /**
   * Full CMS response for background jobs (caller checks CMS `status`, not WM error codes).
   */
  async loadDatabaseCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: LoadDatabaseRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<LoadDatabaseCmsResponse> {
    // loaddb always runs through CMS in SA mode (see cm_job_task.cpp's
    // ts_loaddb — it rejects the request outright unless the database is
    // fully stopped), and SA-mode processes reset ha_mode to off internally
    // at startup (system_parameter.c's prm_tune_parameters). So even when
    // this database is a genuine HA member, whatever loaddb writes here
    // never replicates to its peer. Block it rather than let master/slave
    // silently diverge.
    if (await this.databaseInfoService.effectiveHaDbForDbname(userId, hostUid, dbname)) {
      throw DatabaseError.LoadNotSupportedForHaDatabase({ dbname });
    }

    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: LoadDatabaseCmsRequest = {
      task: 'loaddb',
      dbname: dbname,
      checkoption: request.checkoption,
      period: request.period,
      _DBID: request._DBID,
      _DBPASSWD: request._DBPASSWD,
      estimated: request.estimated,
      oiduse: request.oiduse,
      statisticsuse: request.statisticsuse,
      nolog: request.nolog,
      schema: request.schema,
      object: request.object,
      index: request.index,
      errorcontrolfile: request.errorcontrolfile,
      ignoreclassfile: request.ignoreclassfile,
    };

    return this.executeAsyncCmsJobRequest<LoadDatabaseCmsRequest, LoadDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest,
      { skipStatusCheck: true, onUuid }
    );
  }

  /**
   * Optimize a database.
   * Returns empty object on success.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing optional class information
   * @returns OptimizeDatabaseResponse Empty object on success
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async optimizeDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: OptimizeDatabaseRequest
  ): Promise<OptimizeDatabaseResponse> {
    const response = await this.optimizeDatabaseCmsResponse(userId, hostUid, dbname, request);
    checkCmsStatusError(response);
    return { success: true };
  }

  async optimizeDatabaseCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: OptimizeDatabaseRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<OptimizeDatabaseCmsResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);
    await this.loginIfCredentialsProvided(userId, hostUid, dbname, request.dbuser, request.dbpasswd);

    const cmsRequest: OptimizeDatabaseCmsRequest = {
      task: 'optimizedb',
      dbname: dbname,
      ...(request.classname && { classname: request.classname }),
    };

    return this.executeAsyncCmsJobRequest<OptimizeDatabaseCmsRequest, OptimizeDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest,
      { skipStatusCheck: true, onUuid }
    );
  }

  /**
   * Check a database.
   * Returns empty object on success.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing repair option
   * @returns CheckDatabaseResponse Empty object on success
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async checkDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: CheckDatabaseRequest
  ): Promise<CheckDatabaseResponse> {
    const response = await this.checkDatabaseCmsResponse(userId, hostUid, dbname, request);
    checkCmsStatusError(response);
    return { success: true };
  }

  async checkDatabaseCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: CheckDatabaseRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<CheckDatabaseCmsResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: CheckDatabaseCmsRequest = {
      task: 'checkdb',
      dbname: dbname,
      repairdb: request.repairdb,
    };

    return this.executeAsyncCmsJobRequest<CheckDatabaseCmsRequest, CheckDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest,
      { skipStatusCheck: true, onUuid }
    );
  }

  /**
   * Compact a database.
   * Returns log output if verbose is 'y', otherwise returns empty object.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing verbose option
   * @returns CompactDatabaseResponse Log output if verbose is 'y', otherwise empty object
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async compactDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: CompactDatabaseRequest
  ): Promise<CompactDatabaseResponse> {
    const response = await this.compactDatabaseCmsResponse(userId, hostUid, dbname, request);
    checkCmsStatusError(response);
    if (response.log) {
      return { success: true, log: response.log };
    }
    return { success: true };
  }

  async compactDatabaseCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: CompactDatabaseRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<CompactDatabaseCmsResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: CompactDatabaseCmsRequest = {
      task: 'compactdb',
      dbname: dbname,
      verbose: request.verbose,
    };

    return this.executeAsyncCmsJobRequest<CompactDatabaseCmsRequest, CompactDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest,
      { skipStatusCheck: true, onUuid }
    );
  }

  /**
   * Rename a database.
   * Returns start-info (db list) on success.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Current database name
   * @param request Client request containing rename configuration
   * @returns StartInfoClientResponse Latest database list (start-info) on success
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async renameDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: RenameDatabaseRequest
  ): Promise<StartInfoClientResponse & { warnings?: string[]; warningDetails?: WarningDetail[] }> {
    const response = await this.renameDatabaseCmsResponse(userId, hostUid, dbname, request);
    checkCmsStatusError(response);
    const warnings = await this.updateAutoStartAfterRename(userId, hostUid, dbname, request.rename);
    await this.bestEffort(`clear stored login after renaming ${dbname}`, () =>
      this.clearDbAliasCachesAfterRename(userId, hostUid, dbname, request.rename));
    return { ...await this.getDatabaseStartInfo(userId, hostUid), ...warningFields(warnings) };
  }

  /**
   * The physical rename is already committed: report config failure without
   * retrying it. Renames the database in `[service] server=` and its own
   * `[@dbname]` section (DatabaseConfigService.renameAutoStart); returns
   * warnings, never throws.
   */
  async updateAutoStartAfterRename(userId: string, hostUid: string, oldName: string, newName: string): Promise<Warning[]> {
    try {
      return await this.databaseConfigService.renameAutoStart(userId, hostUid, oldName, newName);
    } catch (error: unknown) {
      this.logger.warn(`Failed to update autostart after renaming ${oldName} to ${newName}: ${String(error)}`);
      return [{ code: 'RENAME_AUTOSTART_NOT_UPDATED', oldName, newName, message: `Database renamed from "${oldName}" to "${newName}", but the autostart list in cubrid.conf could not be updated. Replace the old name in [service] server, and the [@${oldName}] section header if there is one, with the new name before relying on autostart. Do not repeat the rename.` }];
    }
  }

  /**
   * Forgets the stored login profile + ensureDbLogin cache entry for both
   * the old and new name after a successful rename. Both are keyed by
   * dbname alone (see DatabaseUserService) — a dbname is just a label CUBRID
   * lets move between physical databases (rename) or be reused after a
   * delete, so without this a database could silently inherit a previous,
   * unrelated database's credentials/login state purely by ending up with
   * the same name: the old name might later be reused by a different
   * database, and the new name may have belonged to some other
   * now-gone-or-elsewhere database before this rename.
   */
  async clearDbAliasCachesAfterRename(
    userId: string,
    hostUid: string,
    oldDbname: string,
    newDbname: string
  ): Promise<void> {
    await this.databaseUserService.deleteDbProfile(userId, hostUid, oldDbname);
    if (newDbname && newDbname !== oldDbname) {
      await this.databaseUserService.deleteDbProfile(userId, hostUid, newDbname);
    }
  }

  async renameDatabaseCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: RenameDatabaseRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<RenameDatabaseCmsResponse> {
    // renamedb only renames the local databases.txt entry + volume files —
    // it has no concept of cubrid_ha.conf's ha_db_list or the HA peer, so
    // renaming an HA member here would leave the peer (and HA config) still
    // referencing the old name, breaking HA pairing.
    if (await this.databaseInfoService.effectiveHaDbForDbname(userId, hostUid, dbname)) {
      throw DatabaseError.RenameNotSupportedForHaDatabase({ dbname });
    }

    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: RenameDatabaseCmsRequest = {
      task: 'renamedb',
      dbname: dbname,
      rename: request.rename,
      exvolpath: request.exvolpath,
      advanced: request.advanced,
      forcedel: request.forcedel,
    };

    if (request.advanced === 'on' && request.volume && request.volume.length > 0) {
      const volumeMapping: { [oldPath: string]: string } = {};
      for (const item of request.volume) {
        volumeMapping[item.oldPath] = item.newPath;
      }
      cmsRequest.volume = [volumeMapping];
    }

    // Refused while an HA job holds the node (CMS refuses it too).
    return this.haService.withHaJobLock(userId, hostUid, (fields) => this.executeAsyncCmsJobRequest<RenameDatabaseCmsRequest, RenameDatabaseCmsResponse>(
      userId,
      hostUid,
      { ...cmsRequest, ...fields },
      { skipStatusCheck: true, onUuid }
    ));
  }

  /**
   * Get additional volume status for a database.
   * Returns domain-only data (CMS envelope fields removed).
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @returns GetAddVolStatusResponse Volume status information
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async getAddVolStatus(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<GetAddVolStatusResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: GetAddVolStatusCmsRequest = {
      task: 'getaddvolstatus',
      dbname: dbname,
    };

    const response = await this.executeCmsRequest<
      GetAddVolStatusCmsRequest,
      GetAddVolStatusCmsResponse
    >(userId, hostUid, cmsRequest);

    return {
      freespace: response.freespace,
      volpath: response.volpath,
    };
  }

  /**
   * Add a volume to a database.
   * Returns domain-only data (CMS envelope fields removed).
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Volume information
   * @returns AddVolDbResponse Volume addition result
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async addVolDb(
    userId: string,
    hostUid: string,
    dbname: string,
    request: AddVolDbRequest
  ): Promise<AddVolDbResponse> {
    const response = await this.addVolDbCmsResponse(userId, hostUid, dbname, request);
    checkCmsStatusError(response);
    return {
      dbname: response.dbname,
      purpose: response.purpose,
    };
  }

  async addVolDbCmsResponse(
    userId: string,
    hostUid: string,
    dbname: string,
    request: AddVolDbRequest,
    onUuid?: (uuid: string) => void | Promise<void>
  ): Promise<AddVolDbCmsResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: AddVolDbCmsRequest = {
      task: 'addvoldb',
      dbname: dbname,
      volname: request.volname,
      purpose: request.purpose,
      path: request.path,
      numberofpages: request.numberofpages,
      size_need_mb: request.size_need_mb,
    };

    return this.executeAsyncCmsJobRequest<AddVolDbCmsRequest, AddVolDbCmsResponse>(
      userId,
      hostUid,
      cmsRequest,
      { skipStatusCheck: true, onUuid }
    );
  }

  /**
   * Get lock information for a database.
   * Returns lock information including lock entries, transactions, and lock statistics.
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request (empty object, no body required)
   * @returns LockDatabaseResponse Lock information
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async lockDatabase(
    userId: string,
    hostUid: string,
    dbname: string,
    request: LockDatabaseRequest
  ): Promise<LockDatabaseResponse> {
    // lockdb takes no dbuser/dbpasswd of its own — it relies entirely on the
    // conlist cache a prior dbmtuserlogin populated.
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: LockDatabaseCmsRequest = {
      task: 'lockdb',
      dbname: dbname,
    };

    this.logger.debug(`Getting lock information for database: ${dbname}`);

    const response = await this.executeCmsRequest<
      LockDatabaseCmsRequest,
      LockDatabaseCmsResponse
    >(userId, hostUid, cmsRequest);

    // Both from one lockdb: with many locks its output runs to tens of MB, and
    // a second call would wait behind the first in the host queue.
    if (request?.summary || request?.objects) {
      return {
        ...(request.summary
          ? { summary: summarizeLocks(response.lockinfo), overview: lockOverview(response.lockinfo) }
          : {}),
        ...(request.objects ? { objects: listLockObjects(response.lockinfo) } : {}),
      };
    }

    // Return lockinfo only (CMS envelope removed)
    return {
      lockinfo: response.lockinfo,
    };
  }

  /**
   * Get transaction information for a database.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing dbuser and dbpasswd
   * @returns GetTransactionInfoResponse Transaction information
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async getTransactionInfo(
    userId: string,
    hostUid: string,
    dbname: string,
    request: GetTransactionInfoRequest
  ): Promise<GetTransactionInfoResponse> {
    // gettransactioninfo only reads its own dbuser/dbpasswd fields on CUBRID
    // < 11 (ts_get_tran_info) — on 11+ it relies on the conlist cache same
    // as lockdb/killtransaction, regardless of what's sent here.
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: GetTransactionInfoCmsRequest = {
      task: 'gettransactioninfo',
      dbname: dbname,
      dbuser: request.dbuser,
      dbpasswd: request.dbpasswd,
    };

    this.logger.debug(
      `Getting transaction information for database: ${dbname}, user: ${request.dbuser}`
    );

    const response = await this.executeCmsRequest<
      GetTransactionInfoCmsRequest,
      GetTransactionInfoCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(response);
  }

  /**
   * Kill a transaction in a database or display active transactions.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId User ID from JWT
   * @param hostUid Host UID
   * @param dbname Database name
   * @param request Client request containing type and optional parameter:
   *   - type 'd': Display active transaction (parameter not required)
   *   - type 'i': Kill transaction by transaction index (parameter: transaction index)
   *   - type 'p': Kill all transactions with the specified process name (parameter: process name)
   *   - type 'h': Kill all transactions from the specified host (parameter: host name)
   * @returns KillTransactionResponse Transaction information
   * @throws DatabaseError If request fails or CMS status is fail
   */
  @HandleCmsErrors()
  async killTransaction(
    userId: string,
    hostUid: string,
    dbname: string,
    request: KillTransactionRequest
  ): Promise<KillTransactionResponse> {
    // Validate parameter requirement based on type
    if (request.type !== 'd' && !request.parameter) {
      const typeDescriptions: Record<string, string> = {
        i: 'transaction index',
        p: 'process name',
        h: 'host name',
      };
      throw DatabaseError.InvalidParameter(
        `Parameter is required for type '${request.type}' (${typeDescriptions[request.type] || 'unknown type'})`,
        {
          reason: 'KILL_PARAMETER_REQUIRED',
          killType: request.type,
          parameter: request.parameter,
          dbname: dbname,
          message: `Missing required parameter for kill transaction type '${request.type}'. Expected: ${typeDescriptions[request.type] || 'parameter'}`,
        }
      );
    }

    // Only guard when the client didn't supply its own password — that
    // password overrides conlist outright (see comment below), so there's
    // nothing for a prior dbmtuserlogin to need to have established.
    if (!request.dbpasswd) {
      await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);
    }

    // Build CMS request from client request
    const cmsRequest: KillTransactionCmsRequest = {
      task: 'killtransaction',
      dbname: dbname,
      type: request.type,
      ...(request.type !== 'd' && request.parameter && { parameter: request.parameter }),
      // CMS's own conlist auto-fill runs first for any request carrying
      // dbname, then this request's own _DBPASSWD (parsed earlier and thus
      // searched first) wins — so sending it here takes priority over
      // whatever a prior dbmtuserlogin cached server-side.
      ...(request.dbpasswd && { _DBPASSWD: request.dbpasswd }),
    };

    this.logger.debug(
      `Killing transaction for database: ${dbname} on host: ${hostUid} with type: ${request.type} and parameter: ${request.parameter}`
    );

    const response = await this.executeCmsRequest<
      KillTransactionCmsRequest,
      KillTransactionCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(response);
  }
}
