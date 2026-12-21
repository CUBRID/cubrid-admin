import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { BaseService, HandleCmsErrors } from '@common';
import { CmsJobLockService } from '@cms-job/cms-job-lock.service';
import { assertCmsAdminHost } from '../cms-user/cms-admin';
import { CmsAccountPermissionService } from '../cms-user/cms-account-permission.service';
import { CmsError } from '@error/cms/cms-error';
import { CmsErrorCode } from '@error/cms/cms-error-code';
import { DatabaseError } from '@error/database/database-error';
import { HostService } from '@host';
import { Injectable } from '@nestjs/common';
import {
  AddDbmtUserClientResponse,
  AddDbmtUserRequest,
  BrokerStartStopClientResponse,
  GetBrokerStatusBulkClientResponse,
  GetBrokerStatusClientResponse,
  StartAllBrokersClientResponse,
  StopAllBrokersClientResponse,
  UpdateDbmtUserClientResponse,
  UpdateDbmtUserRequest,
} from '@api-interfaces';
import {
  AddDbmtUserCmsRequest,
  BaseCmsRequest,
  BaseCmsResponse,
  BrokerStatusEntry,
  GetBrokerStatusCmsRequest,
  GetBrokerStatusCmsResponse,
  GetBrokerStatusMultiCmsResponse,
  GetBrokersInfoCmsResponse,
  HandleBrokerCmsRequest,
  StartAllBrokersCmsRequest,
  StopAllBrokersCmsRequest,
  UpdateDbmtUserCmsRequest,
} from '@type';
import {
  AddDbmtUserCmsResponse,
  StartAllBrokersCmsResponse,
  StopAllBrokersCmsResponse,
  UpdateDbmtUserCmsResponse,
} from '@type/cms-response';

/**
 * Broker names per bulk `getbrokerstatus` call. CMS has no length limit on
 * `bname` (dynamic nvplist strings, no HTTP body cap); this only bounds the
 * size of one response (~6 KB per broker with 20 CAS) and CMS time per call.
 */
export const BROKER_STATUS_BULK_CHUNK_SIZE = 50;

/**
 * Service for managing broker operations.
 *
 * Provides high-level business logic for broker-related operations
 * including message handling and service coordination.
 *
 * @category Business Services
 * @since 1.0.0
 */
@Injectable()
export class BrokerService extends BaseService {
  constructor(
    protected readonly hostService: HostService,
    protected readonly cmsClient: CmsHttpsClientService,
    private readonly cmsJobLockService: CmsJobLockService,
    private readonly cmsAccountPermissionService: CmsAccountPermissionService
  ) {
    super(hostService, cmsClient);
  }

  /**
   * Deliberate policy, not a CMS/engine requirement: block every broker
   * start/stop while any CMS job (load/unload/backup/etc.) is actively
   * running anywhere on this host — restarting brokers underneath a job
   * that's mid-write risks corrupting whatever it's in the middle of.
   */
  private async assertNoActiveJob(userId: string, hostUid: string): Promise<void> {
    const active = await this.cmsJobLockService.hasActiveJobForHost(userId, hostUid);
    if (active) {
      throw DatabaseError.OperationInProgress({
        hostUid,
        dbname: active.dbname,
        existingJobId: active.jobId,
      });
    }
  }

  /**
   * Add a DBMT (CMS) user on the host.
   * CMS task: adddbmtuser.
   */
  @HandleCmsErrors()
  async addDbmtUser(
    userId: string,
    hostUid: string,
    request: AddDbmtUserRequest
  ): Promise<AddDbmtUserClientResponse> {
    assertCmsAdminHost(await this.hostService.findHostInternal(userId, hostUid));
    const cmsRequest: AddDbmtUserCmsRequest = {
      task: 'adddbmtuser',
      targetid: request.targetid,
      password: request.password,
      casauth: request.casauth,
      dbcreate: request.dbcreate,
      statusmonitorauth: request.statusmonitorauth,
    };

    const response = await this.executeCmsRequest<
      AddDbmtUserCmsRequest,
      AddDbmtUserCmsResponse
    >(userId, hostUid, cmsRequest);

    return {
      dblist: response.dblist ?? [],
      userlist: response.userlist ?? [],
    };
  }

