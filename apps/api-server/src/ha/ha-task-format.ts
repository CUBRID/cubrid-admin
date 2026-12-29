import { HaAddNodesDto, HaCheckOptionsDto, HaNewNodeDto, HaSshNodeDto } from '@type/index';

/**
 * The HA job task (CMS ha_task) as its script's interface 1.0 has it. Requests: CMS turns every key into an argument
 * of the script by one rule (foo_bar: --foo-bar, an array once per item, true a flag), and the script refuses an
 * argument it does not know, so only its own names go, values are strings, and a choice that is off is left out.
 */

/** A node CMS logs in to; the script never sees it. The log hides os_password at any depth. */
type NodeLogin = Pick<HaSshNodeDto, 'host' | 'sshPort' | 'osUser' | 'ip'> & Partial<Pick<HaSshNodeDto, 'osPassword' | 'hostKeyFingerprint'>>;
export const loginOf = (n: NodeLogin) => ({
  host: n.host,
  ssh_port: String(n.sshPort),
  os_user: n.osUser,
  ...(n.ip ? { ip: n.ip } : {}),
  // Without the confirmed key no password goes: CMS then only reads the node's key.
  ...(n.hostKeyFingerprint ? { hostkey_sha256: n.hostKeyFingerprint, os_password: n.osPassword } : {}),
});

type NodeName = Pick<HaSshNodeDto, 'host' | 'sshPort' | 'osUser'>;
export const existingNodeOf = (n: NodeName) => `${n.host}:${n.sshPort}:${n.osUser}`;
export const newNodeOf = (n: NodeName & Pick<HaNewNodeDto, 'role'>) => `${n.role}:${existingNodeOf(n)}`;
/** The nodes' given addresses. */
export const nodeIpsOf = (nodes: Pick<HaSshNodeDto, 'host' | 'ip'>[]) => nodes.filter((n) => n.ip).map((n) => `${n.host}=${n.ip}`);

const on = (value?: boolean) => (value ? true : undefined);

/** The nodes and options of a node add, the same for the options check, the plan and the run. */
export function jobFields(request: HaCheckOptionsDto): Record<string, unknown> {
  const nodes = [...request.newNodes, ...request.existingNodes];
  const promoting = (request.dbNames?.length ?? 0) > 0;
  return {
    login: nodes.map(loginOf),
    new: request.newNodes.map(newNodeOf),
    existing: request.existingNodes.map(existingNodeOf),
    node_ip: nodeIpsOf(nodes),
    db: request.dbNames,
    hosts_entry: request.hostsEntries?.map((e) => `${e.name}=${e.ip}`),
    name_resolution: request.nameResolution,
    transfer_limit_mb: request.transferLimitMbPerSec === undefined ? undefined : String(request.transferLimitMbPerSec),
    no_start_ha: on(request.startHa === false),
    no_service_heartbeat: on(request.serviceHeartbeat === false),
    auto_rollback: on(request.autoRollback),
    rollback_convert: on(promoting && request.rollbackConvert),
  };
}

/** What the user agreed to: with the run only. The dba passwords go only with the removal they are for. */
export function runFields(request: HaAddNodesDto): Record<string, unknown> {
  return {
    confirm_master_restart: on(request.confirmMasterRestart),
    confirm_other_db_restart: on(request.confirmOtherDbRestart),
    confirm_new_node_db_restart: on(request.confirmNewNodeDbRestart),
    confirm_full_restart: on(request.confirmFullRestart),
    confirm_old_records_removal: on(request.confirmOldRecordsRemoval),
    dba_passwords: request.confirmOldRecordsRemoval
      ? request.dbaPasswords?.map((p) => ({ db: p.db, password: p.password }))
      : undefined,
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** What CMS itself says (cms: { code, message, action }): a refused request, or a job's state only it can tell. */
export function cmsNote(response: unknown): { code: string; message: string; action: string } | undefined {
  const cms = isObject(response) ? response.cms : undefined;
  if (!isObject(cms) || typeof cms.code !== 'string' || !cms.code) return undefined;
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return { code: cms.code, message: text(cms.message), action: text(cms.action) };
}

/**
 * CMS's status answer as the screen reads it: the script's own state (status_json) at the top, under what CMS
 * decides (job_status and phase: the script's are its last words, still "running" once it died). `check`, `plan` and
 * `cms` stay as they are; the nodes come from the plan, the time waited from CMS's clock, and what CMS says of the
 * job (cms) also goes where the screen reads a job's error, or why its rollback did not start.
 */
export function statusAnswer(response: Record<string, unknown>): Record<string, unknown> {
  const { status_json: state, ...rest } = response;
  const answer: Record<string, unknown> = { ...(isObject(state) ? state : {}), ...rest };
  if (isObject(rest.plan) && Array.isArray(rest.plan.nodes)) answer.nodes = rest.plan.nodes;
  if (answer.job_status === 'running' && typeof answer.now === 'number' && typeof answer.waiting_since === 'number') {
    answer.waiting_sec = Math.max(0, answer.now - answer.waiting_since);
  }
  const cms = cmsNote(response);
  if (cms?.code === 'rollback_died_before_start') {
    answer.rollback_not_started = cms.code;
    answer.rollback_not_started_message = cms.message;
  } else if (cms) {
    answer.error = cms.code;
    answer.message = cms.message;
    answer.error_action = cms.action;
  }
  return answer;
}
