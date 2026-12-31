import { HostService } from '@host';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { clearHostConfCache } from '@util';
import { ValidationError } from '@error/validation/validation-error';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import {
  GetAddBrokerInfoClientResponse,
  GetEnvClientResponse,
  GetAllSysParamClientResponse,
  ParamdumpClientResponse,
  PlandumpClientResponse,
  SetSysParamClientResponse,
  StatdumpClientResponse,
  StatdumpWatcherClientResponse,
} from '@api-interfaces';
import {
  SetSysParamCmsRequest,
  BaseCmsRequest,
  GetAddBrokerInfoCmsRequest,
  BrokerSetParamCmsRequest,
  StartStatdumpCmsRequest,
  StopStatdumpCmsRequest,
} from '@type';
import { GetAddBrokerInfoCmsResponse } from '@type/cms-response/get-add-broker-info-cms-response';
import { GetEnvCmsResponse } from '@type/cms-response/get-env-cms-response';
import { GetAllSysParamCmsRequest } from '@type/cms-request/get-all-sys-param-cms-request';
import { GetAllSysParamCmsResponse } from '@type/cms-response/get-all-sys-param-cms-response';
import { ParamdumpCmsResponse } from '@type/cms-response/paramdump-cms-response';
import { PlandumpCmsResponse } from '@type/cms-response/plandump-cms-response';
import { StatdumpCmsResponse } from '@type/cms-response/statdump-cms-response';
import { LogContentContainer } from '@type/cms-response/view-log-cms-response';
import { BaseCmsResponse } from '@type/cms-response/base-cms-response';
import { BaseService, HandleCmsErrors } from '@common';
import { DatabaseUserService } from '@database/user/database-user.service';
import {
  CMS_CONFNAME_CM,
  CMS_CONFNAME_CUBRID,
  CMS_CONFNAME_DATABASES,
  CMS_CONFNAME_HACONF,
} from '@database/database.constants';
import { CmsError } from '@error/cms/cms-error';
import { resolveHostParamSchemas } from './param-schema.util';
import { ConfigError } from '@error/config/config-error';
import {
  ConfFileKind,
  ConfTextProblem,
  EngineKnownKeys,
  ParamSchemaEntry,
  formatConfTextProblem,
  isRefusedOnSaveConfTextProblem,
  validateConfText,
  cubridConfSetsHaReplicaList,
  ValidateConfTextOptions,
} from '@api-interfaces';

/**
 * The confnames the raw text editor reads (all-sys-param) and saves (see
 * setSystemParamFromRawEdit): the ones CMS getallsysparam/setsysparam know by
 * name. CMS takes any other confname as a file name under $CUBRID/conf
 * (cm_job_task.cpp _get_confpath_by_name), which is not what they are for.
 */
export const RAW_EDIT_CONFNAMES: readonly string[] = [
  CMS_CONFNAME_CUBRID,
  CMS_CONFNAME_CM,
  CMS_CONFNAME_HACONF,
  CMS_CONFNAME_DATABASES,
];

/**
 * A save's non-blocking conf problems: as "Line N: ..." texts (`warnings`)
 * and as problems with their codes (`warningProblems`), in the same order.
 */
const confTextWarnings = (problems: ConfTextProblem[]) => ({
  warnings: problems.map(formatConfTextProblem),
  warningProblems: problems,
});

/**
 * Seconds between the statdump watcher's own dumps. Its output goes to
 * /dev/null; only its attachment matters (the server accumulates counters
 * while any watcher is attached), so a long interval keeps it nearly free.
 */
export const STATDUMP_WATCHER_INTERVAL_SEC = 60;

/**
 * Name CMS runs `cubrid statdump -i` against. In HA, databases.txt lists
 * several hosts and a bare name fails (ER -985, "hostname ... should be
 * specified when multihost is set"), yet start_statdump still reports
 * success. `@127.0.0.1` is what CMS itself appends for HA in its other tasks
 * (append_host_to_dbname) and also works for a non-HA local database. It is
 * also CMS's per-database key, so stop must use the same name.
 */
export const statdumpWatcherTarget = (dbname: string) => `${dbname}@127.0.0.1`;

