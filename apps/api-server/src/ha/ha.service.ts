import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { BaseService, checkCmsStatusError, HandleCmsErrors } from '@common';
import { pollCmsAsyncJob } from '../common/poll-cms-async-job';
import { HostService } from '@host';
import { DatabaseUserService } from '@database/user/database-user.service';
import { CmsError } from '@error/cms/cms-error';
import { HaJobNode, HaJobRegistry } from './ha-job-registry';
import { Injectable } from '@nestjs/common';
import { cmsNote, existingNodeOf, jobFields, loginOf, newNodeOf, nodeIpsOf, runFields, statusAnswer } from './ha-task-format';
import { HaAddNodesDto, HaAddNodesJobDto, HaAddNodesRollbackDto, HaCheckNodeDto, HaCheckOptionsDto, HaCheckServerDto, HaSshNodeDto } from '@type/index';
import {
  HaReloadCmsRequest,
  HaStartDatabaseCmsRequest,
  HaStartNodeCmsRequest,
  HaStopDatabaseCmsRequest,
  HaStopNodeCmsRequest,
  HeartbeatListCmsRequest,
} from '@type/cms-request';
import {
  HaReloadCmsResponse,
  HaStartDatabaseCmsResponse,
  HaStopDatabaseCmsResponse,
  HeartbeatListCmsResponse,
} from '@type/cms-response';
import { HeartbeatListClientRequest, HeartbeatListClientResponse } from '@api-interfaces';
import { CMS_CONFNAME_HACONF } from '@database/database.constants';
import { GetAllSysParamCmsRequest } from '@type/cms-request/get-all-sys-param-cms-request';
import { GetAllSysParamCmsResponse } from '@type/cms-response/get-all-sys-param-cms-response';
import { parseHaPortIdFromHaConf } from '@util';

/**
 * POC (HA node add): the one CMS task of HA jobs, on the host the job runs from (the master, or a single server
 * it first promotes to one); `action` says what it does.
 * Status, cancel and rollback find the job by its uuid. Linux CMS builds only.
 */
const HA_TASK = 'ha_task';
/** The node add as CMS names it in its jobs and its lock line (`job`); no request sends it. */
const CMS_JOB = 'add_nodes';
// CMS answers a start once it logged in to every node and the script wrote its first state: about 107 s at most. It
// gives up answering at its http_timeout (30 s by default); the start is then followed for all of that time, so that a
// shorter http_timeout does not cut it.
const LATE_START_MS = 110_000;
// CMS has no job of that uuid (status, rollback), and the state the screen gets for it.
const NO_SUCH_JOB = 'no_such_job';
const JOB_GONE = 'gone';

type CmsPocRequest = { task: string } & Record<string, unknown>;

/** The CMS answer a request failed with. */
const failedResponse = (err: unknown): Record<string, unknown> | undefined => (err instanceof CmsError ? err.additionalData?.response : undefined);
/** Why a started run could not be kept in the registry, for the screen. */
const registryErrorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** CMS gave up answering in its own time limit (its note `timeout`); the task it was asked goes on there. */
const isCmsTimeout = (err: unknown) => {
  const note = failedResponse(err)?.note;
  return typeof note === 'string' && /^timeout$/i.test(note.trim());
};

@Injectable()
export class HaService extends BaseService {
  constructor(
    protected readonly hostService: HostService,
    protected readonly cmsClient: CmsHttpsClientService,
    private readonly databaseUserService: DatabaseUserService,
    private readonly jobRegistry: HaJobRegistry
  ) {
    super(hostService, cmsClient);
  }

  /**
   * Get HA heartbeat list data.
   * CMS task: heartbeatlist.
   */
  @HandleCmsErrors()
  async heartbeatList(
    userId: string,
    hostUid: string,
    request: HeartbeatListClientRequest
  ): Promise<HeartbeatListClientResponse> {
    const cmsRequest: HeartbeatListCmsRequest = {
      task: 'heartbeatlist',
      dbmodeall: request.dbmodeall,
    };

    const response = await this.executeCmsRequest<
      HeartbeatListCmsRequest,
      HeartbeatListCmsResponse
    >(userId, hostUid, cmsRequest);

    const data = this.extractDomainData(response);
    const hadbinfolist = Array.isArray(data.hadbinfolist)
      ? data.hadbinfolist
      : (data.hadbinfolist ?? {});

    return {
      ...data,
      hadbinfolist,
      hanodelist: data.hanodelist ?? [],
    };
  }

