// POC (HA slave add): pieces shared by the wizard's connection checks and its progress view.

export const STATE_STYLE = {
  ok: 'text-emerald-600',
  running: 'text-amber-500',
  success: 'text-emerald-600',
  done: 'text-emerald-600',
  fail: 'text-rose-500',
  failure: 'text-rose-500',
  failed: 'text-rose-500',
  rollback_failed: 'text-rose-500',
  // An undo step not tried (its node blocked or its connection gone): it waits for the next undo, not a failure.
  rollback_not_tried: 'text-amber-600',
  rollback_blocked: 'text-rose-500',
  interrupted: 'text-rose-500',
  cancelled: 'text-slate-500',
  skipped: 'text-slate-400',
  rolled_back: 'text-slate-500',
  pending: 'text-slate-400',
  abandoned: 'text-amber-600',
  gone: 'text-slate-500',
  force_unlocked: 'text-amber-600',
  // An undo cancelled on request: what is left waits for the next undo.
  rollback_cancelled: 'text-amber-600',
};

// How a job ends (ha_task status job_status): done, or failed / cancelled and undone (or not
// entirely), or stopped: its script gone mid-way (interrupted), or a command that did not answer so
// nothing was undone on top of it (rollback_blocked); those two are undone on request. CMS itself
// answers failure (error not_started) for a job whose script never wrote its first state.
// The script writes running while it works (an undo too) and one of these when it ends (finish in
// ha_add_nodes.sh); CMS adds interrupted and failure (ext_ha_add_nodes_status).
export const TERMINAL_JOB_STATES = new Set(['success', 'fail', 'failure', 'cancelled', 'interrupted', 'rolled_back', 'rollback_failed', 'rollback_blocked', 'rollback_cancelled']);
export const UNDO_ON_REQUEST = new Set(['interrupted', 'rollback_blocked']);
// The screen stopped following the job (its state could not be read); CMS may still run it.
export const NOT_WATCHED = 'not_watched';
// CMS has no job of that uuid (its folder deleted, or the group made again with another CMS): the API server's
// answer for CMS's "no such job"; nothing to watch or undo, its run mark and record are cleared.
export const JOB_GONE = 'gone';
export const isJobGone = (job) => job?.job_status === JOB_GONE;

// What this screen keeps on a job itself (CMS never gives these): the log read so far and where it ends, the poll's
// failures, its own errors and the force unlock's results per node; the steps until an answer has them again.
const OWN_JOB_FIELDS = ['uuid', 'log', 'offset', 'steps', 'pollFailures', 'pollError', 'requestError', 'registryError', 'forceUnlockLines'];
/**
 * The job with a CMS answer taken in place of the last one: every CMS field comes from `res` only, since CMS leaves a
 * field out once it no longer holds (waiting_for after the wait, rollback_not_started and rollback_lock_owner after a
 * rollback started, failure and rollback_failed_node after a rollback that ended well); the screen's own fields stay.
 */
export const takeCmsAnswer = (prev, res) => ({
  ...Object.fromEntries(OWN_JOB_FIELDS.filter((k) => prev?.[k] !== undefined).map((k) => [k, prev[k]])),
  ...res,
  uuid: prev?.uuid ?? res?.uuid,
  steps: Array.isArray(res?.steps) ? res.steps : (prev?.steps ?? []),
});
/**
 * A request CMS refused by a code ({ refused, error, message }): ours for the code (cause: what to do) with CMS's
 * text after it, else CMS's text.
 */
export const refusalText = (res, causes = {}) => {
  const known = causes[res?.error];
  if (!known) return res?.message || res?.error || '';
  const ours = [known.cause, known.todo].filter(Boolean).join(': ');
  return res?.message ? `${ours} (${res.message})` : ours;
};
/** A rollback that undid everything but left warnings (rollback_result rolled_back_with_warnings): one per line. */
export const rollbackWarnings = (job) => (job?.rollback_result === 'rolled_back_with_warnings' && typeof job.rollback_warnings === 'string'
  ? job.rollback_warnings.split('; ').map((w) => w.trim()).filter(Boolean)
  : []);