  /**
   * Update a DBMT (CMS) user on the host.
   * CMS task: updatedbmtuser.
   */
  @HandleCmsErrors()
  async updateDbmtUser(
    userId: string,
    hostUid: string,
    request: UpdateDbmtUserRequest
  ): Promise<UpdateDbmtUserClientResponse> {
    assertCmsAdminHost(await this.hostService.findHostInternal(userId, hostUid));
    const cmsRequest: UpdateDbmtUserCmsRequest = {
      task: 'updatedbmtuser',
      targetid: request.targetid,
      dbauth: request.dbauth ?? [],
      casauth: request.casauth,
      dbcreate: request.dbcreate,
      statusmonitorauth: request.statusmonitorauth,
    };

    const response = await this.executeCmsRequest<
      UpdateDbmtUserCmsRequest,
      UpdateDbmtUserCmsResponse
    >(userId, hostUid, cmsRequest);

    return {
      dblist: response.dblist ?? [],
      userlist: response.userlist ?? [],
    };
  }

  @HandleCmsErrors()
  async getBrokers(userId: string, hostUid: string) {
    const cmsRequest: BaseCmsRequest = {
      task: 'getbrokersinfo',
    };
    const response = await this.executeCmsRequest<BaseCmsRequest, GetBrokersInfoCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );

    return response.brokersinfo;
  }

  @HandleCmsErrors()
  async stopBroker(
    userId: string,
    hostUid: string,
    bname: string
  ): Promise<BrokerStartStopClientResponse> {
    await this.cmsAccountPermissionService.assertBrokerControl(userId, hostUid);
    await this.assertNoActiveJob(userId, hostUid);

    const cmsRequest: HandleBrokerCmsRequest = {
      task: 'broker_stop',
      bname: bname,
    };

    try {
      await this.executeAsyncCmsJobRequest<
        HandleBrokerCmsRequest,
        BaseCmsResponse
      >(userId, hostUid, cmsRequest);
    } catch (err) {
      if (!(await this.isAlreadyStopped(err, userId, hostUid, bname))) throw err;
    }

    return { success: true };
  }

  /**
   * CMS fails a stop when there is nothing to stop: broker_stop with
   * "Broker[<name>] is not running", and both broker_stop and stopbroker with
   * "Cannot open shared memory" once every broker is off. After such a
   * failure the broker state is read again (getbrokersinfo); when the broker,
   * or with no `bname` the whole broker service, is already off, the stop
   * counts as done. Any other state, an unknown broker name, or a failed
   * re-read keeps the stop error.
   */
  private async isAlreadyStopped(
    err: unknown,
    userId: string,
    hostUid: string,
    bname?: string
  ): Promise<boolean> {
    if (!(err instanceof CmsError) || err.code !== CmsErrorCode.REQUEST_FAILED) return false;

    let info: GetBrokersInfoCmsResponse;
    try {
      info = await this.executeCmsRequest<BaseCmsRequest, GetBrokersInfoCmsResponse>(
        userId,
        hostUid,
        { task: 'getbrokersinfo' }
      );
    } catch {
      return false;
    }

    // With every broker off, CMS lists the configured brokers without a state.
    const serviceOff = info.brokerstatus === 'OFF';
    const stopped =
      bname === undefined
        ? serviceOff
        : (info.brokersinfo ?? [])
            .flatMap((list) => list?.broker ?? [])
            .some((broker) => broker?.name === bname && (serviceOff || broker.state === 'OFF'));
    if (stopped) {
      this.logger.log(
        `${bname === undefined ? 'Brokers' : `Broker ${bname}`} on host ${hostUid} ` +
        `already stopped; stop counted as done (CMS: ${err.additionalData?.message ?? err.message})`
      );
    }
    return stopped;
  }

  @HandleCmsErrors()
  async startBroker(
    userId: string,
    hostUid: string,
    bname: string
  ): Promise<BrokerStartStopClientResponse> {
    await this.cmsAccountPermissionService.assertBrokerControl(userId, hostUid);
    await this.assertNoActiveJob(userId, hostUid);

    const cmsRequest: HandleBrokerCmsRequest = {
      task: 'broker_start',
      bname: bname,
    };

    await this.executeAsyncCmsJobRequest<
      HandleBrokerCmsRequest,
      BaseCmsResponse
    >(userId, hostUid, cmsRequest);

    return { success: true };
  }

  @HandleCmsErrors()
  async restartBroker(userId: string, hostUid: string, bname: string): Promise<boolean> {
    await this.stopBroker(userId, hostUid, bname);
    await this.startBroker(userId, hostUid, bname);
    return true;
  }

  /**
   * Get broker status including application server information.
   */
  @HandleCmsErrors()
  async getBrokerStatus(
    userId: string,
    hostUid: string,
    bname: string
  ): Promise<GetBrokerStatusClientResponse> {
    const cmsRequest: GetBrokerStatusCmsRequest = {
      task: 'getbrokerstatus',
      bname: bname,
    };

    const response = await this.executeCmsRequest<
      GetBrokerStatusCmsRequest,
      GetBrokerStatusCmsResponse
    >(userId, hostUid, cmsRequest);

    return this.extractDomainData(response);
  }

  /**
   * Get the status of many brokers with one `getbrokerstatus` call per
   * chunk of BROKER_STATUS_BULK_CHUNK_SIZE names (CMS accepts a
   * comma-separated `bname`), instead of one call per broker.
   *
   * CMS returns `{ broker: [...] }` when `bname` contains a comma and the
   * flat single-broker shape otherwise; both are normalized to a list here.
   *
   * A failed chunk only drops its own brokers: the other chunks' results are
   * kept. An invalid CMS token, or every chunk failing, still throws.
   */
  @HandleCmsErrors()
  async getBrokerStatusBulk(
    userId: string,
    hostUid: string,
    bnames: string[]
  ): Promise<GetBrokerStatusBulkClientResponse> {
    const names = [...new Set(bnames.map((name) => name.trim()).filter(Boolean))];
    const brokers: BrokerStatusEntry[] = [];
    let firstError: unknown;
    let succeeded = 0;

    // Sequential on purpose: CMS serves one host's requests one at a time.
    for (let i = 0; i < names.length; i += BROKER_STATUS_BULK_CHUNK_SIZE) {
      const chunk = names.slice(i, i + BROKER_STATUS_BULK_CHUNK_SIZE);
      let response: GetBrokerStatusCmsResponse & GetBrokerStatusMultiCmsResponse;
      try {
        response = await this.executeCmsRequest<
          GetBrokerStatusCmsRequest,
          GetBrokerStatusCmsResponse & GetBrokerStatusMultiCmsResponse
        >(userId, hostUid, { task: 'getbrokerstatus', bname: chunk.join(',') });
      } catch (err) {
        if (err instanceof CmsError && err.code === CmsErrorCode.INVALID_TOKEN) throw err;
        firstError ??= err;
        this.logger.warn(
          `getbrokerstatus failed for ${chunk.length} broker(s) on host ${hostUid}, keeping the other chunks: ` +
          `${err instanceof Error ? err.message : String(err)}`
        );
        continue;
      }
      succeeded++;

      if (chunk.length === 1) {
        const { bname, time, asinfo, jobinfo } = response;
        brokers.push({ bname, time, asinfo, jobinfo });
      } else {
        brokers.push(...(response.broker ?? []).filter((entry) => entry?.bname));
      }
    }

    if (succeeded === 0 && firstError !== undefined) throw firstError;
    return { brokers };
  }

  @HandleCmsErrors()
  async stopAllBrokers(
    userId: string,
    hostUid: string
  ): Promise<StopAllBrokersClientResponse> {
    await this.cmsAccountPermissionService.assertBrokerControl(userId, hostUid);
    await this.assertNoActiveJob(userId, hostUid);

    const cmsRequest: StopAllBrokersCmsRequest = {
      task: 'stopbroker',
    };
    try {
      await this.executeAsyncCmsJobRequest<
        StopAllBrokersCmsRequest,
        StopAllBrokersCmsResponse
      >(userId, hostUid, cmsRequest);
    } catch (err) {
      if (!(await this.isAlreadyStopped(err, userId, hostUid))) throw err;
    }

    return { success: true };
  }

  @HandleCmsErrors()
  async startAllBrokers(
    userId: string,
    hostUid: string
  ): Promise<StartAllBrokersClientResponse> {
    await this.cmsAccountPermissionService.assertBrokerControl(userId, hostUid);
    await this.assertNoActiveJob(userId, hostUid);

    const cmsRequest: StartAllBrokersCmsRequest = {
      task: 'startbroker',
    };
    await this.executeAsyncCmsJobRequest<
      StartAllBrokersCmsRequest,
      StartAllBrokersCmsResponse
    >(userId, hostUid, cmsRequest);

    return { success: true };
  }
}