  /**
   * `dbmodeall` 'y' also runs `cubrid changemode` for every database
   * (hadbinfolist); 'n' with no dblist gives only the nodes
   * (currentnode, currentnodestate, hanodelist), which is all a caller that
   * only needs node roles should ask for (CMS cm_job_task.cpp
   * ts_heartbeat_list, record_ha_topology_to_struct).
   */
  @HandleCmsErrors()
  async heartbeatlistInternal(
    userId: string,
    hostUid: string,
    dbmodeall: 'y' | 'n' = 'y'
  ): Promise<HeartbeatListCmsResponse> {
    const cmsRequest: HeartbeatListCmsRequest = {
      task: 'heartbeatlist',
      dbmodeall,
    };
    return this.executeCmsRequest(userId, hostUid, cmsRequest);
  }

  /**
   * CMS `ha_start` — `{ task, dbname }` + token; success envelope `task: 'ha_start'`.
   * Always one database (`cubrid heartbeat start <db>`); callers starting
   * several send them one at a time, since parallel calls race cub_master's
   * HA activation.
   */
  @HandleCmsErrors()
  async haStart(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<HaStartDatabaseCmsResponse> {
    const cmsRequest: HaStartDatabaseCmsRequest = { task: 'ha_start', dbname };
    return this.executeAsyncCmsJobRequest<HaStartDatabaseCmsRequest, HaStartDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );
  }