/**
 * What a job could not tidy up at its end (CMS status): the nodes whose HA group lock line stayed
 * (lock_release_failed), those without the copy of their config files a later settings apply compares with
 * (apply_mark_failed), both space separated, the backup files left ("host:path;": backup_left) and the port test
 * listeners that could not be stopped ("; ": listener_left).
 */
const nodeList = (v) => (typeof v === 'string' ? v.split(' ').filter(Boolean) : []);
const itemList = (v, sep) => (typeof v === 'string' ? v.split(sep).map((x) => x.trim()).filter(Boolean) : []);
export const endLeftovers = (job) => ({
  lockNodes: nodeList(job?.lock_release_failed),
  markNodes: nodeList(job?.apply_mark_failed),
  backups: itemList(job?.backup_left, ';'),
  listeners: itemList(job?.listener_left, ';'),
});
export const NO_LEFTOVERS = { lockNodes: [], markNodes: [], backups: [], listeners: [] };
/**
 * An undo cancelled on request (CMS ha_task takes a cancel during a rollback): the step and node it stopped at, the
 * cleanup it left undone and the processes that were starting when it stopped (they may still run). null for any
 * other job. CMS: job_status rollback_cancelled (an automatic undo also auto_rollback_result rollback_cancelled),
 * rollback_stopped_step, rollback_stopped_node, rollback_remaining, rollback_left_starting. Lists are "; " separated.
 */
export const rollbackCancelInfo = (job) => {
  if (!(job?.job_status === 'rollback_cancelled' || job?.auto_rollback_result === 'rollback_cancelled')) return null;
  return {
    step: job.rollback_stopped_step ?? job.step ?? '',
    node: job.rollback_stopped_node ?? job.step_node ?? '',
    remaining: itemList(job.rollback_remaining, ';'),
    leftStarting: itemList(job.rollback_left_starting, ';'),
  };
};
/**
 * What a run says beside its steps (CMS status). `boot`: while it waits (waiting_for), how the databases boot on that
 * node: boot_state none|starting|recovering|recovered|registered|unknown (no answer this time), and recovery_percent
 * with recovery_phase (REDO|UNDO) only while the server logs its recovery; null when none. `leftStarting`: what a
 * cancelled start left booting ("<host>:<program>:<pid>[:<db>]", ";" between them; "<host>:unknown" when its end
 * could not be checked), which the next stop of that node ends; CMS keeps it after an undo too, which does not say
 * whether it ended them. `runWarnings`: what the run took as done with a
 * warning ("; " between them).
 */
export const jobRunNotes = (job) => {
  const state = typeof job?.boot_state === 'string' ? job.boot_state.trim() : '';
  const percent = job?.recovery_percent === undefined || job?.recovery_percent === null || job?.recovery_percent === ''
    ? null : Number(job.recovery_percent);
  return {
    boot: isJobLive(job) && job?.waiting_for && state
      ? { state, percent: Number.isFinite(percent) ? percent : null, phase: typeof job.recovery_phase === 'string' ? job.recovery_phase : '' }
      : null,
    leftStarting: itemList(job?.left_starting, ';').map((item) => {
      const [host, program = '', pid = '', db = ''] = item.split(':');
      return { host, program, pid, db, unknown: program === 'unknown' || !program };
    }),
    // "; " between them (ha_task.sh), as a warning's own text may hold a ";".
    runWarnings: itemList(job?.run_warnings, '; '),
  };
};
/**
 * What the job found on the nodes (CMS status): the nodes that started HA by themselves while a full restart had
 * the group stopped ("host:state ...": self_started, also on a job that ended well), who does not see whom in the
 * heartbeat status ("; ": nodes_not_seen) and the HA ports that did not get through ("; ": port_blocked).
 */