/**
 * CMS never expires a statdump watcher, and a client that goes away (browser
 * closed, crashed, network lost) never sends its stop. So each start renews a
 * lease keyed by (hostUid, dbname) — the client re-issues start every 60s
 * while a dashboard is open — and a sweeper stops watchers whose lease has
 * not been renewed for STATDUMP_WATCHER_LEASE_TTL_MS.
 */
export const STATDUMP_WATCHER_LEASE_TTL_MS = 150 * 1000;
export const STATDUMP_WATCHER_SWEEP_INTERVAL_MS = 30 * 1000;

interface StatdumpWatcherLease {
  userId: string;
  hostUid: string;
  dbname: string;
  renewedAt: number;
}

// hostUid is part of the key: two hosts can have a database of the same name.
const statdumpLeaseKey = (hostUid: string, dbname: string) => JSON.stringify([hostUid, dbname]);

const cmsFailureNote = (err: unknown): string =>
  err instanceof CmsError ? String(err.additionalData?.response?.note ?? '') : '';

/**
 * Throws ConfigError.ChangedSinceLoaded unless the file as it is now
 * (`current`) has the same text as `loaded`. Compared as CMS reads a file
 * back, without trailing CR/LF on each line, so an empty file matches [''].
 */
function assertUnchangedSinceLoaded(confname: string, loaded: string[], current: string[] | string | undefined): void {
  const text = (lines: string[] | string | undefined) =>
    (Array.isArray(lines) ? lines : lines === undefined ? [] : [lines]).map((line) => line.replace(/[\r\n]+$/, '')).join('\n');
  if (text(loaded) !== text(current)) {
    throw ConfigError.ChangedSinceLoaded(confname);
  }
}

/**
 * Service for managing CMS environment configuration operations.
 *
 * Provides methods to retrieve environment information from CMS hosts
 * including CUBRID version, broker version, database paths, and system information.
 *
 * @category Business Services
 * @since 1.0.0
 */
@Injectable()
export class CmsConfigService extends BaseService implements OnModuleInit, OnModuleDestroy {
  private readonly statdumpLeases = new Map<string, StatdumpWatcherLease>();
  private statdumpSweepTimer: ReturnType<typeof setInterval> | null = null;
  // Tail of the start/stop calls per lease key: they run one at a time, so a
  // late stop can't kill a watcher that a start just restored.
  private readonly statdumpCalls = new Map<string, Promise<unknown>>();

  constructor(
    protected readonly hostService: HostService,
    protected readonly cmsClient: CmsHttpsClientService,
    private readonly databaseUserService: DatabaseUserService
  ) {
    super(hostService, cmsClient);
  }

  onModuleInit(): void {
    this.statdumpSweepTimer = setInterval(
      () => void this.sweepExpiredStatdumpLeases(),
      STATDUMP_WATCHER_SWEEP_INTERVAL_MS
    );
  }

  onModuleDestroy(): void {
    if (this.statdumpSweepTimer) {
      clearInterval(this.statdumpSweepTimer);
      this.statdumpSweepTimer = null;
    }
  }

  /**
   * Get environment information from a CMS host.
   * Returns domain-only data (CMS envelope removed), plus the
   * database/broker param-editor schema already resolved for this host's
   * CUBRIDVER (see `resolveHostParamSchemas`) — one round trip instead of
   * a separate schema fetch every time a param editor modal opens.
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @returns GetEnvClientResponse Environment information without CMS envelope fields
   * @throws Error if the request fails or CMS status is not success
   */
  @HandleCmsErrors()
  async getEnv(userId: string, hostUid: string): Promise<GetEnvClientResponse> {
    const cmsRequest: BaseCmsRequest = {
      task: 'getenv',
    };

    const response = await this.executeCmsRequest<BaseCmsRequest, GetEnvCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );

