import { hostApi } from '../../hostApi';
import { causeOnlyText } from './haPocShared';

// POC (HA node add): a step's check (of this host, of a node, of the options) is a job of its own: its start
// answers with a uuid, and its result (check.json) comes through the job's status once it ended.

const POLL_MS = 1000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Why a check gave no result, from the answer that says so: a refused start, or a job that ended without one (also
 * with a result file that could not be read: check_error). A job that ended well has these as empty texts.
 */
const notRunOf = (res) => ({ error: res?.error, message: res?.message || res?.check_error, error_action: res?.error_action, lock_owner: res?.lock_owner });

/**
 * A check followed from its start answer `res` to its end: { report } (check.json: result, errors, warnings, info),
 * or { notRun } when it gave none (refused, another job running, its state unreadable). null once `isStopped()`
 * (the window is gone): nothing is to be shown.
 */
export async function followCheck(hostUid, res, isStopped) {
  if (!res?.uuid) return { notRun: notRunOf(res) };
  for (;;) {
    await sleep(POLL_MS);
    if (isStopped()) return null;
    let status;
    try {
      // The state only (offset past the log's end: no log).
      status = await hostApi.haAddNodesStatus(hostUid, res.uuid, Number.MAX_SAFE_INTEGER);
    } catch (err) {
      return isStopped() ? null : { notRun: { message: causeOnlyText(err) } };
    }
    if (isStopped()) return null;
    if (status?.job_status === 'running') continue;
    if (status?.check && typeof status.check === 'object') return { report: status.check };
    return { notRun: notRunOf(status) };
  }
}

const NONE = [];
/**
 * A check's state as HaCheckResult takes it: its state, and the errors and warnings of its report.
 * `node`: for the check of one node, its host as the check was asked with: of the warnings only that node's stay (a
 * node's check looks at this host again, and this host's warnings are with the first step's check).
 */
export const checkShown = (check, node) => {
  const warnings = Array.isArray(check?.report?.warnings) ? check.report.warnings : NONE;
  return {
    state: check?.running ? 'running' : check?.report ? 'done' : check?.notRun ? 'notRun' : undefined,
    errors: Array.isArray(check?.report?.errors) ? check.report.errors : NONE,
    warnings: node === undefined ? warnings : warnings.filter((warning) => warning?.node === node),
  };
};

/** A check passed: it gave its result, and found no error (warnings do not stop the wizard). */
export const checkPassed = (check) => {
  const shown = checkShown(check);
  return shown.state === 'done' && shown.errors.length === 0;
};

/**
 * Why a check gave no result, as HaCheckResult shows it ({ reason, items }): another job running on the host (which,
 * its state, where), or the cause NCA knows for the code with what to do and CMS's own text.
 * `notRun`: { error, message, error_action, lock_owner }; `W`: the wizard's labels; `hostName`: this host's.
 */
export const notRunShown = (notRun, W, hostName) => {
  if (!notRun) return undefined;
  const owner = notRun.lock_owner && typeof notRun.lock_owner === 'object' ? notRun.lock_owner : null;
  if (notRun.error === 'busy') {
    return {
      reason: W.busyTitle,
      items: owner ? [
        [W.busyKind, W.busyTask[owner.job] ?? String(owner.job || '-')],
        [W.busyState, [owner.status, owner.action].filter(Boolean).join(' / ') || '-'],
        [W.host, hostName],
      ] : [],
    };
  }
  const known = W.sshCauses[notRun.error];
  const todo = known?.todo || notRun.error_action;
  return {
    reason: known?.cause || notRun.message || notRun.error || '-',
    items: [
      todo && [W.sshLabels.todo, todo],
      known && notRun.message && [W.sshLabels.detail, notRun.message],
    ].filter(Boolean),
  };
};
