import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { HostService } from '@host';
import { ConflictException, Injectable, PayloadTooLargeException } from '@nestjs/common';
import { ValidationError } from '@error/validation/validation-error';
import {
  GetBrokerLogListClientResponse,
  ViewLogClientResponse,
  GetDatabaseLogListClientResponse,
  LoadAccessLogClientResponse,
  GetAdminLogInfoClientResponse,
  EngineLogList,
  classifyEngineLogFiles,
  isEngineLogPath,
  isInLogFolder,
  engineLogDbOfFile,
  ENGINE_LOG_GROUPS,
  ENGINE_LOG_MAX_VIEW_LINES,
  VIEWLOG_MAX_LINE,
} from '@api-interfaces';
import {
  GetLogFileInfoCmsResponse as LogFileInfoCmsResponse,
  ViewLogCmsResponse,
  GetDatabaseLogInfoCmsResponse as LogInfoCmsResponse,
  LoadAccessLogCmsResponse,
  GetAdminLogInfoCmsResponse,
  BaseCmsRequest,
} from '@type';
import { topSqlLimitsFromEnv } from '@config/topsql-limits';
import { BaseService, HandleCmsErrors } from '@common';
import { readHostConfCached } from '@util';
import { DatabaseUserService } from '@database/user/database-user.service';

/** The note of a failed CMS request (CmsError.RequestFailed keeps the response). */
const cmsErrorNote = (err: unknown): string => {
  const data = (err as { additionalData?: { message?: unknown; response?: { note?: unknown } } })?.additionalData;
  return String(data?.response?.note ?? data?.message ?? '');
};

/** What viewLog and captureLogSnapshot know of a path: whether it is an engine log, and its database if so. */
interface EngineLogOfPath {
  engineLog: boolean;
  db: string | null;
}

@Injectable()
export class LogService extends BaseService {
  constructor(
    protected readonly client: CmsHttpsClientService,
    protected readonly hostService: HostService,
    private readonly databaseUserService: DatabaseUserService
  ) {
    super(hostService, client);
  }

  @HandleCmsErrors()
  async getBrokerLogList(userId: string, hostUid: string, bname: string) {
    const cmsRequest: BaseCmsRequest & { broker: string } = {
      task: 'getlogfileinfo',
      broker: bname,
    };

    const cmsResponse = await this.executeCmsRequest<
      BaseCmsRequest & { broker: string },
      LogFileInfoCmsResponse
    >(userId, hostUid, cmsRequest);

    this.logger.debug(JSON.stringify(cmsResponse));
    const response: GetBrokerLogListClientResponse = {
      broker: cmsResponse.broker,
      logfileinfo: cmsResponse.logfileinfo,
    };
    return response;
  }

  async getDatabaseLogList(userId: string, hostUid: string, dbname: string) {
    await this.databaseUserService.ensureDbLogin(userId, hostUid, dbname);
    const cmsRequest: BaseCmsRequest & { dbname: string } = {
      task: 'getloginfo',
      dbname: dbname,
    };

    const cmsResponse = await this.executeCmsRequest<
      BaseCmsRequest & { dbname: string },
      LogInfoCmsResponse
    >(userId, hostUid, cmsRequest);

    const response: GetDatabaseLogListClientResponse = {
      dbname: cmsResponse.dbname,
      loginfo: cmsResponse.loginfo,
    };
    return response;
  }