/**
 * A settings apply run held to its plan (plan_uuid) that CMS refused as plan_changed: the changed files and keys that
 * need a restart, then and now ("plan: <host> <file> <key>,...; now: ..."), each as "<host> · <file> · <key>".
 */
export const planChangedLists = (job) => {
  const m = typeof job?.plan_changed === 'string' ? /^plan:\s*(.*?);\s*now:\s*(.*)$/.exec(job.plan_changed) : null;
  if (!m) return null;
  const items = (text) => itemList(text, ',').map((x) => x.split(/\s+/).join(' · '));
  return { plan: items(m[1]), now: items(m[2]) };
};
/**
 * The rest of CMS's notes on a job: a run with nothing to restart that only kept the copies (apply_none), a cancel
 * not taken with only the tidying steps left (cancel_ignored), the nodes whose processes besides HA changed after the
 * plan (fr_changed), the stand-alone utilities that refused the job ("; ": sa_utilities), a stalled full start (the
 * node that took over "<host> <state> <date> <time>", the nodes stopped again and those whose stop failed), and the
 * job files CMS could not read (plan_error, log_error).
 */
export const jobNotes = (job) => {
  const takeover = nodeList(job?.stalled_takeover);
  return {
    applyNone: job?.apply_none === 'yes',
    cancelIgnored: job?.cancel_ignored === 'yes',
    frChanged: nodeList(job?.fr_changed),
    saUtilities: itemList(job?.sa_utilities, ';'),
    stalledTakeover: takeover.length >= 2 ? { host: takeover[0], state: takeover[1], at: takeover.slice(2).join(' ') } : null,
    stalledStopped: nodeList(job?.stalled_stopped_nodes),
    stalledUnstopped: nodeList(job?.stalled_unstopped),
    fileErrors: [job?.plan_error, job?.log_error].filter((e) => typeof e === 'string' && e),
  };
};
export const nodeFindings = (job) => ({
  selfStarted: nodeList(job?.self_started).map((x) => {
    const at = x.indexOf(':');
    return at > 0 ? `${x.slice(0, at)} (${x.slice(at + 1)})` : x;
  }),
  notSeen: itemList(job?.nodes_not_seen, ';'),
  blocked: itemList(job?.port_blocked, ';'),
});

const NOT_STARTED_TEXT = /the rollback did not start \(([a-z_]+)[:)]/;
/**
 * A rollback that did not start (refused or failed before it undid anything): CMS leaves the job as it was and
 * names why (rollback_not_started: busy, lock_owner_unreachable, ...); its list of held jobs only has the message
 * ("the rollback did not start (<code>: ...)"). The code, or ''.
 */
export const rollbackNotStarted = (job) => {
  // The field when CMS gives it (a status answer leaves it out once the last rollback started; the jobs list gives
  // it empty), the message only from an older CMS.
  if (typeof job?.rollback_not_started === 'string') return job.rollback_not_started;
  const found = typeof job?.message === 'string' ? NOT_STARTED_TEXT.exec(job.message) : null;
  return found ? found[1] : '';
};
/** Why the rollback did not start: CMS's own field for it, else that part of the message; or ''. */
export const notStartedMessage = (job) => {
  if (typeof job?.rollback_not_started_message === 'string' && job.rollback_not_started_message) return job.rollback_not_started_message;
  const at = typeof job?.message === 'string' ? job.message.indexOf('the rollback did not start') : -1;
  return at >= 0 ? job.message.slice(at) : '';
};

