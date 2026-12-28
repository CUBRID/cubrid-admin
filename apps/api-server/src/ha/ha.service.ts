import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { BaseService, HandleCmsErrors } from '@common';
import { HostService } from '@host';
import { DatabaseUserService } from '@database/user/database-user.service';
import { CmsError } from '@error/cms/cms-error';
import { HaJobNode, HaJobRegistry } from './ha-job-registry';
import { Injectable } from '@nestjs/common';
import { HaAddNodesDto, HaAddNodesJobDto, HaAddNodesRollbackDto, HaNewNodeDto, HaSshCheckDto, HaSshNodeDto } from '@type/index';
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
 * it first promotes to one); `action` says what it does, and plan and run take the job (`job`: add_nodes).
 * Status, cancel and rollback find the job by its uuid. Linux CMS builds only.
 */
const HA_TASK = 'ha_task';
/** The node add as CMS names it (`job`). */
const CMS_JOB = 'add_nodes';
// action check_ssh: a key scan, the login methods and the login, about 50 s at most (v5); under the
// browser's 60 s.
const SSH_CHECK_TIMEOUT_MS = 55_000;
// After CMS gave up answering a run's start (its http_timeout, 30 s by default): how many times, and how far apart,
// its jobs are asked for the run. About 10 s more, so the answer still comes well under the browser's 60 s.
const LATE_RUN_LOOKS = 6;
const LATE_RUN_LOOK_MS = 2000;
// CMS's note when it has no job of that uuid (status, rollback), and the state the screen gets for it.
const NO_SUCH_JOB = 'no such job';
const JOB_GONE = 'gone';
/** CMS has no job of that uuid: its error no_such_job, or (a CMS without the field) its note. */
const isNoSuchJob = (response: { error?: unknown; note?: unknown } | undefined) => {
  if (!response) return false;
  if (typeof response.error === 'string' && response.error) return response.error === 'no_such_job';
  return typeof response.note === 'string' && response.note.startsWith(NO_SUCH_JOB);
};
// CMS refused a plan, run or undo before it started, for a cause on this server with its own
// fix (its job scripts changed or unsafe, its job folder not writable or its disk under 64 MB free): as data, for
// the screen to say why.
const START_REFUSALS = ['script_tampered', 'script_unsafe', 'job_dir_unwritable', 'job_dir_no_room'];

type CmsPocRequest = { task: string } & Record<string, unknown>;

