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
  ENGINE_LOG_MAX_VIEW_LINES,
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
import { DatabaseUserService } from '@database/user/database-user.service';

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
    const env = await this.executeCmsRequest<BaseCmsRequest, BaseCmsRequest & { CUBRID?: string }>(
      userId, hostUid, { task: 'getenv' }
    );
    const logFiles = await this.listDirFiles(userId, hostUid, 'log');
    let ddlAuditFiles: string[] = [];
    try {
      ddlAuditFiles = await this.listDirFiles(userId, hostUid, 'log/ddl_audit');
    } catch {
      // list_dir fails when the folder does not exist
    }
    return classifyEngineLogFiles(env.CUBRID ?? '', logFiles, ddlAuditFiles);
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
    if (isEngineLogPath(path)) {
      const from = Number(start);
      const to = Number(end);
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || to - from + 1 > ENGINE_LOG_MAX_VIEW_LINES) {
        throw ValidationError.InvalidFieldFormat('end', `start..start+${ENGINE_LOG_MAX_VIEW_LINES - 1}`, {
          reason: 'LOG_RANGE_TOO_LARGE',
          maxLines: ENGINE_LOG_MAX_VIEW_LINES,
          message: `An engine log is read at most ${ENGINE_LOG_MAX_VIEW_LINES} lines at a time (start ${start}, end ${end}).`,
        });
      }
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