  /**
   * The engine's logs of a host (copylogdb, applylogdb, cub_master, DDL audit,
   * utilities and clients): the file names in $CUBRID/log and
   * $CUBRID/log/ddl_audit (CMS list_dir), with $CUBRID from getenv. A host
   * without the DDL audit folder (ddl_audit_log never on) has none of those.
   */
  @HandleCmsErrors()
  async getEngineLogList(userId: string, hostUid: string): Promise<EngineLogList> {
    const cubridDir = await this.cubridDirOf(userId, hostUid);
    const logFiles = await this.listDirFiles(userId, hostUid, 'log');
    let ddlAuditFiles: string[] = [];
    try {
      ddlAuditFiles = await this.listDirFiles(userId, hostUid, 'log/ddl_audit');
    } catch (err) {
      // Only a missing folder (ddl_audit_log never on) means no DDL audit logs:
      // ts_list_dir answers "open directory <path> failed!" then.
      if (!/open directory .* failed/i.test(cmsErrorNote(err))) throw err;
    }
    const list = classifyEngineLogFiles(cubridDir, logFiles, ddlAuditFiles);
    // A database's own logs only while the user is logged in to it, as for
    // every other database read (ensureDbLogin; a saved profile is not used).
    // The user's hosts are read once for all the databases, not once for each
    // as ensureDbLogin does: a login live under the host's CMS session counts,
    // and one being restored after a host login is waited for (ensureDbLogin
    // itself, for that database only).
    const dbs = [...new Set(ENGINE_LOG_GROUPS.flatMap((group) => list[group].map((file) => file.db)).filter((db): db is string => !!db))];
    const loggedIn = new Set<string>();
    if (dbs.length > 0) {
      const { token } = await this.hostService.findHostInternal(userId, hostUid);
      await Promise.all(dbs.map(async (db) => {
        if (!this.databaseUserService.isDbLoginRestoring(userId, hostUid, db)) {
          if (this.databaseUserService.isDbLoginActive(userId, hostUid, db, token)) loggedIn.add(db);
          return;
        }
        try {
          await this.databaseUserService.ensureDbLogin(userId, hostUid, db);
          loggedIn.add(db);
        } catch {
          // not logged in: its files are left out
        }
      }));
    }
    for (const group of ENGINE_LOG_GROUPS) list[group] = list[group].filter((file) => !file.db || loggedIn.has(file.db));
    return list;
  }

  /**
   * Whether `path` is one of the host's engine logs: a file directly in
   * $CUBRID/log or $CUBRID/log/ddl_audit, not in another "log" folder (a
   * broker's ERROR_LOG_DIR or SQL_LOG_DIR may be one). $CUBRID is asked only
   * for a path in a "log" folder. When it cannot be read, or CMS answers
   * without it, such a path is taken as an engine log, so its limits hold.
   */
  private async engineLogOfPath(userId: string, hostUid: string, path: string): Promise<EngineLogOfPath> {
    if (!isInLogFolder(path)) return { engineLog: false, db: null };
    let cubridDir = '';
    try {
      cubridDir = await this.cubridDirOf(userId, hostUid);
    } catch {
      // $CUBRID unknown: kept as an engine log below
    }
    if (cubridDir && !isEngineLogPath(path, cubridDir)) return { engineLog: false, db: null };
    return { engineLog: true, db: engineLogDbOfFile(path) };
  }

  /**
   * The host's $CUBRID (CMS getenv; '' when CMS answers without it), kept
   * with the host's other conf reads (readHostConfCached): for a short while,
   * and dropped with a new CMS login or the host's deletion, so a host that
   * became another server is asked again. A failed read is not kept.
   */
  private cubridDirOf(userId: string, hostUid: string): Promise<string> {
    return readHostConfCached(hostUid, 'cubridDir', async () => {
      const env = await this.executeCmsRequest<BaseCmsRequest, BaseCmsRequest & { CUBRID?: string }>(
        userId, hostUid, { task: 'getenv' }
      );
      return env.CUBRID ?? '';
    });
  }

  /** The file names list_dir gives for $CUBRID/<path> (its "file" group). */
  private async listDirFiles(userId: string, hostUid: string, path: string): Promise<string[]> {
    const response = await this.executeCmsRequest<
      BaseCmsRequest & { path: string },
      BaseCmsRequest & { file?: { group?: string | string[] }[] }
    >(userId, hostUid, { task: 'list_dir', path });
    return (response.file ?? []).flatMap((entry) => (Array.isArray(entry.group) ? entry.group : entry.group ? [entry.group] : []));
  }

  @HandleCmsErrors()
  async getCMSLogList(userId: string, hostUid: string): Promise<LoadAccessLogClientResponse> {
    const cmsRequest: BaseCmsRequest = {
      task: 'loadaccesslog',
    };

    const cmsResponse = await this.executeCmsRequest<BaseCmsRequest, LoadAccessLogCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );

    const response: LoadAccessLogClientResponse = {
      accesslog: cmsResponse.accesslog,
      errorlog: cmsResponse.errorlog,
    };
    return response;
  }

  /**
   * View broker log file content.
   * Returns log lines within the specified range.
   *
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @param path - Log file path
   * @param start - Start line number (1-based)
   * @param end - End line number (1-based)
   * @returns ViewLogClientResponse Log file content without CMS envelope fields
   */
  @HandleCmsErrors()
  async viewLog(
    userId: string,
    hostUid: string,
    path: string,
    start: string,
    end: string
  ): Promise<ViewLogClientResponse> {
    // An engine log is read in pages only: viewlog keeps its whole answer in
    // cub_manager's memory, and these logs can grow large.
    const engineLog = await this.engineLogOfPath(userId, hostUid, path);
    if (engineLog.engineLog) {
      // CMS reads both with atoi and answers the whole file when either is
      // missing or negative, so only plain digits within an int are sent.
      const digits = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value) && Number(value) <= VIEWLOG_MAX_LINE;
      const from = Number(start);
      const to = Number(end);
      if (!digits(start) || !digits(end) || from < 1 || to < from || to - from + 1 > ENGINE_LOG_MAX_VIEW_LINES) {
        throw ValidationError.InvalidFieldFormat('end', `start..start+${ENGINE_LOG_MAX_VIEW_LINES - 1}`, {
          reason: 'LOG_RANGE_TOO_LARGE',
          maxLines: ENGINE_LOG_MAX_VIEW_LINES,
          message: `An engine log is read at most ${ENGINE_LOG_MAX_VIEW_LINES} lines at a time (start ${start}, end ${end}).`,
        });
      }
      if (engineLog.db) await this.databaseUserService.ensureDbLogin(userId, hostUid, engineLog.db);
    }
    const cmsRequest: BaseCmsRequest & { path: string; start: string; end: string } = {
      task: 'viewlog',
      path: path,
      start: start,
      end: end,
    };

    const cmsResponse = await this.executeCmsRequest<
      BaseCmsRequest & { path: string; start: string; end: string },
      ViewLogCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(cmsResponse);
  }

  /**
   * One CMS viewlog task opens the path once, so a rename/replace cannot
   * splice a different file's tail into the captured response.
   */
  async captureLogSnapshot(userId: string, hostUid: string, path: string): Promise<ViewLogClientResponse> {
    // The whole-file capture is for SQL logs; an engine log is read in pages only.
    if ((await this.engineLogOfPath(userId, hostUid, path)).engineLog) {
      throw ValidationError.InvalidFieldFormat('path', 'a broker SQL log', {
        reason: 'ENGINE_LOG_PAGES_ONLY',
        message: 'An engine log is read in pages only, not captured whole.',
      });
    }
    // cwm.conf TOPSQL_MAX_LOG_LINES / TOPSQL_MAX_LOG_MB, read on every capture.
    const { maxLines, maxMiB, maxBytes, timeoutMs } = topSqlLimitsFromEnv();
    const response = await this.executeCmsRequest<
      BaseCmsRequest & { path: string; start: string; end: string }, ViewLogCmsResponse
    >(userId, hostUid, { task: 'viewlog', path, start: '1', end: String(maxLines) },
      { timeoutMs, maxResponseBytes: maxBytes });
    const total = Number(response.total);
    if (total > maxLines || Buffer.byteLength(JSON.stringify(response), 'utf8') > maxBytes) {
      throw new PayloadTooLargeException({
        message: `Log exceeds the analysis limit (${maxLines.toLocaleString('en-US')} lines or ${maxMiB} MiB). Select a smaller archived log.`,
        code: 'LOG_TOO_LARGE',
        maxLines,
        maxBytes,
      });
    }
    const lines = (response.log || []).flatMap(group => group.line || []);
    if (response.total == null || response.total === '' || !Number.isSafeInteger(total) || total < 0
      || lines.length !== total || !lines.every(line => typeof line === 'string')) {
      throw new ConflictException({
        message: 'Could not capture the complete log. Refresh and try again.',
        code: 'LOG_CAPTURE_INCOMPLETE',
      });
    }
    return { path, start: '1', end: String(total), total: String(total), log: [{ line: lines }] };
  }

  /**
   * Get admin log information from a CMS host.
   * Returns admin log file information without CMS envelope fields.
   *
   *
   * @param userId - User ID from JWT
   * @param hostUid - Host unique identifier
   * @returns GetAdminLogInfoClientResponse Admin log information without CMS envelope fields
   */
  @HandleCmsErrors()
  async getAdminLogInfo(userId: string, hostUid: string): Promise<GetAdminLogInfoClientResponse> {
    const cmsRequest: BaseCmsRequest = {
      task: 'getadminloginfo',
    };

    const cmsResponse = await this.executeCmsRequest<BaseCmsRequest, GetAdminLogInfoCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );

    return this.extractDomainData(cmsResponse);
  }
}