// How long a job that ended unwell without holding the lock (its lock forced off, or undone with warnings) stays
// in the list of recently ended jobs, to be opened again.
export const RECENT_ENDED_MS = 24 * 60 * 60 * 1000;
/** Such a job: CMS no longer lists it as held, and the screen would have no way to show its result again. */
export const isRecentEndedJob = (st) => st?.job_status === 'force_unlocked' || st?.rollback_result === 'rolled_back_with_warnings';
/** When it ended (epoch ms): its lock forced off, else its end; null when CMS gives neither. */
export const endedAtMs = (st) => {
  const sec = Number(st?.force_unlocked_at) > 0 ? Number(st.force_unlocked_at) : Number(st?.ended_at);
  return sec > 0 ? sec * 1000 : null;
};
// Only runs started in the last week are asked (a lock is forced off, or an undo done, after its run).
const RECENT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * This NCA's runs (`records`, newest first) that ended unwell without holding the lock in the last day, apart
 * from the ones listed already (`items`): { record, status } each, `fetchStatus(uuid)` asked for at most `limit`.
 */
export const findRecentEnded = (records, items, fetchStatus, limit) => {
  const shown = new Set((Array.isArray(items) ? items : []).map((u) => u.record.uuid));
  const now = Date.now();
  const candidates = (Array.isArray(records) ? records : [])
    .filter((r) => r && typeof r.uuid === 'string' && !r.gone && !shown.has(r.uuid) && now - Date.parse(r.startedAt) <= RECENT_LOOKBACK_MS)
    .slice(0, limit);
  return Promise.all(candidates.map((record) => fetchStatus(record.uuid)
    .then((status) => ({ record, status }))
    .catch(() => null)))
    .then((found) => found.filter((f) => f && isRecentEndedJob(f.status)
      && now - (endedAtMs(f.status) ?? Date.parse(f.record.startedAt)) <= RECENT_ENDED_MS));
};
// Polls failed in a row before the screen says so (one a second).
export const POLL_FAILURE_NOTICE = 5;

/**
 * A plan check's failure split by path where CMS lists them ("<node> cannot
 * write: <path> (<why>) <path> (<why>) ..."): [{ path, why }], or null when
 * the text has another form (it is then shown as it is).
 */
export function pathProblems(detail) {
  const text = String(detail ?? '');
  const at = text.indexOf('cannot write:');
  if (at < 0) return null;
  const found = [...text.slice(at + 'cannot write:'.length).matchAll(/(\/\S+) \(([^)]*)\)/g)].map((m) => ({ path: m[1], why: m[2] }));
  return found.length > 0 ? found : null;
}

/**
 * Undoing (undo, the passwords asked again for it, removing the old databases
 * kept aside) is out of the POC: the screens show where a run stopped and what
 * it changed instead. Off here; the code stays.
 */
export const POC_RECOVERY = false;

/** A run that ended without success: failed, cancelled, stopped, or after an undo. */
// force_unlocked: its lock let go by hand (CMS force_unlock), nothing of it undone: what it changed stays shown.
export const ENDED_UNWELL = new Set(['fail', 'failure', 'cancelled', 'interrupted', 'rolled_back', 'rollback_failed', 'rollback_blocked', 'rollback_cancelled', 'force_unlocked']);

/** The steps that promote a single server to an HA master (the convert_* ids). */
export const isPromoteStep = (step) => String(step?.id ?? '').startsWith('convert_');

/** The full restart's steps (the full_* ids): stop every node, then start from the old master. */
export const isFullRestartStep = (step) => String(step?.id ?? '').startsWith('full_');

// The full restart's phases in order, by step id.
const FULL_PHASE_OF = {
  full_stop: 'stop',
  full_start_master: 'masterStart',
  full_master_server: 'masterStart',
  full_start_new: 'masterStart',
  full_wait_master: 'waitActive',
  full_start_existing: 'restStart',
  full_rest: 'restStart',
};
export const FULL_PHASES = ['stop', 'masterStart', 'waitActive', 'restStart'];

/**
 * A job's full restart as its phases with a state each, or [] when the job has none: failed when one of
 * its steps failed, done (or rolled_back) when all are, running when one runs or some are done, else pending.
 */