  /**
   * CMS `ha_stop` — `{ task, dbname }` + token; success envelope `task: 'ha_stop'`.
   * Always one database (`cubrid heartbeat stop <db>`) — see
   * HaStopDatabaseCmsRequest for why only haStopNode, for a whole-service
   * stop, sends it without one.
   */
  @HandleCmsErrors()
  async haStop(
    userId: string,
    hostUid: string,
    dbname: string
  ): Promise<HaStopDatabaseCmsResponse> {
    const cmsRequest: HaStopDatabaseCmsRequest = { task: 'ha_stop', dbname };
    return this.executeAsyncCmsJobRequest<HaStopDatabaseCmsRequest, HaStopDatabaseCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );
  }
  /**
   * CMS `ha_start` without a dbname (`cubrid heartbeat start`): starts
   * cub_master if needed, activates HA and brings up every `ha_db_list`
   * database. If one of them fails, the engine takes the node's HA down
   * again. Only the whole-service start sends it (its own type, so no
   * other path can leave the dbname out).
   */
  @HandleCmsErrors()
  async haStartNode(userId: string, hostUid: string): Promise<HaStartDatabaseCmsResponse> {
    const cmsRequest: HaStartNodeCmsRequest = { task: 'ha_start' };
    return this.executeAsyncCmsJobRequest<HaStartNodeCmsRequest, HaStartDatabaseCmsResponse>(userId, hostUid, cmsRequest);
  }

  /**
   * CMS `ha_stop` without a dbname (`cubrid heartbeat stop`): deactivates
   * heartbeat on the node, stopping its HA servers, copylogdb and applylogdb;
   * cub_master, CMS and non-HA databases keep running. Only the
   * whole-service stop sends it.
   */
  @HandleCmsErrors()
  async haStopNode(userId: string, hostUid: string): Promise<HaStopDatabaseCmsResponse> {
    const cmsRequest: HaStopNodeCmsRequest = { task: 'ha_stop' };
    return this.executeAsyncCmsJobRequest<HaStopNodeCmsRequest, HaStopDatabaseCmsResponse>(userId, hostUid, cmsRequest);
  }


  /**
   * CMS `ha_reload` — `{ task: 'ha_reload' }` + token; success envelope `task: 'ha_reload'`.
   */
  @HandleCmsErrors()
  async haReload(userId: string, hostUid: string): Promise<HaReloadCmsResponse> {
    const cmsRequest: HaReloadCmsRequest = {
      task: 'ha_reload',
    };
    return this.executeAsyncCmsJobRequest<HaReloadCmsRequest, HaReloadCmsResponse>(
      userId,
      hostUid,
      cmsRequest
    );
  }

  /** CMS fields of a POC call, without empty optional values. */
  private pocRequest(task: string, fields: Record<string, unknown>): CmsPocRequest {
    const request: CmsPocRequest = { task };
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
      request[key] = value;
    }
    return request;
  }

  /** A request of the HA job task (ha_task) with its action. */
  private taskRequest(action: string, fields: Record<string, unknown>): CmsPocRequest {
    return this.pocRequest(HA_TASK, { action, ...fields });
  }

  /**
   * A job's status when CMS has no such job (its folder deleted, or the group made again with another CMS): an
   * answer, job_status `gone`, instead of the failure, so the screen stops asking; the run is marked so in this
   * host's records. Any other failure stays an error.
   */
  private async withJobGone(userId: string, hostUid: string, uuid: string, call: () => Promise<unknown>) {
    try {
      return await call();
    } catch (err) {
      const cms = cmsNote(failedResponse(err));
      if (cms?.code !== NO_SUCH_JOB) throw err;
      await this.jobRegistry.markGone(userId, hostUid, uuid).catch(() => undefined);
      return { uuid, job_status: JOB_GONE, phase: 'done', error: NO_SUCH_JOB, message: cms.message };
    }
  }

  private async pocCall(userId: string, hostUid: string, request: CmsPocRequest) {
    const response = await this.executeCmsRequest<CmsPocRequest, Record<string, unknown>>(userId, hostUid, request);
    return this.extractDomainData(response as { __EXEC_TIME?: unknown; note?: unknown; status?: unknown; task?: unknown });
  }

  /**
   * A start (a check, a plan, a run, an undo) CMS refused, with no job started: an answer for the screen instead of
   * the failure. Another job is running: `busy`, with that job when CMS names it. A node it could not log in to:
   * `login_failed`, with each node's result. Any other cause: `refused`. A job CMS does not have, and a failure CMS
   * gives no cause for (its token, no answer), stay errors.
   */
  private async withRefusal(hostUid: string, call: () => Promise<unknown>) {
    try {
      return await call();
    } catch (err) {
      const response = failedResponse(err);
      const cms = cmsNote(response);
      if (!response || !cms || cms.code === NO_SUCH_JOB) throw err;
      const cause = { error: cms.code, message: cms.message, error_action: cms.action };
      if (cms.code === 'busy') {
        // CMS refuses only for a job running on the host asked.
        const owner = response.lock_owner;
        return { busy: true, ...cause, lock_owner: owner && typeof owner === 'object' ? { ...owner, hostUid } : undefined };
      }
      if (Array.isArray(response.node_checks)) return { login_failed: true, ...cause, node_checks: response.node_checks };
      return { refused: true, ...cause };
    }
  }

  /**
   * Sends a start (a check, a plan, a run, an undo) and gives its answer, also when CMS gave up answering it (its note
   * `timeout`) and goes on with it. CMS keeps that answer under a number of its own (gettaskstatus): a refusal comes
   * from there as it is. A start that went well has that number in place of the job's uuid, so the uuid is read before
   * from the lock line, which CMS writes ahead of the logins ("starting <uuid> <epoch> <job> <action>") and which one
   * job at a time has. Without either the timeout stays.
   */
  private async startJob(userId: string, hostUid: string, request: CmsPocRequest) {
    try {
      return await this.pocCall(userId, hostUid, request);
    } catch (err) {
      const late = failedResponse(err);
      if (!isCmsTimeout(err) || late?.['job-status'] !== 'running') throw err;
      const uuid = typeof request.uuid === 'string' ? request.uuid : await this.uuidOnLock(userId, hostUid, request.action).catch(() => '');
      const { response } = await pollCmsAsyncJob(
        { hostService: this.hostService, cmsClient: this.cmsClient }, userId, hostUid, HA_TASK, late, { deadlineMs: LATE_START_MS }
      ).catch(() => { throw err; });
      checkCmsStatusError(response);
      if (!uuid) throw err;
      const { 'job-status': _taskState, ...answer } = this.extractDomainData(response) as Record<string, unknown>;
      return { ...answer, uuid };
    }
  }

  /** The uuid of the job this host's CMS is starting or running for `action` (its lock line), or ''. */
  private async uuidOnLock(userId: string, hostUid: string, action: unknown): Promise<string> {
    const res = await this.pocCall(userId, hostUid, this.taskRequest('jobs', {})) as { lock?: unknown; jobs?: unknown };
    const [what, uuid, , job, starting] = (typeof res.lock === 'string' ? res.lock : '').trim().split(/\s+/);
    if (!uuid) return '';
    if (what === 'starting') return job === CMS_JOB && starting === action ? uuid : '';
    const row = (Array.isArray(res.jobs) ? res.jobs : []).find((j) => j?.uuid === uuid);
    return what === 'running' && row?.action === action ? uuid : '';
  }

  /**
   * POC: starts the check of this host (CMS ha_task, action check_server), before any node is given. Returns its uuid;
   * the result comes through status (`check`), as for the other checks.
   */
  @HandleCmsErrors()
  async checkServer(userId: string, hostUid: string, request: HaCheckServerDto) {
    return this.withRefusal(hostUid, async () => this.startJob(userId, hostUid, this.taskRequest('check_server', {
      db: request.dbNames,
      ha_port_id: await this.haPortId(userId, hostUid),
      db_accounts: await this.liveDbAccounts(userId, hostUid, request.checkDbNames),
    })));
  }

  /**
   * POC: the check of one node, one to add or an existing one (CMS ha_task, action check_node). The first call has no
   * key and no password: CMS gives the node's key to confirm (`result` hostkey_unknown). With the confirmed key and
   * the password it logs in and starts the node's check: the job's uuid, the key with it. A node whose key or login
   * failed is answered with its code as `result`.
   */
  @HandleCmsErrors()
  async checkNode(userId: string, hostUid: string, request: HaCheckNodeDto) {
    const { role } = request;
    const fields = this.taskRequest('check_node', {
      login: [loginOf(request)],
      new: role ? [newNodeOf({ ...request, role })] : undefined,
      existing: role ? undefined : [existingNodeOf(request)],
      node_ip: nodeIpsOf([request]),
      db: request.dbNames,
      ha_port_id: await this.haPortId(userId, hostUid),
    });
    let keys: Record<string, unknown> = {};
    const res = await this.withRefusal(hostUid, async () => {
      try {
        return await this.startJob(userId, hostUid, fields);
      } catch (err) {
        const { hostkey_type, hostkey_sha256, hostkeys } = failedResponse(err) ?? {};
        if (hostkey_sha256) keys = { hostkey_type, hostkey_sha256, hostkeys };
        throw err;
      }
    }) as Record<string, unknown>;
    if (!res.login_failed && !(res.refused && keys.hostkey_sha256)) return res;
    // CMS's own code only says a login failed (login_failed): why is on the node's line. A node it did not try
    // (not_started) does not say why: CMS's own code does.
    const failed = (res.node_checks as { code?: string; message?: string; action?: string }[] | undefined)?.find((c) => c?.code && c.code !== 'ok' && c.code !== 'not_started');
    return {
      result: failed?.code ?? res.error,
      message: failed?.message ?? res.message,
      error_action: failed?.action ?? res.error_action,
      node_checks: res.node_checks,
      ...keys,
    };
  }

  /** POC: starts the check of the options, with every node given (CMS ha_task, action check_options). */
  @HandleCmsErrors()
  async checkOptions(userId: string, hostUid: string, request: HaCheckOptionsDto) {
    return this.withRefusal(hostUid, async () => this.startJob(userId, hostUid, this.taskRequest('check_options', {
      ...jobFields(request),
      ha_port_id: await this.haPortId(userId, hostUid),
    })));
  }

  /**
   * The logins of the databases the user is logged in to now, for CMS to look
   * for tables without a primary key. A database with only a saved login (not
   * logged in, or logged out) is left out: nothing is read from it. So is one
   * logged in to with another account than the saved one: only the saved login
   * has a password here, and it is not the account the user logged in with.
   */
  private async liveDbAccounts(userId: string, hostUid: string, dbNames: string[] = []) {
    if (dbNames.length === 0) return undefined;
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const accounts = dbNames
      .map((db) => ({ db, user: this.databaseUserService.activeDbLoginUser(userId, hostUid, db, host.token), profile: host.dbProfiles?.[db] }))
      // CUBRID account names are not case sensitive (dba and DBA are one account).
      .filter(({ user, profile }) => user && profile && !profile.loggedOut && profile.id && profile.id.toLowerCase() === user.toLowerCase())
      .map(({ db, profile }) => ({ db, user: profile.id, password: profile.password ?? '' }));
    return accounts.length > 0 ? accounts : undefined;
  }

  /**
   * The group's heartbeat port (`[common]` `ha_port_id` of this host's cubrid_ha.conf), for the job to test between
   * the nodes and to write on a single server it promotes. Undefined when it cannot be read or is not set: CMS then
   * takes the engine's default.
   */
  private async haPortId(userId: string, hostUid: string): Promise<string | undefined> {
    try {
      const res = await this.executeCmsRequest<GetAllSysParamCmsRequest, GetAllSysParamCmsResponse>(userId, hostUid, { task: 'getallsysparam', confname: CMS_CONFNAME_HACONF });
      return parseHaPortIdFromHaConf(res);
    } catch {
      return undefined;
    }
  }

  /**
   * POC: starts a node add (CMS ha_task): `plan` checks every node and writes
   * what run would do, changing nothing; `run` adds the new nodes. Returns its
   * uuid; the result comes through status. The restart confirmations go only
   * with run.
   */
  @HandleCmsErrors()
  async addNodes(userId: string, hostUid: string, request: HaAddNodesDto) {
    const run = request.action === 'run';
    const accounts = run ? undefined : await this.liveDbAccounts(userId, hostUid, request.checkDbNames);
    const haPortId = await this.haPortId(userId, hostUid);
    const res = await this.withRefusal(hostUid, () => this.startJob(userId, hostUid, this.taskRequest(request.action, {
      ...jobFields(request),
      ...(run ? runFields(request) : {}),
      ha_port_id: haPortId,
      db_accounts: accounts,
    })));
    // A run is kept (without passwords) so it can be found again after the browser closed.
    const uuid = (res as { uuid?: unknown })?.uuid;
    if (run && typeof uuid === 'string' && uuid) {
      const reach = (n: HaSshNodeDto): HaJobNode => ({ host: n.host, sshPort: n.sshPort, osUser: n.osUser, hostKeyFingerprint: n.hostKeyFingerprint, ...(n.ip ? { ip: n.ip } : {}) });
      // The job runs on CMS from here: its uuid is answered even when it cannot be kept here (the screen says it
      // cannot be found again from the job list).
      try {
        await this.jobRegistry.add(userId, hostUid, {
          uuid,
          action: 'run',
          startedAt: new Date().toISOString(),
          newNodes: request.newNodes.map((n) => ({ role: n.role, ...reach(n) })),
          existingNodes: request.existingNodes.map(reach),
        });
      } catch (err) {
        return { ...(res as Record<string, unknown>), registry_error: registryErrorText(err) };
      }
    }
    return res;
  }

  /** POC: the runs started on this host (newest first), each with its nodes' logins but no password. */
  async addNodesJobs(userId: string, hostUid: string) {
    // A host no longer in this user's list has no runs to show (its records stay on disk).
    await this.hostService.findHostInternal(userId, hostUid);
    return this.jobRegistry.list(userId, hostUid);
  }

  /** POC: a job's state, its steps, its check or plan and the log after `offset` (CMS ha_task, action status). */
  @HandleCmsErrors()
  async addNodesStatus(userId: string, hostUid: string, request: HaAddNodesJobDto) {
    return this.withJobGone(userId, hostUid, request.uuid, async () => statusAnswer(await this.pocCall(userId, hostUid, this.taskRequest('status', {
      uuid: request.uuid,
      offset: String(request.offset ?? 0),
    }))));
  }

  /** POC: the HA jobs running on this host's CMS (CMS ha_task, action jobs). */
  @HandleCmsErrors()
  async heldJobs(userId: string, hostUid: string) {
    return this.pocCall(userId, hostUid, this.taskRequest('jobs', {}));
  }

  /**
   * POC: cancels the running job; with auto_rollback the script then undoes what it changed (CMS ha_task, action cancel).
   * Refused (as data) when it has ended (job_not_running) or the cancel could not be sent (cancel_failed). A job CMS
   * has no file of (no_such_job) stays an error: one still starting has none yet, so it is not taken as gone.
   */
  @HandleCmsErrors()
  async cancelAddNodes(userId: string, hostUid: string, request: HaAddNodesJobDto) {
    try {
      return await this.pocCall(userId, hostUid, this.taskRequest('cancel', { uuid: request.uuid }));
    } catch (err) {
      const response = failedResponse(err);
      if (response?.error !== 'job_not_running' && response?.error !== 'cancel_failed') throw err;
      return { refused: true, error: response.error, message: response.note };
    }
  }

  /**
   * POC: undoes what an interrupted job changed, from its undo record (CMS ha_task, action rollback, same uuid). The
   * script keeps the job's nodes: only their logins go, without the nodes left out. A node left out that still answers
   * (abandon_node_alive) or could not be checked (abandon_node_unchecked) is not refused here: the job's status says
   * so (rollback_not_started).
   */
  @HandleCmsErrors()
  async rollbackAddNodes(userId: string, hostUid: string, request: HaAddNodesRollbackDto) {
    const abandoned = request.abandonNodes ?? [];
    return this.withJobGone(userId, hostUid, request.uuid, () => this.withRefusal(hostUid, () => (
      this.startJob(userId, hostUid, this.taskRequest('rollback', {
        uuid: request.uuid,
        login: [...request.newNodes, ...request.existingNodes].filter((n) => !abandoned.includes(n.host)).map(loginOf),
        abandon_node: abandoned,
        // Agreed again for each undo: the run's agreement is not kept for it.
        overwrite_changed: request.overwriteChanged ? true : undefined,
        confirm_abandon_unchecked: request.confirmAbandonUnchecked ? true : undefined,
      }))
    )));
  }
}
