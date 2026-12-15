import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { checkCmsStatusError } from './decorators/handle-cms-status-errors.decorator';
import { checkCmsTokenError } from './decorators/handle-cms-token-errors.decorator';
import { Logger } from '@nestjs/common';
import { BaseCmsRequest } from '@type/cms-request/base-cms-request';
import { formatAuditLog, hostConfigKey, withHostConfigQueue } from '@util';
import { getLongJobCmsTimeoutMs } from '../cms-job/cms-job.constants';
import { pollCmsAsyncJob } from './poll-cms-async-job';
import { noteDbAuthFailure } from './db-auth-failure';

/**
 * Base service class for CMS API communication.
 * Provides common functionality for host lookup, token insertion, and CMS request execution.
 *
 * @category Business Services
 * @since 1.0.0
 */
export abstract class BaseService {
  protected readonly logger: Logger;

  constructor(
    protected readonly hostService: HostService,
    protected readonly cmsClient: CmsHttpsClientService
  ) {
    this.logger = new Logger(this.constructor.name);
  }

  /**
   * Runs `fn` in the host's conf-file queue (util/concurrency/host-config-mutex):
   * one read-modify-write of a host's cubrid.conf, cm.conf or broker.conf at a
   * time, across every user and service instance that reaches that host.
   */
  protected async withHostConfigMutex<T>(userId: string, hostUid: string, fn: () => Promise<T>): Promise<T> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    return withHostConfigQueue(hostConfigKey(host), fn);
  }

  /**
   * CMS's status check; a failure that is the database refusing the login also forgets that login
   * (noteDbAuthFailure), so the database shows as not logged in instead of a stale "logged in".
   */
  private checkCmsStatus(userId: string, hostUid: string, request: object, response: unknown): void {
    try {
      checkCmsStatusError(response);
    } catch (err) {
      throw noteDbAuthFailure(err, userId, hostUid, request as { dbname?: unknown });
    }
  }

  /**
   * Executes a CMS API request with common error handling.
   * Handles host lookup, URL construction, authentication, and error checking.
   * Automatically adds token to the request.
   *
   * @param userId User ID from JWT
   * @param hostUid Host unique identifier
   * @param cmsRequest CMS request object (token will be added automatically)
   * @param options timeoutMs bounds the HTTP request (no retry)
   * @returns CMS response
   * @throws Error If host not found, request fails, or CMS status is fail
   */
  protected async executeCmsRequest<
    TRequest extends Omit<BaseCmsRequest, 'token'>,
    TResponse
  >(
    userId: string,
    hostUid: string,
    cmsRequest: TRequest,
    options?: { timeoutMs?: number; maxResponseBytes?: number }
  ): Promise<TResponse> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const url = `https://${host.address}:${host.port}/cm_api`;

    // Add token to request if not already present
    const requestWithToken = { ...cmsRequest, token: host.token || '' };
    const startedAt = Date.now();

    this.logger.log(
      formatAuditLog('cms_request', {
        user: userId,
        method: 'POST',
        address: url,
        hostUid,
        task: cmsRequest.task,
        body: requestWithToken,
      })
    );

    const response = await (options
      ? this.cmsClient.postAuthenticated<TRequest, TResponse>(url, requestWithToken, options)
      : this.cmsClient.postAuthenticated<TRequest, TResponse>(url, requestWithToken));
    const cmsResponse = response as {
      status?: string;
      task?: string;
      __EXEC_TIME?: string;
    };

    this.logger.log(
      formatAuditLog('cms_response', {
        user: userId,
        method: 'POST',
        address: url,
        hostUid,
        task: cmsRequest.task,
        status: cmsResponse.status ?? 'unknown',
        execTime: cmsResponse.__EXEC_TIME,
        durationMs: Date.now() - startedAt,
        payload: response,
      })
    );

    checkCmsTokenError(response);
    this.checkCmsStatus(userId, hostUid, cmsRequest, response);

    return response;
  }

  /** CMS calls that may run for hours (unload/load). Does not hold user-file locks. */
  protected async executeLongRunningCmsRequest<
    TRequest extends Omit<BaseCmsRequest, 'token'>,
    TResponse
  >(
    userId: string,
    hostUid: string,
    cmsRequest: TRequest,
    options?: { skipStatusCheck?: boolean }
  ): Promise<TResponse> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const url = `https://${host.address}:${host.port}/cm_api`;
    const requestWithToken = { ...cmsRequest, token: host.token || '' };
    const timeoutMs = getLongJobCmsTimeoutMs();
    const startedAt = Date.now();

    this.logger.log(
      formatAuditLog('cms_request', {
        user: userId,
        method: 'POST',
        address: url,
        hostUid,
        task: cmsRequest.task,
        longRunning: true,
        body: requestWithToken,
      })
    );

    const response = await this.cmsClient.postAuthenticated<TRequest, TResponse>(
      url,
      requestWithToken,
      { timeoutMs }
    );

    const cmsResponse = response as {
      status?: string;
      task?: string;
      __EXEC_TIME?: string;
    };

    this.logger.log(
      formatAuditLog('cms_response', {
        user: userId,
        method: 'POST',
        address: url,
        hostUid,
        task: cmsRequest.task,
        longRunning: true,
        status: cmsResponse.status ?? 'unknown',
        execTime: cmsResponse.__EXEC_TIME,
        durationMs: Date.now() - startedAt,
        payload: response,
      })
    );

    checkCmsTokenError(response);
    if (!options?.skipStatusCheck) {
      this.checkCmsStatus(userId, hostUid, cmsRequest, response);
    }

    return response;
  }

  /**
   * CMS calls that CMS itself may run asynchronously (unload/load/create/optimize/
   * check/compact/copy/addvol/rename/deletedb/backupdb/restoredb). Sends `async:"yes"`; if CMS
   * replies with `job-status:"running"` (either because we asked, or because CMS's own
   * internal http timeout elapsed and it fell back to async on its own), polls
   * `gettaskstatus` until the job reaches a terminal state, then returns that final
   * response — CMS returns the exact same body the task would have produced
   * synchronously, just with `uuid`/`job-status` merged on top.
   *
   * Safe against CMS builds that don't support this yet: `async` is simply an
   * unrecognized key there and the response never carries `job-status`, so the loop
   * below never engages and this call behaves exactly like executeLongRunningCmsRequest.
   */
  protected async executeAsyncCmsJobRequest<
    TRequest extends Omit<BaseCmsRequest, 'token'>,
    TResponse
  >(
    userId: string,
    hostUid: string,
    cmsRequest: TRequest,
    options?: { skipStatusCheck?: boolean; onUuid?: (uuid: string) => void | Promise<void> }
  ): Promise<TResponse> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const url = `https://${host.address}:${host.port}/cm_api`;
    const requestWithToken = { ...cmsRequest, token: host.token || '', async: 'yes' };
    const timeoutMs = getLongJobCmsTimeoutMs();
    const startedAt = Date.now();

    this.logger.log(
      formatAuditLog('cms_request', {
        user: userId,
        method: 'POST',
        address: url,
        hostUid,
        task: cmsRequest.task,
        longRunning: true,
        body: requestWithToken,
      })
    );

    const initialResponse = await this.cmsClient.postAuthenticated<typeof requestWithToken, any>(
      url,
      requestWithToken,
      { timeoutMs }
    );

    const { response, polls } = await pollCmsAsyncJob(
      { hostService: this.hostService, cmsClient: this.cmsClient },
      userId,
      hostUid,
      cmsRequest.task,
      initialResponse,
      { onUuid: options?.onUuid, deadlineMs: timeoutMs }
    );

    this.logger.log(
      formatAuditLog('cms_response', {
        user: userId,
        method: 'POST',
        address: url,
        hostUid,
        task: cmsRequest.task,
        longRunning: true,
        status: response?.status ?? 'unknown',
        jobStatus: response?.['job-status'],
        polls,
        execTime: response?.__EXEC_TIME,
        durationMs: Date.now() - startedAt,
        payload: response,
      })
    );

    checkCmsTokenError(response);
    if (!options?.skipStatusCheck) {
      this.checkCmsStatus(userId, hostUid, cmsRequest, response);
    }

    return response as TResponse;
  }

  /**
   * Follows a CMS async task this server already submitted (its uuid kept on
   * the job), e.g. after the server restarted while it ran: polls
   * `gettaskstatus` until it ends and fails as executeAsyncCmsJobRequest
   * does when CMS reports a failure.
   */
  protected async resumeAsyncCmsJobRequest<TResponse>(
    userId: string,
    hostUid: string,
    task: string,
    uuid: string
  ): Promise<TResponse> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const url = `https://${host.address}:${host.port}/cm_api`;
    const timeoutMs = getLongJobCmsTimeoutMs();
    const initialResponse = await this.cmsClient.postAuthenticated<{ task: string; token: string; uuid: string }, any>(
      url,
      { task: 'gettaskstatus', token: host.token || '', uuid }
    );
    const { response } = await pollCmsAsyncJob(
      { hostService: this.hostService, cmsClient: this.cmsClient },
      userId,
      hostUid,
      task,
      initialResponse,
      { deadlineMs: timeoutMs }
    );
    checkCmsTokenError(response);
    checkCmsStatusError(response);
    return response as TResponse;
  }

  /**
   * Extracts domain-only data from CMS response by removing envelope fields.
   *
   * @param response CMS response with envelope fields
   * @returns Response without envelope fields (__EXEC_TIME, note, status, task)
   */
  protected extractDomainData<T extends { __EXEC_TIME?: any; note?: any; status?: any; task?: any }>(
    response: T
  ): Omit<T, '__EXEC_TIME' | 'note' | 'status' | 'task'> {
    const { __EXEC_TIME, note, status, task, ...dataOnly } = response;
    return dataOnly;
  }
}