export function fullRestartPhases(steps) {
  const full = (Array.isArray(steps) ? steps : []).filter(isFullRestartStep);
  if (full.length === 0) return [];
  return FULL_PHASES.map((phase) => {
    const states = full.filter((step) => FULL_PHASE_OF[step.id] === phase).map((step) => step.state);
    let state = 'pending';
    if (states.some((st) => st === 'failed')) state = 'failed';
    else if (states.length > 0 && states.every((st) => st === 'done')) state = 'done';
    else if (states.length > 0 && states.every((st) => st === 'rolled_back')) state = 'rolled_back';
    else if (states.some((st) => st === 'running' || st === 'done')) state = 'running';
    return { phase, state };
  });
}

/** CMS's auto_rollback_result as the screen names it (undone labels). */
const AUTO_ROLLBACK_RESULTS = { rolled_back: 'yes', rollback_failed: 'failed', rollback_blocked: 'blocked', rollback_cancelled: 'cancelled', not_run: 'notRun' };

/**
 * What a run's automatic undo did, from its status, or null: while it runs, for an undo asked afterwards
 * (action rollback), or with nothing to say. With auto_rollback yes, its auto_rollback_result: yes (rolled
 * back), failed, blocked (waits for a command that may still run), notRun (a failure it leaves alone, the
 * reason in auto_rollback_note). Without it, undone no: no (stopped where it failed, the changes stay).
 */
export function undoneResult(job) {
  if (!job || isJobLive(job) || job.action === 'rollback') return null;
  if (job.auto_rollback === 'yes' && AUTO_ROLLBACK_RESULTS[job.auto_rollback_result]) return AUTO_ROLLBACK_RESULTS[job.auto_rollback_result];
  return job.undone === 'no' ? 'no' : null;
}

/**
 * A run still to look at from this host's list: going on, stopped with its lock held until an undo
 * (interrupted, rollback_blocked), an undo that left lines to do, or a full restart whose old master
 * did not become active (the service is down until the group is started again or the run undone), and any
 * run that keeps CMS's HA lock until it is undone (lock_held: changes not undone, or the group stopped).
 */
export const isUnfinishedJob = (st) => isJobLive(st) || UNDO_ON_REQUEST.has(st?.job_status) || st?.lock_held === true
  || (st?.job_status === 'rollback_failed' && Array.isArray(st.unrestored) && st.unrestored.length > 0)
  || (st?.job_status === 'fail' && st?.error === 'master_start_stalled');

/** A step's title: ours by its id when there is one (`titles`: L.stepTitles), CMS's otherwise. */
export const stepTitle = (step, titles) => (step?.id && titles?.[step.id]) || step?.title || step?.id || '';

/**
 * The "what to do" line of a CMS code: ours by the code when the labels say so (`ownTodo`, the Korean
 * ones), with CMS's own line (which may name the node or the command) kept as its detail; CMS's line
 * otherwise, or ours when CMS gives none. `known`: { cause, todo } of the code; `cmsLine`: CMS's line.
 */
export const todoLines = (known, cmsLine, labels) => {
  const cms = typeof cmsLine === 'string' ? cmsLine.trim() : '';
  if (labels?.ownTodo && known?.todo) return { todo: known.todo, cms: cms && cms !== known.todo ? cms : '' };
  return { todo: cms || known?.todo || '', cms: '' };
};

/**
 * The unfinished runs as CMS lists them (action jobs: the jobs that hold the HA lock, either kind), each
 * with NCA's record of the run (its nodes, for an undo) when there is one, else a record of its uuid and
 * start only (noRecord). `held`: CMS's answer; `records`: NCA's records of this host's runs.
 */
export const unfinishedFromHeld = (held, records) => {
  const kept = (Array.isArray(records) ? records : []).filter((r) => r && typeof r.uuid === 'string');
  return rowsOf(held?.jobs).filter((j) => typeof j.uuid === 'string' && j.uuid).map((j) => ({
    record: kept.find((r) => r.uuid === j.uuid) ?? {
      uuid: j.uuid,
      startedAt: Number(j.started_at) > 0 ? new Date(Number(j.started_at) * 1000).toISOString() : '',
      newNodes: [],
      existingNodes: [],
      noRecord: true,
    },
    status: j,
    job: typeof j.job === 'string' && j.job ? j.job : undefined,
  }));
};

