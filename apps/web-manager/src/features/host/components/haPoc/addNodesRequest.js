import { isIpv4 } from './haPocShared';

// POC (HA node add): the wizard's state as the requests to this host's
// CMS. Passwords only go in here, when the job starts.
// The shape follows the CMS design draft (ha_add_nodes: a script and the
// API that runs it); the NCA server side waits for its review.

const sshNodeBody = (node) => ({
  ...(node.role ? { role: node.role } : {}),
  host: node.ssh.host.trim(),
  sshPort: Number(node.ssh.sshPort) || 22,
  osUser: node.ssh.osUser.trim(),
  osPassword: node.ssh.osPassword,
  hostKeyFingerprint: node.check?.hostkey_sha256 ?? '',
  ...((node.ssh.ip ?? '').trim() ? { ip: node.ssh.ip.trim() } : {}),
});

/**
 * A single server's databases once the picked ones go to HA: every running
 * one restarts; the running ones not picked come back as single databases;
 * the ones not picked stay single.
 */
export function convertPlan({ picked, running, all }) {
  const inHa = new Set(picked);
  return {
    haDatabases: picked,
    restartDatabases: running,
    otherRunningDatabases: running.filter((name) => !inHa.has(name)),
    singleDatabases: all.filter((name) => !inHa.has(name)),
  };
}

/**
 * ha_add_nodes (action plan or run): the new nodes with their roles, the
 * existing nodes (CMS takes their roles from this host's settings), the
 * options; for a single server also the databases to put in HA. The
 * restart confirmations go only with run: the ones the plan asked for
 * (confirm_required) that the user agreed to (`confirmKeys`).
 */
export function buildAddNodesRequest({ newNodes, peers, options, single, dbNames, checkDbNames, hostsEntries, dbaPasswords }, action = 'plan', confirmKeys = []) {
  const body = {
    action,
    newNodes: newNodes.map(sshNodeBody),
    existingNodes: peers.map((node) => sshNodeBody({ ...node, role: undefined })),
    startHa: options.startHa !== false,
  };
  // How the nodes find IPs by host name, the IPs the user gave in the plan's table, and the transfer limit.
  if (options.nameResolution) body.nameResolution = options.nameResolution;
  if (Array.isArray(hostsEntries) && hostsEntries.length > 0) body.hostsEntries = hostsEntries;
  if (options.transferLimit !== undefined && String(options.transferLimit).trim() !== '') {
    body.transferLimitMbPerSec = Number(options.transferLimit);
  }
  // Whether the new nodes' cubrid.conf [service] gets heartbeat, and a full restart left to the user
  // (with the plan too: its steps then leave the restart out, as the run does).
  if (typeof options.serviceHeartbeat === 'boolean') body.serviceHeartbeat = options.serviceHeartbeat;
  if (options.restartLater) body.restartLater = true;
  // On a failure or cancel the run undoes what it changed (off: it stops there); the plan says what that does.
  body.autoRollback = Boolean(options.autoRollback);
  if (action === 'run') {
    if (confirmKeys.includes('confirm_full_restart') && !options.restartLater) body.confirmFullRestart = true;
    if (confirmKeys.includes('confirm_master_restart')) body.confirmMasterRestart = true;
    if (confirmKeys.includes('confirm_other_db_restart')) body.confirmOtherDbRestart = true;
    if (confirmKeys.includes('confirm_new_node_db_restart')) body.confirmNewNodeDbRestart = true;
    // The HA group lock ended jobs left on nodes, taken over (the plan's stale_locks, agreed).
    if (confirmKeys.includes('clear_stale_locks')) body.clearStaleLocks = true;
    // The HA group lock of a job whose host no longer answers, taken over (stale_locks owner_unreachable, agreed).
    if (confirmKeys.includes('take_over_lost_owner')) body.takeOverLostOwner = true;
    // What an earlier node of a name being added left (the plan's old_records), removed once agreed, with the dba
    // password of each database the plan names ([{ db, password }]; empty when dba has none).
    if (confirmKeys.includes('confirm_old_records_removal')) {
      body.confirmOldRecordsRemoval = true;
      if (Array.isArray(dbaPasswords) && dbaPasswords.length > 0) body.dbaPasswords = dbaPasswords;
    }
  } else if (checkDbNames?.length) {
    // The databases to look for tables without a primary key in (the server adds the live logins).
    body.checkDbNames = checkDbNames;
  }
  if (single) {
    body.dbNames = dbNames;
    body.rollbackConvert = Boolean(options.rollbackConvert);
  }
  // No folders: CMS and the script take each node's $CUBRID_DATABASES.
  return body;
}

/** What the summary step shows: the request with the passwords left out. */
export function summarizeRequest(state) {
  const hide = (node) => ({ ...node, osPassword: node.osPassword ? '••••' : '' });
  const add = buildAddNodesRequest(state);
  const shown = { ...add, newNodes: add.newNodes.map(hide), existingNodes: add.existingNodes.map(hide) };
  if (add.dbaPasswords) shown.dbaPasswords = add.dbaPasswords.map((p) => ({ ...p, password: p.password ? '••••' : '' }));
  return shown;
}

/**
 * Why the new nodes cannot go on yet, or null: each needs its own name
 * (its uname -n, also its address), not one the HA group already has.
 */
export function newNodesProblem(newNodes, takenNames) {
  if (newNodes.length === 0) return 'none';
  const names = newNodes.map((node) => node.ssh.host.trim());
  if (names.some((name, i) => name && names.indexOf(name) !== i)) return 'duplicate';
  if (names.some((name) => takenNames.includes(name))) return 'taken';
  return null;
}

/**
 * The plan table's IPs the user typed, as the request takes them: [{ name, ip }] for each one that is
 * an IPv4 address. They go with every later plan and with the run (the plan then shows them as its
 * IPs, and without them the run would take the proposed ones again); one still being typed (not an
 * address yet) is left out and reported in `invalid`; an emptied one is dropped.
 */
export function hostsEntriesFrom(edits) {
  const entries = [];
  const invalid = [];
  for (const [name, raw] of Object.entries(edits)) {
    const ip = String(raw ?? '').trim();
    if (!ip) continue;
    if (isIpv4(ip)) entries.push({ name, ip });
    else invalid.push(name);
  }
  return { entries, invalid };
}