/** Why a started run could not be kept in the registry, for the screen. */
const registryErrorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** CMS gave up answering in its own time limit (its note `timeout`); the task it was asked goes on there. */
const isCmsTimeout = (err: unknown) => {
  const note = err instanceof CmsError ? err.additionalData?.response?.note : undefined;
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
      if (value !== undefined && value !== null && value !== '') request[key] = value;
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
      if (!isNoSuchJob(err instanceof CmsError ? err.additionalData?.response : undefined)) throw err;
      await this.jobRegistry.markGone(userId, hostUid, uuid).catch(() => undefined);
      const note = (err as CmsError).additionalData?.response?.note;
      return { uuid, job_status: JOB_GONE, phase: 'done', error: 'no_such_job', message: typeof note === 'string' ? note : '' };
    }
  }

  /**
   * A request CMS refused with one of `codes` (its `error`): an answer for the screen, { refused, error, message,
   * error_action }, instead of the failure. Any other failure stays an error.
   */
  private async withRefusal(codes: string[], call: () => Promise<unknown>) {
    try {
      return await call();
    } catch (err) {
      const response = err instanceof CmsError ? err.additionalData?.response : undefined;
      if (!response || typeof response.error !== 'string' || !codes.includes(response.error)) throw err;
      return { refused: true, error: response.error, message: response.message ?? response.note, error_action: response.error_action };
    }
  }

  private async pocCall(userId: string, hostUid: string, request: CmsPocRequest, timeoutMs?: number) {
    const response = await this.executeCmsRequest<CmsPocRequest, Record<string, unknown>>(
      userId,
      hostUid,
      request,
      timeoutMs ? { timeoutMs } : undefined
    );
    return this.extractDomainData(response as { __EXEC_TIME?: unknown; note?: unknown; status?: unknown; task?: unknown });
  }

  /**
   * POC: ssh from this host (the master) to the new slave or a replica (CMS
   * ha_task action check_ssh). Without a fingerprint CMS stops before the password and
   * returns hostkey_unknown with the node's key; with the one the user
   * confirmed and the password it logs in and compares versions.
   */
  @HandleCmsErrors()
  async checkSshConnection(userId: string, hostUid: string, request: HaSshCheckDto) {
    return this.pocCall(userId, hostUid, this.taskRequest('check_ssh', {
      host: request.host,
      ssh_port: String(request.sshPort),
      os_user: request.osUser,
      os_password: request.hostKeyFingerprint ? request.osPassword : undefined,
      hostkey_sha256: request.hostKeyFingerprint,
      ip: request.ip || undefined,
    }), SSH_CHECK_TIMEOUT_MS);
  }

  /**
   * A plan or run answers failure itself, with no job, when CMS could not log
   * in to every node (C3): that answer (error, message, error_action and each
   * node's result) goes to the screen as data with `login_failed`, for it to
   * show per node. Another running job (busy) and a START_REFUSALS code come
   * as data too. Any other failure stays an error.
   */
  private async withLoginFailure(call: () => Promise<unknown>) {
    try {
      return await call();
    } catch (err) {
      const response = err instanceof CmsError ? err.additionalData?.response : undefined;
      // Another job is running (busy): as data too, with that job when CMS names it.
      const note = typeof response?.note === 'string' ? response.note : '';
      if (response && (response.error === 'busy' || note.startsWith('busy'))) {
        return {
          busy: true,
          error: 'busy',
          message: response.message ?? note,
          error_action: response.error_action,
          lock_owner: response.lock_owner,
        };
      }
      // Before the node logins (a failed login keeps its own shape below).
      if (response && !Array.isArray(response.node_checks) && START_REFUSALS.includes(response.error)) {
        return { refused: true, error: response.error, message: response.message ?? note, error_action: response.error_action };
      }
      if (!response || !Array.isArray(response.node_checks)) throw err;
      return {
        login_failed: true,
        error: response.error ?? response.note,
        message: response.message,
        error_action: response.error_action,
        node_checks: response.node_checks,
      };
    }
  }

  /** A node as ha_task takes it; the log hides os_password at any depth. */
  private nodeFields(n: HaSshNodeDto) {
    return {
      host: n.host,
      ssh_port: String(n.sshPort),
      os_user: n.osUser,
      os_password: n.osPassword,
      hostkey_sha256: n.hostKeyFingerprint,
      ip: n.ip || undefined,
    };
  }

  private newNodeFields(n: HaNewNodeDto) {
    return { role: n.role, ...this.nodeFields(n) };
  }

  /**
   * The logins of the databases the user is logged in to now, for CMS to look
   * for tables without a primary key. A database with only a saved login (not
   * logged in, or logged out) is left out: nothing is read from it.
   */
  private async liveDbAccounts(userId: string, hostUid: string, dbNames: string[] = []) {
    if (dbNames.length === 0) return undefined;
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const accounts = dbNames
      .filter((db) => this.databaseUserService.isDbLoginActive(userId, hostUid, db, host.token))
      .map((db) => ({ db, profile: host.dbProfiles?.[db] }))
      .filter(({ profile }) => profile && !profile.loggedOut && profile.id)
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
   * POC: starts a node add (CMS ha_task, job add_nodes): `plan` checks every node and writes
   * what run would do, changing nothing; `run` adds the new nodes. Returns its
   * uuid; the result comes through status. The restart confirmations go only
   * with run.
   */
  @HandleCmsErrors()
  async addNodes(userId: string, hostUid: string, request: HaAddNodesDto) {
    const run = request.action === 'run';
    const yes = (on?: boolean) => (run && on ? 'yes' : undefined);
    const promoting = (request.dbNames?.length ?? 0) > 0;
    const accounts = run ? undefined : await this.liveDbAccounts(userId, hostUid, request.checkDbNames);
    const haPortId = await this.haPortId(userId, hostUid);
    const start = () => this.withLoginFailure(() => this.pocCall(userId, hostUid, this.taskRequest(request.action, {
      job: CMS_JOB,
      ha_port_id: haPortId,
      new_nodes: request.newNodes.map((n) => this.newNodeFields(n)),
      existing_nodes: request.existingNodes.map((n) => this.nodeFields(n)),
      db_names: promoting ? request.dbNames.join(',') : undefined,
      confirm_master_restart: yes(request.confirmMasterRestart),
      confirm_other_db_restart: yes(request.confirmOtherDbRestart),
      confirm_new_node_db_restart: yes(request.confirmNewNodeDbRestart),
      confirm_full_restart: yes(request.confirmFullRestart),
      auto_rollback: request.autoRollback ? 'yes' : 'no',
      // An earlier node's records removed (agreed), with the dba passwords for it: run only, never kept.
      confirm_old_records_removal: yes(request.confirmOldRecordsRemoval),
      dba_passwords: run && request.confirmOldRecordsRemoval && request.dbaPasswords?.length
        ? request.dbaPasswords.map((p) => ({ db: p.db, password: p.password }))
        : undefined,
      service_heartbeat: request.serviceHeartbeat === undefined ? undefined : (request.serviceHeartbeat ? 'yes' : 'no'),
      rollback_convert: promoting ? (request.rollbackConvert ? 'yes' : 'no') : undefined,
      start_ha: request.startHa === false ? 'no' : 'yes',
      name_resolution: request.nameResolution,
      hosts_entries: request.hostsEntries?.length ? request.hostsEntries.map((e) => ({ name: e.name, ip: e.ip })) : undefined,
      transfer_limit_mb_per_sec: request.transferLimitMbPerSec === undefined ? undefined : String(request.transferLimitMbPerSec),
      db_accounts: accounts,
    })));
    let res: unknown;
    try {
      res = await start();
    } catch (err) {
      // CMS gave up answering a run's start while it goes on starting it: the run is the one its lock line names, and
      // once its script is seen running it is answered, and kept below, as started. Not seen running: the failure stays.
      const uuid = run && isCmsTimeout(err) ? await this.runOnLock(userId, hostUid).catch(() => '') : '';
      if (!uuid) throw err;
      res = { uuid, job: CMS_JOB, action: 'run', job_status: 'running' };
    }
    if ((res as { busy?: unknown })?.busy) return this.withOwnerHost(hostUid, res);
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

  /**
   * The uuid of the node add run this host's CMS has running now, or ''. CMS reserves its lock for a job
   * before it logs in to the nodes ("starting <uuid> <epoch> <job> <action>"), the job's script then holds it
   * ("running <uuid> ..."), and one HA job at a time has it: its jobs answer gives that line. A run only reserved is
   * asked about again until its script runs: its start can still fail (a node's login), which leaves no job.
   */
  private async runOnLock(userId: string, hostUid: string): Promise<string> {
    let reserved = '';
    for (let look = 0; look < LATE_RUN_LOOKS; look += 1) {
      if (look > 0) await this.wait(LATE_RUN_LOOK_MS);
      const res = await this.pocCall(userId, hostUid, this.taskRequest('jobs', {})) as { lock?: unknown; jobs?: unknown };
      const [what, uuid, , job, action] = (typeof res?.lock === 'string' ? res.lock : '').trim().split(/\s+/);
      // Another job's line, or none: the run reserved did not start.
      if (!uuid || (reserved && uuid !== reserved)) return '';
      if (what === 'running') {
        // Its job row comes once the script wrote its first state: then it must be a run of this job.
        const row = (Array.isArray(res.jobs) ? res.jobs : []).find((j) => j?.uuid === uuid) as { job?: unknown; action?: unknown } | undefined;
        return !row || (row.job === CMS_JOB && row.action === 'run') ? uuid : '';
      }
      if (what !== 'starting' || job !== CMS_JOB || action !== 'run') return '';
      reserved = uuid;
    }
    return '';
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** POC: the runs started on this host (newest first), each with its nodes' logins but no password. */
  async addNodesJobs(userId: string, hostUid: string) {
    return this.jobRegistry.list(userId, hostUid);
  }

  /** POC: a job's state, its steps, the plan and the log after `offset` (CMS ha_task, action status). */
  @HandleCmsErrors()
  async addNodesStatus(userId: string, hostUid: string, request: HaAddNodesJobDto) {
    return this.withJobGone(userId, hostUid, request.uuid, () => this.pocCall(userId, hostUid, this.taskRequest('status', {
      uuid: request.uuid,
      offset: String(request.offset ?? 0),
    })));
  }

  /** POC: the HA jobs running on this host's CMS (CMS ha_task, action jobs). */
  @HandleCmsErrors()
  async heldJobs(userId: string, hostUid: string) {
    return this.pocCall(userId, hostUid, this.taskRequest('jobs', {}));
  }

  /**
   * A busy answer with the NCA host of the job that refused it (lock_owner): CMS refuses only for a job running on
   * the host asked.
   */
  private withOwnerHost(hostUid: string, res: unknown) {
    const busy = res as { busy?: unknown; lock_owner?: unknown };
    if (!busy?.busy || !busy.lock_owner || typeof busy.lock_owner !== 'object') return res;
    return { ...busy, lock_owner: { ...busy.lock_owner, hostUid } };
  }

  /**
   * POC: cancels the running job; with auto_rollback the script then undoes what it changed (CMS ha_task, action cancel).
   * Refused (as data) when it has ended (job_not_running) or the cancel could not be sent (cancel_failed). A job CMS
   * has no file of (no_such_job) stays an error: one still starting has none yet, so it is not taken as gone.
   */
  @HandleCmsErrors()
  async cancelAddNodes(userId: string, hostUid: string, request: HaAddNodesJobDto) {
    return this.withRefusal(['job_not_running', 'cancel_failed'], () => (
      this.pocCall(userId, hostUid, this.taskRequest('cancel', { uuid: request.uuid }))
    ));
  }

  /** POC: undoes what an interrupted job changed, from its undo record (CMS ha_task, action rollback, same uuid). */
  @HandleCmsErrors()
  async rollbackAddNodes(userId: string, hostUid: string, request: HaAddNodesRollbackDto) {
    // A node left out that still answers (abandon_node_alive), or whose name does not resolve here so it could not be
    // checked (abandon_node_unchecked, without confirmAbandonUnchecked), is refused as data.
    const res = await this.withJobGone(userId, hostUid, request.uuid, () => this.withRefusal(['abandon_node_alive', 'abandon_node_unchecked'], () => (
      this.withLoginFailure(() => this.pocCall(userId, hostUid, this.taskRequest('rollback', {
        uuid: request.uuid,
        new_nodes: request.newNodes.map((n) => this.newNodeFields(n)),
        existing_nodes: request.existingNodes.map((n) => this.nodeFields(n)),
        abandon_nodes: request.abandonNodes?.length ? request.abandonNodes : undefined,
        // Agreed again for each undo: CMS does not keep the run's agreement for it.
        overwrite_changed: request.overwriteChanged ? 'yes' : undefined,
        confirm_abandon_unchecked: request.confirmAbandonUnchecked ? 'yes' : undefined,
      })))
    )));
    return this.withOwnerHost(hostUid, res);
  }
}