/**
 * The other nodes of a job (not the host it ran from), which may keep its HA group lock line after it was let go by
 * force on its host: its status's nodes and the nodes of its record (their address when one was given).
 */
export const otherJobNodes = (job, recordNodes) => {
  const out = new Map();
  for (const n of rowsOf(job?.nodes)) if (typeof n.host === 'string' && n.host && !n.local) out.set(n.host, { node: n.host });
  for (const n of [...(recordNodes?.newNodes ?? []), ...(recordNodes?.existingNodes ?? [])]) {
    if (n && typeof n.host === 'string' && n.host) out.set(n.host, { node: n.host, ...(n.ip ? { ip: n.ip } : {}) });
  }
  return [...out.values()];
};
/** Space-separated items of a CMS field ("host:path host:path"). */
export const spaceItems = (v) => (typeof v === 'string' ? v.split(' ').filter(Boolean) : []);

/**
 * Whether the job still needs polling (and holds the app's changes back): only while CMS says
 * running (an undo is running too). Any other state, known or not, ends it, so a state this
 * screen does not know never keeps the lock.
 */
export const isJobLive = (job) => Boolean(job?.uuid) && job?.job_status === 'running';

/** The rows of what an earlier node of a name being added left (CMS old_records), with a node. */
export const oldRecordRows = (rows) => rowsOf(rows).filter((r) => r && r.node);
/** Whether the replication of such a node still runs on one of them (CMS then refuses the job: old_records_in_use). */
export const oldRecordsInUse = (rows) => oldRecordRows(rows).some((r) => r.replication_running === true);

/**
 * A request whose answer did not come in time (the browser's limit, or CMS's own timeout note): the job it asked
 * for may still have started, so its outcome is looked up instead of shown as a failure (nothing is sent again).
 */