    const domainData = this.extractDomainData(response);
    return {
      ...domainData,
      paramSchemas: resolveHostParamSchemas(domainData.CUBRIDVER),
    };
  }

  /**
   * Get database parameters dump from a CMS host.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param dbname - Database name
   * @param both - Also dump client parameters (CMS returns them under `client`)
   * @returns ParamdumpClientResponse Database parameters without CMS envelope fields
   * @throws Error if the request fails or CMS status is not success
   */
  @HandleCmsErrors()
  async getParamDump(
    userId: string,
    hostUid: string,
    dbname: string,
    both = false
  ): Promise<ParamdumpClientResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: BaseCmsRequest & { dbname: string; both: 'n' | 'y' } = {
      task: 'paramdump',
      both: both ? 'y' : 'n',
      dbname: dbname,
    };

    const response = await this.executeCmsRequest<
      BaseCmsRequest & { dbname: string; both: 'n' | 'y' },
      ParamdumpCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(response);
  }

  /**
   * Get database statistics dump from a CMS host.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param dbname - Database name
   * @returns StatdumpClientResponse Database statistics without CMS envelope fields
   * @throws Error if the request fails or CMS status is not success
   */
  @HandleCmsErrors()
  async getStatDump(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<StatdumpClientResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: BaseCmsRequest & { dbname: string } = {
      task: 'statdump',
      dbname,
    };

    const response = await this.executeCmsRequest<
      BaseCmsRequest & { dbname: string },
      StatdumpCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(response);
  }

  /**
   * Make sure a statdump watcher (CMS `start_statdump`) is attached to the
   * database. Idempotent: CMS answers "already running" for a second start.
   */
  @HandleCmsErrors()
  async startStatDumpWatcher(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<StatdumpWatcherClientResponse> {
    // Only a user logged in to this database may start or renew the watcher
    // (the sweeper stops as the user who renewed it last).
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);
    const key = statdumpLeaseKey(hostUid, dbname);
    // Renew even if the start fails: CMS can mark a failed start as running.
    this.statdumpLeases.set(key, { userId, hostUid, dbname, renewedAt: Date.now() });
    const cmsRequest: Omit<StartStatdumpCmsRequest, 'token'> = {
      task: 'start_statdump',
      dbname: statdumpWatcherTarget(dbname),
      interval: String(STATDUMP_WATCHER_INTERVAL_SEC),
    };
    return this.serializeStatdumpCall(key, async () => {
      try {
        await this.executeCmsRequest<typeof cmsRequest, BaseCmsResponse>(userId, hostUid, cmsRequest);
        return { running: true, alreadyRunning: false };
      } catch (err) {
        if (/already running/i.test(cmsFailureNote(err))) {
          return { running: true, alreadyRunning: true };
        }
        throw err;
      }
    });
  }

  private serializeStatdumpCall<T>(key: string, call: () => Promise<T>): Promise<T> {
    const previous = this.statdumpCalls.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(call);
    const tail = current.catch(() => undefined);
    this.statdumpCalls.set(key, tail);
    void tail.then(() => {
      if (this.statdumpCalls.get(key) === tail) this.statdumpCalls.delete(key);
    });
    return current;
  }

  /**
   * Stop the statdump watcher (CMS `stop_statdump`). "No statdump running"
   * is not an error: the result is the same. Ends the lease; a failed stop
   * keeps it, so the sweeper tries again once it expires.
   */
  @HandleCmsErrors()
  async stopStatDumpWatcher(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<StatdumpWatcherClientResponse> {
    const key = statdumpLeaseKey(hostUid, dbname);
    const lease = this.statdumpLeases.get(key);
    const result = await this.serializeStatdumpCall(key, () => this.sendStopStatdump(userId, hostUid, dbname));
    // A start that arrived while stopping opened a newer lease; keep that one.
    if (this.statdumpLeases.get(key) === lease) this.statdumpLeases.delete(key);
    return result;
  }

  /**
   * Stop the watchers whose lease was not renewed within
   * STATDUMP_WATCHER_LEASE_TTL_MS, as the user who renewed it last. The lease
   * is dropped first, and a failed stop is only logged, so it isn't retried
   * forever; a start arriving meanwhile opens a new lease.
   */
  async sweepExpiredStatdumpLeases(now = Date.now()): Promise<void> {
    const expired = [...this.statdumpLeases.entries()].filter(
      ([, lease]) => now - lease.renewedAt >= STATDUMP_WATCHER_LEASE_TTL_MS
    );
    await Promise.all(
      expired.map(async ([key, { userId, hostUid, dbname }]) => {
        this.statdumpLeases.delete(key);
        try {
          await this.serializeStatdumpCall(key, () => this.sendStopStatdump(userId, hostUid, dbname));
        } catch (err) {
          this.logger.warn(
            `Stopping the expired statdump watcher for ${dbname} on host ${hostUid} failed: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      })
    );
  }

  private async sendStopStatdump(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<StatdumpWatcherClientResponse> {
    const cmsRequest: Omit<StopStatdumpCmsRequest, 'token'> = {
      task: 'stop_statdump',
      dbname: statdumpWatcherTarget(dbname),
    };
    try {
      await this.executeCmsRequest<typeof cmsRequest, BaseCmsResponse>(userId, hostUid, cmsRequest);
      return { running: false, wasRunning: true };
    } catch (err) {
      if (/no statdump running/i.test(cmsFailureNote(err))) {
        return { running: false, wasRunning: false };
      }
      throw err;
    }
  }

  /**
   * Query plan / XASL-related dump (`plandump`) from a CMS host.
   * CMS returns lines nested as `log[].line[]`; this flattens to `lines` and `text` for clients.
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param dbname - Database name
   */
  @HandleCmsErrors()
  async getPlanDump(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<PlandumpClientResponse> {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);

    const cmsRequest: BaseCmsRequest & { dbname: string } = {
      task: 'plandump',
      dbname,
    };

    const response = await this.executeCmsRequest<
      BaseCmsRequest & { dbname: string },
      PlandumpCmsResponse
    >(userId, hostUid, cmsRequest);

    const { log } = this.extractDomainData(response) as { log: LogContentContainer[] };
    const lines = this.flattenCmsLogLines(log);
    return { lines, text: lines.join('\n') };
  }

  /**
   * Get all system parameters from a configuration file on a CMS host.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param confname - Configuration file name (e.g., "cubridconf", "broker.conf")
   * @returns GetAllSysParamClientResponse System parameters without CMS envelope fields
   * @throws Error if the request fails or CMS status is not success
   */
  @HandleCmsErrors()
  async getAllSystemParam(
    userId: string,
    hostUid: string,
    confname: string
  ): Promise<GetAllSysParamClientResponse> {
    const cmsRequest: GetAllSysParamCmsRequest = {
      task: 'getallsysparam',
      confname: confname,
    };

    const response = await this.executeCmsRequest<
      GetAllSysParamCmsRequest,
      GetAllSysParamCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(response);
  }

  /**
   * Entry point for the raw cubridconf/cmconf text editor's save — the one
   * place arbitrary hand-edited conf text reaches the server, so it's the
   * one place that text is validated before being written; `setSystemParam`
   * itself does no validation of its own.
   *
   * Only `cubridconf`, `cmconf`, `haconf` and `databases` are accepted. CMS's
   * setsysparam maps these four to cubrid.conf, cm.conf, cubrid_ha.conf and
   * $CUBRID_DATABASES/databases.txt and writes any other confname as a file
   * name under $CUBRID/conf (cm_job_task.cpp _get_confpath_by_name), so e.g.
   * "cubrid_broker.conf" would otherwise skip the broker.conf check entirely.
   *
   * cubrid_ha.conf is read by the engine's own INI loader like cubrid.conf,
   * but only its HA keys and sections (validateConfText 'haconf'). databases.txt
   * is not a key=value file and gets no check.
   *
   * `loaded` is the file as the editor opened it; the save is turned away
   * (ConfigError.ChangedSinceLoaded) when the file is different now.
   */
  @HandleCmsErrors()
  async setSystemParamFromRawEdit(
    userId: string,
    hostUid: string,
    confname: string,
    confdata: string[],
    loaded: string[]
  ): Promise<SetSysParamClientResponse> {
    if (!RAW_EDIT_CONFNAMES.includes(confname)) {
      throw ValidationError.InvalidFieldFormat('confname', RAW_EDIT_CONFNAMES.join(' | '), {
        confname,
        reason: 'CONFNAME_NOT_SAVABLE',
        message: `confname "${confname}" cannot be saved through this endpoint (use ${RAW_EDIT_CONFNAMES.join(', ')}; broker.conf has its own endpoint).`,
      });
    }
    let warnings: ConfTextProblem[] = [];
    if (confname !== 'databases') {
      const paramSchemas = (await this.getEnv(userId, hostUid)).paramSchemas;
      if (confname === 'cmconf') {
        warnings = this.assertValidConfText(paramSchemas.cm ?? [], confdata, 'cmconf', paramSchemas.knownKeys);
      } else if (confname === 'haconf') {
        // Refused for a line the engine cannot read: on an ha_mode host every system parameter load reads this
        // file (server start, csql, every utility, and every `cubrid heartbeat` command), and one such line fails
        // the whole load. Every other problem (an unknown key, a bad HA value) is saved as a warning, for the user
        // to check.
        const cubridConf = await this.cubridConfUnderHaConf(userId, hostUid);
        warnings = this.assertValidConfText(paramSchemas.database, confdata, 'haconf', paramSchemas.knownKeys, cubridConf);
      } else {
        warnings = this.assertValidConfText(paramSchemas.database, confdata, 'cubridconf', paramSchemas.knownKeys);
      }
    }
    const result = await this.withHostConfigMutex(userId, hostUid, async () => {
      const current = await this.getAllSystemParam(userId, hostUid, confname);
      assertUnchangedSinceLoaded(confname, loaded, current.conflist?.[0]?.confdata);
      return this.setSystemParam(userId, hostUid, confname, confdata);
    });
    return warnings.length > 0 ? { ...result, ...confTextWarnings(warnings) } : result;
  }

  /**
   * What the check of cubrid_ha.conf needs of the host's cubrid.conf, whose
   * values the engine reads under cubrid_ha.conf's: the file, and whether it
   * sets ha_replica_list (then the host may be a replica). When cubrid.conf
   * cannot be read the host may be one, and the warnings say so. An answer
   * without confdata is an empty file: CMS answers a failed read as a failure.
   */
  private async cubridConfUnderHaConf(userId: string, hostUid: string): Promise<{ replicaListElsewhere: boolean; cubridConf?: string[] }> {
    try {
      const cubridConf = (await this.getAllSystemParam(userId, hostUid, 'cubridconf')).conflist?.[0]?.confdata ?? [];
      return { replicaListElsewhere: cubridConfSetsHaReplicaList(cubridConf), cubridConf };
    } catch (err) {
      this.logger.warn(
        `Reading cubrid.conf to check cubrid_ha.conf on host ${hostUid} failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return { replicaListElsewhere: true };
    }
  }

  /**
   * Set system parameters in a configuration file on a CMS host.
   * Returns domain-only data (CMS envelope removed).
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param confname - Configuration file name (e.g., "cubridconf", "broker.conf")
   * @param confdata - Configuration data as array of lines
   * @returns SetSysParamClientResponse Empty object on success (CMS envelope fields removed)
   * @throws Error if the request fails or CMS status is not success
   */
  @HandleCmsErrors()
  async setSystemParam(
    userId: string,
    hostUid: string,
    confname: string,
    confdata: string[]
  ): Promise<SetSysParamClientResponse> {
    const cmsRequest: SetSysParamCmsRequest = {
      task: 'setsysparam',
      confname: confname,
      confdata: confdata,
    };

    await this.executeCmsRequest<SetSysParamCmsRequest, BaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );

    // What start-info kept from this host's conf files is stale now.
    clearHostConfCache(hostUid);
    return { success: true };
  }

  /**
   * Get broker config file content from a CMS host (CMS task: getaddbrokerinfo).
   * Returns conflist (config lines) and confname (CMS envelope omitted).
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param confname - Config name (e.g. "brokerconf")
   * @returns GetAddBrokerInfoClientResponse conflist, confname
   */
  @HandleCmsErrors()
  async getAddBrokerInfo(
    userId: string,
    hostUid: string,
    confname: string
  ): Promise<GetAddBrokerInfoClientResponse> {
    const cmsRequest: GetAddBrokerInfoCmsRequest = {
      task: 'getaddbrokerinfo',
      confname,
    };

    const response = await this.executeCmsRequest<
      GetAddBrokerInfoCmsRequest,
      GetAddBrokerInfoCmsResponse
    >(userId, hostUid, cmsRequest);

    const cms = response as GetAddBrokerInfoCmsResponse;
    return {
      conflist: cms.conflist,
      confname: cms.confname,
    };
  }

  /**
   * Entry point for the raw brokerconf text editor's save — same reasoning
   * as `setSystemParamFromRawEdit`: `setBrokerParam` itself does no
   * validation of its own, so this is the one place hand-edited
   * broker.conf text needs validating before being accepted, and turned
   * away when the file changed since `loaded` was read.
   */
  @HandleCmsErrors()
  async setBrokerParamFromRawEdit(
    userId: string,
    hostUid: string,
    confdata: string[],
    loaded: string[]
  ): Promise<SetSysParamClientResponse> {
    const { broker: schema, knownKeys } = (await this.getEnv(userId, hostUid)).paramSchemas;
    const warnings = this.assertValidConfText(schema, confdata, 'brokerconf', knownKeys);
    const result = await this.withHostConfigMutex(userId, hostUid, async () => {
      const current = await this.getAddBrokerInfo(userId, hostUid, 'brokerconf');
      assertUnchangedSinceLoaded('brokerconf', loaded, current.conflist?.[0]?.confdata);
      return this.setBrokerParam(userId, hostUid, confdata);
    });
    return warnings.length > 0 ? { ...result, ...confTextWarnings(warnings) } : result;
  }

  /**
   * Set broker configuration file content on a CMS host (CMS task: broker_setparam).
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param confdata - Configuration data as array of lines (broker config content)
   * @returns SetSysParamClientResponse Empty object on success
   */
  @HandleCmsErrors()
  async setBrokerParam(
    userId: string,
    hostUid: string,
    confdata: string[]
  ): Promise<SetSysParamClientResponse> {
    const cmsRequest: BrokerSetParamCmsRequest = {
      task: 'broker_setparam',
      confdata,
    };

    await this.executeCmsRequest<
      BrokerSetParamCmsRequest,
      BaseCmsResponse
    >(userId, hostUid, cmsRequest);

    return { success: true };
  }

  /**
   * Checks hand-edited conf text with the shared rules (`validateConfText`, as the property tables use) and
   * refuses it with a 400 that lists each problem ("Line N: [section] key — reason") only for what the engine
   * cannot read at all (`isRefusedOnSaveConfTextProblem`: a line its INI parser cannot read, a broker.conf without a
   * required key or with a port or shared memory id used twice; for cubrid_ha.conf the unreadable line only). Every other problem (a key the catalog does not
   * know, a value the rules do not accept) may still be right for the host's engine: returned for the success
   * response as a warning, its severity kept ('error' for what the rules do not accept) so the screen can say the
   * parameters could not be verified.
   */
  private assertValidConfText(
    schema: ParamSchemaEntry[],
    lines: string[],
    kind: ConfFileKind,
    knownKeys: EngineKnownKeys,
    options?: ValidateConfTextOptions
  ): ConfTextProblem[] {
    const problems = validateConfText(schema, lines, kind, knownKeys, options);
    const blocking = problems.filter((problem) => isRefusedOnSaveConfTextProblem(problem, kind));
    if (blocking.length > 0) {
      throw ValidationError.InvalidFieldFormat('confdata', undefined, {
        confname: kind,
        reason: 'INVALID_CONF_TEXT',
        message: `Invalid configuration: ${blocking.map(formatConfTextProblem).join('; ')}`,
        problems: blocking.map((problem) => ({ ...problem, lineNo: problem.lineNo ?? null, key: problem.key ?? null })),
      });
    }
    return problems;
  }

  private flattenCmsLogLines(log: LogContentContainer[] | undefined): string[] {
    const lines: string[] = [];
    for (const block of log ?? []) {
      if (Array.isArray(block?.line)) {
        lines.push(...block.line);
      }
    }
    return lines;
  }
}