export const isAnswerLate = (err) => {
  if (!err) return false;
  if (!err.response && (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT')) return true;
  return /^timeout$/i.test(String(err.response?.data?.data?.cmsNote ?? '').trim());
};
// How long, and how often, CMS's list of HA jobs is looked at for a job whose start answer came late.
export const LATE_LOOKUP_MS = 3 * 60 * 1000;
export const LATE_LOOKUP_STEP_MS = 3000;
/** The job a start whose answer came late began: CMS's running job of that kind and action (CMS runs one at a time). */
export const lateStartedJob = (held, job, action) => rowsOf(held?.jobs).find((j) => typeof j.uuid === 'string' && j.uuid
  && j.job === job && j.action === action && j.job_status === 'running');

export function errorText(err) {
  return err?.response?.data?.message || err?.message || String(err);
}

/**
 * A failed request's text for a line that already says what failed (the jobs list, the job's state): CMS's own text
 * alone, without the general "CMS failed" sentence before it; otherwise errorText.
 */
export function causeOnlyText(err) {
  const note = err?.response?.data?.data?.cmsNote;
  return typeof note === 'string' && note.trim() ? note.replace(/\s*<end>\s*$/i, '').trim() : errorText(err);
}

let nextNodeId = 1;
/** One node reached over ssh: its inputs, ha_check_ssh's answer, and whether its key was confirmed. */
export const newSshNode = (host = '') => ({
  id: nextNodeId++,
  // ip: optional; CMS then logs in there (the node's name stays host).
  ssh: { host, sshPort: '22', osUser: '', osPassword: '', ip: '' },
  check: null, // { result, message, hostkey_sha256, remote_hostname, ... } | { error }
  checking: false,
  accepted: false,
});

/** The connection-check request body for a node (no password, no key), with its address when one is given. */
export const sshTarget = (ssh) => {
  const ip = (ssh.ip ?? '').trim();
  return { host: ssh.host.trim(), sshPort: Number(ssh.sshPort) || 22, osUser: ssh.osUser.trim(), ...(ip ? { ip } : {}) };
};

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
/** An IPv4 address in dotted form, as CMS takes it. */
export const isIpv4 = (text) => IPV4.test(String(text ?? '').trim());

/** A node's address is left out or is an IPv4 address. */
export const nodeIpOk = (node) => !(node.ssh.ip ?? '').trim() || isIpv4(node.ssh.ip);

/** Checked over ssh with the confirmed key: the only state that lets the setup start. */
export const isSshConfirmed = (node) => node.accepted
  && node.check?.result === 'ok'
  && Boolean(node.check?.hostkey_sha256)
  && Boolean(node.ssh.osPassword);

/**
 * The plan's warning lines without the ones its tables already show (the differences from this
 * server, the master's archive check, the host name problems): CMS writes each of those also as a
 * line, in the form rebuilt here. A line in another form stays.
 */
/** The rows of a table CMS gives: an array, without the entries that are not objects (null and the like). */
export const rowsOf = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : []);

export const warningsBesideTables = (plan) => {
  const notSet = (v) => v || 'not set';
  const shown = new Set([
    ...rowsOf(plan.env_diffs).map((d) => `${d.host}: ${d.key} differs from this server (there: ${notSet(d.value)}; here: ${notSet(d.local_value)})`),
    ...rowsOf(plan.ha_param_diffs).map((d) => `${d.host}: cubrid_ha.conf ${d.key} differs from this server (there: ${notSet(d.value)}; here: ${notSet(d.local_value)})`),
    ...rowsOf(plan.archive_check?.databases).filter((a) => a.status === 'warn').map((a) => `${a.db} on ${plan.archive_check.master}: ${a.message}`),
    ...rowsOf(plan.hosts_table).filter((h) => h.problem).map((h) => `${h.name}: ${h.message}`),
  ]);
  return (Array.isArray(plan.warnings) ? plan.warnings : []).filter((text) => typeof text === 'string' && !shown.has(text));
};

/**
 * The parts of a job shown on their own beside its steps (HaJobProgress views 'details', 'replication' and 'after'):
 * `details` what it found and changed (its databases and nodes, a failure's detail, the lists CMS gives; when in
 * doubt, there is something); `replication` the replication checks; `after` the processes still to restart, what the
 * end left and the old databases kept.
 */
export const jobAfterParts = (job) => {
  const live = isJobLive(job);
  const has = (list) => Array.isArray(list) && list.length > 0;
  const notes = jobNotes(job);
  const findings = nodeFindings(job);
  const details = (!live && spaceItems(job?.changed_kept).length > 0)
    || has(jobRunNotes(job).runWarnings) || has(jobRunNotes(job).leftStarting)
    || has(notes.frChanged) || has(notes.fileErrors) || has(notes.stalledUnstopped) || has(notes.stalledStopped) || has(notes.saUtilities)
    || has(findings.notSeen) || has(findings.blocked) || has(findings.selfStarted)
    || has(rollbackWarnings(job)) || Boolean(planChangedLists(job))
    || rowsOf(job?.old_records_removed).some((r) => r.node) || job?.old_records_restored === 'no'
    || has(job?.db_names) || has(job?.nodes) || ENDED_UNWELL.has(job?.job_status)
    || has(job?.unrestored) || has(job?.abandoned_nodes) || has(job?.abandoned);
  const replication = rowsOf(job?.replication_checks).length > 0;
  const left = isJobLive(job) ? NO_LEFTOVERS : endLeftovers(job);
  const after = (Array.isArray(job?.restart_pending) && job.restart_pending.some((r) => r?.host))
    || Object.values(left).some((items) => items.length > 0)
    || (Array.isArray(job?.kept_db_paths) && job.kept_db_paths.length > 0);
  return { details, replication, after };
};
