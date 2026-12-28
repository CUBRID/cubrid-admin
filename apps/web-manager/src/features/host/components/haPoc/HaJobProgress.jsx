import React, { useContext, useEffect, useRef, useState } from 'react';
import { ReactReduxContext } from 'react-redux';
import { findHostMatchingHaPeer } from '../../haPeerUtils';
import { hostApi } from '../../hostApi';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { ENDED_UNWELL, LATE_LOOKUP_MS, LATE_LOOKUP_STEP_MS, NOT_WATCHED, isAnswerLate, isJobGone, POC_RECOVERY, POLL_FAILURE_NOTICE, STATE_STYLE, UNDO_ON_REQUEST, NO_LEFTOVERS, endLeftovers, errorText, jobNotes, nodeFindings, planChangedLists, fullRestartPhases, otherJobNodes, spaceItems, isJobLive, isPromoteStep, notStartedMessage, refusalText, rollbackNotStarted, rollbackWarnings, rollbackCancelInfo, jobRunNotes, stepTitle, takeCmsAnswer } from './haPocShared';
import FailureSummary from './FailureSummary';
import { useHaJobPolling } from './useHaJobPolling';
import StageSteps from './StageSteps';
import SshProblem, { NodeLoginFailure } from './SshProblem';
import RelogModal from './RelogModal';
import AbandonNodeModal from './AbandonNodeModal';
import ForceUnlockModal from './ForceUnlockModal';
import OldRecords, { OldRecordsRemoved } from './OldRecords';
import BusyOwner from './BusyOwner';
import ReplicationChecks from './ReplicationChecks';

// The job stopped over what an earlier node of the same name left (its list is shown with the failure).
const OLD_RECORD_ERRORS = new Set(['confirm_old_records_removal', 'dba_password_needed', 'dba_login_failed', 'old_records_in_use', 'old_records_failed', 'no_pty_tool']);

/**
 * A run's state, its steps under their stage groups, the log and cancel; for
 * a finished run, the cleanup of the old database folders it moved aside on
 * the new nodes (`cleanupNodes`: their logins, which that request needs
 * again). `promoting`: a single server's promotion is part of the run.
 * `recovery`: undo and cleanup shown (off in the POC, see POC_RECOVERY).
 * `view`: what is shown of the job, all of it by default. A wizard shows its
 * progress ('progress': steps, log, cancel) and its result ('result': failure,
 * undo, what is left) as two steps, with this one component (and its state)
 * kept for both. Each of the two can be split in more: the progress into
 * 'steps' (where the job is, its steps) and 'log'; the result into 'summary'
 * (its state, why it failed, the undo with what it needs agreed), 'details'
 * (the lists of what it found and changed) and 'after' (the restarts still
 * needed, what the end left, the old databases kept); both into 'replication'
 * (its replication checks; see jobAfterParts). `lead`: put first on the
 * state's line (the wizard's buttons for those parts).
 */
// The automatic undo's results that ran it (ha_task.sh auto_rollback_result; not_run: it did not).
const AUTO_UNDO_RAN = new Set(['rolled_back', 'rollback_failed', 'rollback_cancelled', 'rollback_blocked']);
const PROGRESS_VIEWS = new Set(['all', 'progress', 'steps', 'log']);
const REPLICATION_VIEWS = new Set(['all', 'progress', 'result', 'replication']);
const RESULT_VIEWS = new Set(['all', 'result', 'summary', 'details', 'after']);

export default function HaJobProgress({
  hostUid, job, setJob, L, W, cleanupNodes = [], rollbackNodes = null, passwordsKnown = true, promoting = false, causes = {}, sshLabels,
  recovery = POC_RECOVERY, view = 'all', lead: leadNode = null,
}) {
  const [cleanup, setCleanup] = useState(null);
  const [relogOpen, setRelogOpen] = useState(false);
  // CMS could not log in to every node for the undo: shown per node, and the passwords asked again.
  const [undoLoginFailure, setUndoLoginFailure] = useState(null);
  // The nodes CMS could not log in to on the last undo: their passwords are asked (again) too.
  const [retryHosts, setRetryHosts] = useState([]);
  // The old master did not become active in the full restart: the undo restarts the group once more, agreed first.
  const [stallUndoAgreed, setStallUndoAgreed] = useState(false);
  // An undo request on its way: its buttons are off until it is answered.
  const [undoing, setUndoing] = useState(false);
  // Stop watching asked once: confirmed before the run is let go (its lock stays, see useHaRunHint).
  const [stopAsked, setStopAsked] = useState(false);
  // A node gone for good the user is asked about leaving out of the undo, and the nodes the next undo leaves out.
  const [abandonAsk, setAbandonAsk] = useState(null);
  const [abandoning, setAbandoning] = useState([]);
  // The forced release of the job's HA lock: asked (its confirm window), and its request on its way.
  const [forceAsk, setForceAsk] = useState(false);
  const [forcing, setForcing] = useState(false);
  // An undo refused because a lost host's job holds the HA group lock: agreed again to take it over.
  const [takeOverAgreed, setTakeOverAgreed] = useState(false);
  // An undo CMS refused at once because another job holds the lock (busy): that job, and the undo offered again.
  const [undoBusy, setUndoBusy] = useState(null);
  // The other nodes keeping the job's HA group lock line, asked when the force unlock window opens: null while asked;
  // each { node, hostUid } (hostUid null: not a host in NCA).
  const [lockLines, setLockLines] = useState(null);
  // Undo over the files changed again after the job (CMS changed_after_job), agreed for this undo.
  const [overwriteAgreed, setOverwriteAgreed] = useState(false);
  // Nodes left out of the undo whose name does not resolve on the CMS host (abandon_node_unchecked): left out only
  // once the user agrees they checked elsewhere that the nodes are gone, for that undo only.
  const [uncheckedAsk, setUncheckedAsk] = useState(null);
  const [uncheckedAgreed, setUncheckedAgreed] = useState(false);
  const reduxStore = useContext(ReactReduxContext)?.store;
  // An undo whose answer came late: the job's state before it, looked at again until the undo shows.
  const [undoLate, setUndoLate] = useState(null);
  const logRef = useRef(null);
  const stepsRef = useRef(null);
  useHaJobPolling(hostUid, job, setJob);

  // Keeps the step the job is on in view (the steps in a box of their own).
  useEffect(() => {
    const box = stepsRef.current;
    const at = box?.querySelector('li[data-state="running"], li[data-state="failed"]');
    if (box && at) box.scrollTop = Math.max(0, at.offsetTop - box.clientHeight / 2);
  }, [job?.step_no, job?.job_status, view]);
  // Keeps the newest log line in view.
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [job?.log, view]);

  const live = isJobLive(job);
  // An answer about the job itself: CMS no longer has it (gone: shown so, nothing more asked), or CMS refused the
  // request by a code (its words); true when it was one of those.
  const tookAnswer = (res) => {
    if (isJobGone(res)) {
      setJob((prev) => ({ ...takeCmsAnswer(prev, res), requestError: null }));
      return true;
    }
    if (res?.refused) {
      setJob((prev) => ({ ...prev, requestError: refusalText(res, causes) }));
      return true;
    }
    return false;
  };
  // A cancel during the undo is asked again first: the undo stops where it is, and what it has not undone stays.
  const [cancelUndoAsk, setCancelUndoAsk] = useState(false);
  const cancel = async () => {
    setCancelUndoAsk(false);
    try {
      const res = await hostApi.haAddNodesCancel(hostUid, job.uuid);
      if (tookAnswer(res)) return;
      setJob((prev) => ({ ...prev, phase: res?.phase ?? prev.phase }));
    } catch (err) {
      setJob((prev) => ({ ...prev, requestError: errorText(err) }));
    }
  };
  // The force unlock window: the other nodes of the job, by their host in NCA; a node whose CMS lists no line of the
  // job is left out (one that cannot be asked stays in).
  const openForceUnlock = async () => {
    setForceAsk(true);
    setLockLines(null);
    const hosts = reduxStore?.getState()?.host?.hosts ?? [];
    const nodes = otherJobNodes(job, rollbackNodes).map((n) => ({
      node: n.node,
      hostUid: findHostMatchingHaPeer(hosts, { hostname: n.node, ip: n.ip })?.uid ?? null,
    })).filter((n) => n.hostUid !== hostUid);
    const found = await Promise.all(nodes.map(async (n) => {
      if (!n.hostUid) return n;
      const held = await hostApi.haHeldJobs(n.hostUid).catch(() => null);
      return !held || held.group_lock?.uuid === job.uuid ? n : null;
    }));
    setLockLines(found.filter(Boolean));
  };
  // The job's lock on this host goes (nothing of it undone), then its line on each other node listed.
  const forceUnlock = async () => {
    setForceAsk(false);
    setForcing(true);
    const lines = lockLines ?? [];
    try {
      // CMS's answer is the result: lock_removed false only says this host's lock file had no line of the job left
      // (the job is marked as not holding the lock either way).
      const res = await hostApi.haAddNodesForceUnlock(hostUid, job.uuid);
      if (tookAnswer(res)) return;
      const lineResults = await Promise.all(lines.map(async ({ node, hostUid: uid }) => {
        if (!uid) return { node, result: 'unregistered' };
        try {
          const r = await hostApi.haAddNodesForceUnlockLine(uid, job.uuid);
          if (r?.refused) return { node, result: 'not_removed', detail: r.message || r.error };
          return r?.group_lock_removed === true ? { node, result: 'removed' } : { node, result: 'not_removed', detail: `group_lock_removed=${String(r?.group_lock_removed)}` };
        } catch (err) {
          return { node, result: 'not_removed', detail: errorText(err) };
        }
      }));
      setJob((prev) => ({
        ...prev,
        job_status: 'force_unlocked',
        phase: 'done',
        lock_held: false,
        // CMS's status gives both from then on (force_unlocked_from, force_unlocked_at); until it is read again, the
        // answer's previous state and now.
        force_unlocked_from: res?.previous_status || prev.job_status,
        force_unlocked_at: Math.floor(Date.now() / 1000),
        forceUnlockLines: lineResults,
        requestError: null,
      }));
    } catch (err) {
      setJob((prev) => ({ ...prev, requestError: errorText(err) }));
    } finally {
      setForcing(false);
    }
  };
  const cleanupOld = async () => {
    try {
      const res = await hostApi.haAddNodesCleanup(hostUid, job.uuid, cleanupNodes);
      if (tookAnswer(res)) {
        setCleanup(null);
        return;
      }
      setCleanup(res?.login_failed ? { loginFailed: res } : { done: true, res });
    } catch (err) {
      setCleanup({ error: errorText(err) });
    }
  };

  // The nodes whose connection dropped during the job (connection_lost): their passwords are asked again before an undo.
  const lostNodes = Array.isArray(job?.lost_nodes)
    ? job.lost_nodes
    : (job?.error === 'connection_lost' && job?.step_node ? [job.step_node] : []);
  // The nodes with undo left to do (unrestored); none listed on an interrupted job means all of its nodes.
  const unrestoredNodes = [...new Set((Array.isArray(job?.unrestored) ? job.unrestored : []).map((u) => u.node).filter(Boolean))];
  const jobHosts = rollbackNodes ? [...rollbackNodes.newNodes, ...rollbackNodes.existingNodes].map((n) => n.host) : [];
  // Only the passwords the wizard does not hold are asked: the lost nodes' in this tab; after the
  // browser was closed (no password held) those of every node with undo left.
  const askHosts = [...new Set([
    ...(passwordsKnown ? lostNodes : (unrestoredNodes.length > 0 ? unrestoredNodes : jobHosts)),
    ...retryHosts,
  ])];
  // An interrupted or blocked job is undone from its record on request, and one whose undo
  // left lines to do; then it is polled again. An interrupted one also in the POC: CMS keeps its lock
  // (every HA job on the host is refused) until it is undone.
  const interrupted = job?.job_status === 'interrupted';
  // A run that keeps CMS's HA lock until it is undone (changes not undone, or the group stopped): every other HA
  // job is refused meanwhile, so its undo is offered in the POC too.
  const heldLock = !isJobLive(job) && job?.lock_held === true;
  // An undo CMS refused at the HA group lock because the host of the job holding it does not answer: tried again
  // only with the takeover agreed (CMS does not keep a run's agreement for its rollback).
  // A rollback that did not start: CMS left the job as it was (its state and buttons) and says why.
  const notStarted = live ? '' : rollbackNotStarted(job);
  const refusedUndo = (code) => !live && (notStarted === code || (job?.action === 'rollback' && job?.error === code));
  const lostOwnerUndo = refusedUndo('lock_owner_unreachable');
  // An undo refused because another job holds the HA group lock (busy): offered again for a moment later.
  const busyUndo = refusedUndo('busy');
  // Files the job changed that were changed again after it: the undo refused them (or the automatic undo did not
  // run); undone over them only when agreed. Once undone over them, the copies kept of them.
  const changedKept = live ? [] : spaceItems(job?.changed_kept);
  const changedFiles = live || changedKept.length > 0 ? [] : spaceItems(job?.changed_files);
  const changedUndo = refusedUndo('changed_after_job');
  const canUndo = Boolean(rollbackNodes) && (interrupted || heldLock || lostOwnerUndo || busyUndo || changedUndo || (recovery
    && (UNDO_ON_REQUEST.has(job?.job_status) || (job?.job_status === 'rollback_failed' && (unrestoredNodes.length > 0 || lostNodes.length > 0)))));
  const stalled = job?.job_status === 'fail' && job?.error === 'master_start_stalled';
  // An undo stopped on a command that may still run on a node (rollback_blocked): which node and command, and
  // the undo again once it has ended (shown in the POC too: the other HA jobs stay locked until then).
  const blocked = job?.job_status === 'rollback_blocked';
  // Why it stopped (CMS blocked_reason): the node's connection gone (the job cannot log in again), no answer (a command
  // may still run), or a command still running. None (a job file from before CMS said why): no answer. A value not
  // known here: the general words.
  // Nothing of the job undone yet (CMS undone no: an automatic undo held back before it began, or an undo that
  // undid nothing): said as not undone yet, and its button is the undo, not one again. Undone in part, or a job
  // file without the value: the undo stopped.
  const notYetUndone = blocked && job?.undone === 'no';
  const blockedWhy = blocked ? (notYetUndone ? L.notYetUndoneBy : L.blockedBy)?.[job?.blocked_reason || 'no_answer'] : null;
  // The undo, without the nodes given (gone for good): their passwords are not asked, nor sent.
  const startUndo = (abandon = []) => {
    setAbandoning(abandon);
    if (askHosts.some((h) => !abandon.includes(h))) setRelogOpen(true);
    else rollback(rollbackNodes, abandon);
  };
  const rollback = async (nodes = rollbackNodes, abandon = []) => {
    if (undoing) return;
    setUndoing(true);
    const kept = (list) => (list ?? []).filter((n) => !abandon.includes(n.host));
    try {
      // The lost host's takeover goes only when agreed here, for this undo only (CMS does not keep it from the run).
      // Over the files changed after the job only when agreed here, for this undo only.
      const opts = {
        ...(lostOwnerUndo && takeOverAgreed ? { takeOverLostOwner: true } : {}),
        ...(changedFiles.length > 0 && overwriteAgreed ? { overwriteChanged: true } : {}),
        ...(abandon.length > 0 && uncheckedAgreed ? { confirmAbandonUnchecked: true } : {}),
      };
      setTakeOverAgreed(false);
      setOverwriteAgreed(false);
      setUncheckedAgreed(false);
      setUncheckedAsk(null);
      const extra = Object.keys(opts).length > 0 ? [opts] : [];
      const res = await hostApi.haAddNodesRollback(hostUid, job.uuid, { newNodes: kept(nodes?.newNodes), existingNodes: kept(nodes?.existingNodes) }, abandon, ...extra);
      if (res?.login_failed) {
        setUndoLoginFailure(res);
        const failed = (Array.isArray(res.node_checks) ? res.node_checks : []).filter((c) => c.code && c.code !== 'ok').map((c) => c.node);
        setRetryHosts(failed);
        if (askHosts.length > 0 || failed.length > 0) setRelogOpen(true);
        return;
      }
      setUndoLoginFailure(null);
      setRetryHosts([]);
      // Another job holds the lock: the job's state stays as it was, the undo is offered again.
      if (res?.busy) {
        setUndoBusy(res);
        return;
      }
      setUndoBusy(null);
      if (res?.refused && res.error === 'abandon_node_unchecked') setUncheckedAsk(abandon);
      // Refused (a node left out still answers, or could not be checked) or the job gone: the job's state stays as it was.
      if (tookAnswer(res)) return;
      // What CMS said of the run before (its wait, a rollback that did not start, its failure) goes: the undo's own
      // answers say it again. Its nodes, databases and plan stay shown until the first answer.
      setJob((prev) => ({
        ...takeCmsAnswer(prev, { action: 'rollback', job_status: 'running', phase: 'rollback', nodes: prev.nodes, db_names: prev.db_names, plan: prev.plan }),
        requestError: null,
      }));
    } catch (err) {
      if (isAnswerLate(err)) {
        setJob((prev) => ({ ...prev, requestError: null }));
        setUndoLate({ status: job.job_status });
      } else {
        setJob((prev) => ({ ...prev, requestError: errorText(err) }));
      }
    } finally {
      setUndoing(false);
    }
  };
  // The undo's answer came late: the job's state is read again (not the undo asked again) until it runs or changed.
  const uuid = job?.uuid;
  useEffect(() => {
    if (!undoLate || !uuid) return undefined;
    let stopped = false;
    let timer;
    const end = Date.now() + LATE_LOOKUP_MS;
    const look = async () => {
      const res = await hostApi.haAddNodesStatus(hostUid, uuid, Number.MAX_SAFE_INTEGER).catch(() => null);
      if (stopped) return;
      if (res && (isJobLive({ ...res, uuid }) || (res.job_status && res.job_status !== undoLate.status))) {
        setUndoLate(null);
        setJob((prev) => ({ ...takeCmsAnswer(prev, res), requestError: null }));
      } else if (Date.now() >= end) {
        setUndoLate(null);
        setJob((prev) => ({ ...prev, requestError: L.undoLateNotFound }));
      } else {
        timer = setTimeout(look, LATE_LOOKUP_STEP_MS);
      }
    };
    look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [undoLate, uuid, hostUid, setJob, L]);

  // Nodes with undo left that may be gone for good: offered to leave out of the undo (abandon_nodes), after an
  // undo that stopped or failed. The old master left out means the group is not started by the undo.
  const abandonedNodes = Array.isArray(job?.abandoned_nodes) ? job.abandoned_nodes : [];
  const abandonable = (blocked || job?.job_status === 'rollback_failed') && rollbackNodes && !live
    ? [...new Set([job.blocked_node, job.rollback_failed_node, ...lostNodes, ...unrestoredNodes])]
      .filter((h) => typeof h === 'string' && h && jobHosts.includes(h) && !abandonedNodes.includes(h))
    : [];
  const masterHost = (Array.isArray(job?.nodes) ? job.nodes : []).find((n) => n?.role === 'master')?.host;
  const abandonedItems = (Array.isArray(job?.abandoned) ? job.abandoned : []).filter((a) => a && typeof a === 'object');

  const keptPaths = Array.isArray(job?.kept_db_paths) ? job.kept_db_paths : [];
  // Nodes whose cub_master still runs on the host name settings it read when it started (the job wrote new ones).
  const restartPending = Array.isArray(job?.restart_pending) ? job.restart_pending.filter((r) => r?.host) : [];
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  const current = steps.find((step) => String(step.no) === String(job.step_no));
  const currentTitle = current ? stepTitle(current, L.stepTitles) : job.step;
  const where = [job.step_node, job.step_db].filter(Boolean).join(' · ');
  const phases = fullRestartPhases(steps);
  const warnings = rollbackWarnings(job);
  const undoCancelled = rollbackCancelInfo(job);
  const runNotes = jobRunNotes(job);
  // An undo ran after what a cancelled or failed start left: one by hand (action rollback), or the automatic one when
  // it undid something (auto_rollback_result, with undone not "no": a blocked one may not have started). CMS keeps
  // the list after it.
  const undoneSince = job?.action === 'rollback'
    || (AUTO_UNDO_RAN.has(job?.auto_rollback_result) && job?.undone !== 'no');
  // What a cancelled undo lists as its own (rollback_left_starting) is shown with it: here only the rest (what the
  // run left before it; CMS appends the undo's to the run's in left_starting).
  const undoLeft = undoCancelled?.leftStarting ?? [];
  const leftStarting = runNotes.leftStarting.filter((x) => !undoLeft.includes([x.host, x.program, x.pid, x.db].filter(Boolean).join(':')));
  const leftovers = live ? NO_LEFTOVERS : endLeftovers(job);
  const findings = nodeFindings(job);
  const notes = jobNotes(job);
  const planChanged = planChangedLists(job);
  const box = 'flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13';
  const P = PROGRESS_VIEWS.has(view);
  const R = RESULT_VIEWS.has(view);
  // Where a running job is (its step, what it waits for, the cancel) also beside its replication checks.
  const PW = P || (view === 'replication' && live);
  const PS = P && view !== 'log';
  const PL = P && view !== 'steps';
  const RS = R && view !== 'details' && view !== 'after';
  const RD = R && view !== 'summary' && view !== 'after';
  const RA = R && view !== 'summary' && view !== 'details';
  // What the job is and found, beside its steps and in the result's details; what needs a look, beside the steps and
  // in the result's summary.
  const info = PS || RD;
  // What the job covers (its databases, its nodes): beside its steps and in the result's details.
  const covers = PS || RD;
  // What needs a look but is listed on the details alone: counted on the summary.
  const inDetails = view === 'summary'
    ? { unrestored: Array.isArray(job.unrestored) ? job.unrestored.length : 0, left: leftStarting.length, warnings: warnings.length }
    : null;
  const lead = PS || RS;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-13">
        {leadNode}
        <span data-testid="ha-job-status" data-status={job.job_status ?? ''} data-phase={job.phase ?? ''}>
          {L.status}: <span className={STATE_STYLE[job.job_status] ?? ''}>{job.job_status}</span>
          {job.phase ? ` · ${L.phase}: ${job.phase}` : ''}
        </span>
        {RS && heldLock && (
          <Button size="sm" variant="secondary" onClick={openForceUnlock} disabled={forcing || undoing} data-testid="ha-job-force-unlock">{L.forceUnlockButton}</Button>
        )}
        {PW && <Button size="sm" variant="secondary" onClick={() => (job.phase === 'rollback' ? setCancelUndoAsk(true) : cancel())} disabled={!live || cancelUndoAsk} data-testid="ha-job-cancel">{L.cancel}</Button>}
        {RS && canUndo && !blocked && !stalled && (
          <Button size="sm" variant="secondary" onClick={() => startUndo()} disabled={undoing || Boolean(undoLate) || (lostOwnerUndo && !takeOverAgreed) || (changedFiles.length > 0 && !overwriteAgreed)} data-testid="ha-job-undo">
            {busyUndo || undoBusy ? L.undoAgainLater : L.rollback}
          </Button>
        )}
      </div>
      {PW && cancelUndoAsk && live && job.phase === 'rollback' && (
        <div className={box} data-testid="ha-job-cancel-undo-ask">
          <span>{L.cancelUndoAsk}</span>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setCancelUndoAsk(false)} data-testid="ha-job-cancel-undo-keep">{L.cancelUndoKeep}</Button>
            <Button size="sm" variant="danger" onClick={cancel} data-testid="ha-job-cancel-undo-go">{L.cancelUndoGo}</Button>
          </div>
        </div>
      )}
      {RS && undoCancelled && (
        <div className={box} data-testid="ha-job-undo-cancelled">
          <Typography variant="label">{L.undoCancelledTitle}</Typography>
          {(undoCancelled.step || undoCancelled.node) && (
            <span data-testid="ha-job-undo-cancelled-at">{L.undoCancelledAt([undoCancelled.step, undoCancelled.node].filter(Boolean).join(' · '))}</span>
          )}
          {undoCancelled.remaining.length > 0 && (
            <div className="flex flex-col gap-0.5" data-testid="ha-job-undo-cancelled-remaining">
              <span className="font-semibold">{L.undoCancelledRemaining}</span>
              {undoCancelled.remaining.map((r) => <span key={r} className="font-mono break-all">{r}</span>)}
            </div>
          )}
          {undoCancelled.leftStarting.length > 0 && (
            <div className="flex flex-col gap-0.5 text-rose-700 dark:text-rose-300" data-testid="ha-job-undo-cancelled-starting">
              <span className="font-semibold">{L.undoCancelledStarting}</span>
              {undoCancelled.leftStarting.map((r) => <span key={r} className="font-mono break-all">{r}</span>)}
            </div>
          )}
        </div>
      )}
      {RS && changedFiles.length > 0 && (
        <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid="ha-job-changed-files">
          <Typography variant="label">{L.changedFilesTitle}</Typography>
          {changedFiles.map((f) => <span key={f} className="font-mono break-all">{f}</span>)}
          {canUndo && (
            <Checkbox label={L.overwriteChangedConfirm} checked={overwriteAgreed} onChange={(e) => setOverwriteAgreed(e.target.checked)} data-testid="ha-job-overwrite-changed-confirm" />
          )}
        </div>
      )}
      {RD && changedKept.length > 0 && (
        <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid="ha-job-changed-kept">
          <Typography variant="label">{L.changedKeptTitle}</Typography>
          {changedKept.map((f) => <span key={f} className="font-mono break-all">{f}</span>)}
        </div>
      )}
      {RS && canUndo && lostOwnerUndo && (
        <Checkbox label={L.takeOverLostOwnerConfirm} checked={takeOverAgreed} onChange={(e) => setTakeOverAgreed(e.target.checked)} data-testid="ha-job-lost-owner-confirm" />
      )}
      {/* The way out when the undo cannot finish: HA brought back by hand, then the lock let go (no record needed). */}
      {RS && heldLock && !blocked && !interrupted && (
        <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-lock-held">{L.lockHeldNote}</span>
      )}
      {forceAsk && <ForceUnlockModal L={L} lines={lockLines} onCancel={() => setForceAsk(false)} onConfirm={forceUnlock} />}
      {RS && job.job_status === 'force_unlocked' && Array.isArray(job.forceUnlockLines) && job.forceUnlockLines.length > 0 && (
        <div className="flex flex-col gap-1 text-13" data-testid="ha-job-force-unlock-lines">
          <Typography variant="label">{L.forceUnlockLinesResultTitle}</Typography>
          {job.forceUnlockLines.map((l) => (
            <span key={l.node} className={l.result === 'removed' ? '' : 'text-rose-600 dark:text-rose-300'} data-testid={`ha-job-force-unlock-line-${l.node}`}>
              {l.node}: {l.result === 'removed' ? L.lineRemoved : l.result === 'unregistered' ? L.lineUnregistered : L.lineNotRemoved(l.detail)}
            </span>
          ))}
        </div>
      )}
      {RS && job.job_status === 'force_unlocked' && (
        <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-force-unlocked">{L.forceUnlockedNote(job.force_unlocked_from, Number(job.force_unlocked_at) > 0 ? new Date(Number(job.force_unlocked_at) * 1000).toLocaleString() : '')}</span>
      )}
      {info && runNotes.runWarnings.length > 0 && (
        <div className={box} data-testid="ha-job-run-warnings">
          <Typography variant="label">{L.runWarningsTitle}</Typography>
          {runNotes.runWarnings.map((w) => <span key={w} className="break-words">{w}</span>)}
        </div>
      )}
      {/* A cancelled start's processes (those a cancelled undo lists are shown with it there). */}
      {RD && leftStarting.length > 0 && (
        <div className={box} data-testid="ha-job-left-starting">
          <Typography variant="label">{L.leftStartingTitle}</Typography>
          <span className="text-amber-700 dark:text-amber-300">{undoneSince ? L.leftStartingAfterUndo : L.leftStartingNote}</span>
          {leftStarting.map((x) => (
            <span key={`${x.host}|${x.program}|${x.pid}|${x.db}`} className="font-mono break-all">
              {x.unknown ? L.leftStartingUnknown(x.host) : `${x.host}: ${[x.program, x.pid, x.db].filter(Boolean).join(' ')}`}
            </span>
          ))}
        </div>
      )}
      {RD && warnings.length > 0 && (
        <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid="ha-job-rollback-warnings">
          <Typography variant="label">{L.rollbackWarningsTitle}</Typography>
          {warnings.map((w) => <span key={w} className="break-words">{w}</span>)}
        </div>
      )}
      {RD && planChanged && (
        <div className={box} data-testid="ha-job-plan-changed">
          <Typography variant="label">{L.planChangedTitle}</Typography>
          {[['plan', L.planChangedPlan], ['now', L.planChangedNow]].map(([k, title]) => (
            <div key={k} className="flex flex-col gap-0.5" data-testid={`ha-job-plan-changed-${k}`}>
              <span className="font-medium">{title}</span>
              {planChanged[k].length > 0
                ? planChanged[k].map((x) => <span key={x} className="font-mono break-all">{x}</span>)
                : <span className="text-slate-500">-</span>}
            </div>
          ))}
        </div>
      )}
      {RS && notes.applyNone && <span className="text-13" data-testid="ha-job-apply-none">{L.applyNone}</span>}
      {notes.cancelIgnored && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-cancel-ignored">{L.cancelIgnored}</span>}
      {info && notes.frChanged.length > 0 && <span className="text-13" data-testid="ha-job-fr-changed">{L.frChanged(notes.frChanged.join(', '))}</span>}
      {lead && notes.stalledTakeover && (
        <span className="text-13 text-rose-600 dark:text-rose-300" data-testid="ha-job-stalled-takeover">{L.stalledTakeover(notes.stalledTakeover.host, notes.stalledTakeover.state, notes.stalledTakeover.at)}</span>
      )}
      {RD && notes.fileErrors.length > 0 && (
        <div className="flex flex-col gap-0.5 text-13 text-rose-600 dark:text-rose-300" data-testid="ha-job-file-errors">
          <span>{L.jobFilesUnread}</span>
          {notes.fileErrors.map((e) => <span key={e} className="font-mono break-all">{e}</span>)}
        </div>
      )}
      {[['ha-job-stalled-unstopped', L.stalledUnstopped, notes.stalledUnstopped], ['ha-job-stalled-stopped', L.stalledStopped, notes.stalledStopped],
        ['ha-job-sa-utilities', L.saUtilitiesTitle, notes.saUtilities],
        ['ha-job-nodes-not-seen', L.nodesNotSeenTitle, findings.notSeen, true], ['ha-job-port-blocked', L.portBlockedTitle, findings.blocked, true],
        ['ha-job-self-started', L.selfStartedTitle, findings.selfStarted, true]]
        // What the run finds on the nodes as it goes on is on its progress too.
        .filter(([, , items, asItGoes]) => (RD || (asItGoes && PS)) && items.length > 0)
        .map(([testId, title, items]) => (
          <div key={testId} className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid={testId}>
            <Typography variant="label">{title}</Typography>
            {items.map((x) => <span key={x} className="font-mono break-all">{x}</span>)}
          </div>
        ))}
      {RA && (leftovers.lockNodes.length > 0 || leftovers.markNodes.length > 0 || leftovers.backups.length > 0 || leftovers.listeners.length > 0) && (
        <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid="ha-job-end-left">
          <Typography variant="label">{L.endLeftTitle}</Typography>
          {leftovers.lockNodes.length > 0 && (
            <span data-testid="ha-job-lock-release-failed">{L.lockReleaseFailed}: <span className="font-mono">{leftovers.lockNodes.join(', ')}</span></span>
          )}
          {leftovers.markNodes.length > 0 && (
            <span data-testid="ha-job-apply-mark-failed">{L.applyMarkFailed}: <span className="font-mono">{leftovers.markNodes.join(', ')}</span></span>
          )}
          {leftovers.backups.length > 0 && (
            <span data-testid="ha-job-backup-left">
              {L.backupLeft}:
              {leftovers.backups.map((b) => <span key={b} className="block font-mono break-all">{b}</span>)}
            </span>
          )}
          {leftovers.listeners.length > 0 && (
            <span data-testid="ha-job-listener-left">
              {L.listenerLeft}:
              {leftovers.listeners.map((x) => <span key={x} className="block font-mono break-all">{x}</span>)}
            </span>
          )}
        </div>
      )}
      {/* What an earlier node of the same name left: listed when the job stopped over it; what the run removed, and
          after an undo that it was not put back. */}
      {RS && OLD_RECORD_ERRORS.has(job.error) && <OldRecords rows={job.old_records} L={L} testId="ha-job-old-records" />}
      {RD && <OldRecordsRemoved job={job} L={L} testId="ha-job-old-records-removed" />}
      {RS && interrupted && rollbackNodes && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-interrupted">{L.interruptedNote}</span>}
      {RS && blocked && (
        <div className="flex flex-col gap-2 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid="ha-job-blocked">
          <Typography variant="h4">{blockedWhy?.title ?? (notYetUndone ? L.notYetUndoneTitle : L.blockedTitle)}</Typography>
          {(job.blocked_node || job.blocked_command) && (
            <span data-testid="ha-job-blocked-where">
              <b className="font-mono">{job.blocked_node || '-'}</b>{job.blocked_command ? <> · <code className="font-mono break-all">{job.blocked_command}</code></> : null}
            </span>
          )}
          <span className="text-amber-700 dark:text-amber-300" data-testid="ha-job-blocked-todo">{blockedWhy?.todo ?? (notYetUndone ? L.notYetUndoneTodo : L.blockedTodo)}</span>
          {rollbackNodes && (
            <div>
              <Button size="sm" variant="secondary" onClick={() => startUndo()} disabled={live || undoing} data-testid="ha-job-blocked-undo">{notYetUndone ? L.rollback : L.blockedRetry}</Button>
            </div>
          )}
        </div>
      )}
      {PW && job.step_no && job.step_count ? (
        <span className="text-13">
          {L.stepOf(job.step_no, job.step_count)}, {promoting && isPromoteStep(current) ? `${L.promoteGroup} · ` : ''}{currentTitle}{where ? ` (${where})` : ''}
        </span>
      ) : null}
      {/* What a running job waits for, with no time limit (CMS waiting_for, waiting_node, waiting_sec): its way out is Cancel. */}
      {PW && live && L.waitingFor[job.waiting_for] && (
        <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-waiting">
          {L.waitingFor[job.waiting_for](Math.floor((Number(job.waiting_sec) || 0) / 60), job.waiting_node || '-')}
        </span>
      )}
      {PS && runNotes.boot && (
        <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-boot">
          {L.bootLine(L.bootState[runNotes.boot.state] ?? runNotes.boot.state, runNotes.boot.percent, runNotes.boot.phase)}
        </span>
      )}
      {PS && phases.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-13" data-testid="ha-job-full-restart">
          <span className="font-medium">{L.fullPhaseTitle}:</span>
          {phases.map((p, i) => (
            <span key={p.phase} className="flex items-center gap-2" data-testid={`ha-job-full-phase-${p.phase}`} data-state={p.state}>
              {i > 0 && <span className="text-slate-400">{'→'}</span>}
              <span className={STATE_STYLE[p.state] ?? ''}>{L.fullPhases[p.phase]}</span>
            </span>
          ))}
        </div>
      )}
      {covers && Array.isArray(job.db_names) && job.db_names.length > 0 && (
        <span className="text-13">{L.databases}: {job.db_names.join(', ')}</span>
      )}
      {/* Refused because another job holds the HA group lock: that job, to open. */}
      {RS && notStarted && (
        <span className="text-13 text-rose-600 dark:text-rose-300" data-testid="ha-job-rollback-not-started">{L.rollbackNotStarted(causes[notStarted]?.cause ?? notStarted)}</span>
      )}
      {RS && W && !live && job.error === 'busy' && notStarted !== 'busy' && !undoBusy && <BusyOwner busy={job} W={W} testId="ha-job-busy" />}
      {/* The rollback refused as busy: the job that refused it (rollback_lock_owner, not the job's own lock_owner), to open. */}
      {RS && W && notStarted === 'busy' && !undoBusy && (
        <BusyOwner busy={{ lock_owner: job.rollback_lock_owner, message: notStartedMessage(job) }} W={W} testId="ha-job-busy" />
      )}
      {RS && undoBusy && (W ? <BusyOwner busy={undoBusy} W={W} testId="ha-job-undo-busy" /> : (
        <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-job-undo-busy">{undoBusy.message}</span>
      ))}
      {/* A known cause (or CMS's own action line): the node, the cause and what to do; otherwise CMS's text. */}
      {/* (The top-level `action` is plan/run; what to do is `error_action`.) */}
      {!RS ? null : ENDED_UNWELL.has(job.job_status) && sshLabels ? (
        <FailureSummary job={job} L={L} causes={causes} sshLabels={sshLabels} part={view === 'summary' ? 'summary' : 'all'} />
      ) : job.error && sshLabels && (causes[job.error] || job.error_action) ? (
        <SshProblem node={job.step_node} code={job.error} message={job.message} hint={job.error_action} causes={causes} labels={sshLabels} testId="ha-job-problem" />
      ) : (job.error || job.message) && (
        <span className="text-13 text-rose-500">{[job.error, job.message].filter(Boolean).join(': ')}</span>
      )}
      {inDetails && (inDetails.unrestored + inDetails.left + inDetails.warnings) > 0 && (
        <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-in-details" data-unrestored={inDetails.unrestored} data-left={inDetails.left} data-warnings={inDetails.warnings}>
          {L.moreInDetails(inDetails)}
        </span>
      )}
      {view === 'details' && ENDED_UNWELL.has(job.job_status) && sshLabels && (
        <FailureSummary job={job} L={L} causes={causes} sshLabels={sshLabels} part="details" />
      )}
      {RS && job.downtime_sec !== undefined && job.downtime_sec !== null && job.downtime_sec !== '' && (
        <span className="text-13">{L.downtime(job.downtime_sec)}</span>
      )}
      {RS && job.full_restart_downtime_sec !== undefined && job.full_restart_downtime_sec !== null && job.full_restart_downtime_sec !== '' && (
        <span className="text-13" data-testid="ha-job-full-downtime">{L.fullDowntime(job.full_restart_downtime_sec)}</span>
      )}
      {RS && stalled && (
        <div className="flex flex-col gap-2 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10 text-13" data-testid="ha-job-stalled">
          <Typography variant="h4">{L.stalledTitle}</Typography>
          <span>{L.stalledNote}</span>
          {rollbackNodes && (
            <>
              <Checkbox label={L.stalledConfirm} checked={stallUndoAgreed} onChange={(e) => setStallUndoAgreed(e.target.checked)} data-testid="ha-job-stalled-confirm" />
              <div>
                <Button size="sm" variant="secondary" onClick={() => startUndo()} disabled={!stallUndoAgreed || undoing} data-testid="ha-job-stalled-undo">{L.stalledUndo}</Button>
              </div>
            </>
          )}
        </div>
      )}
      {covers && Array.isArray(job.nodes) && job.nodes.length > 0 && (
        <span className="text-13">{L.nodes}: {job.nodes.map((n) => `${n.host} (${n.role}${n.new ? `, ${L.newNode}` : ''})`).join(', ')}</span>
      )}
      {RS && undoLate && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-undo-late">{L.undoLate}</span>}
      {job.requestError && <span className="text-13 text-rose-500">{job.requestError}</span>}
      {job.registryError && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-registry-error">{L.registryError(job.registryError)}</span>}
      {/* Its state cannot be read (host disconnected, CMS restarted, the job gone): what failed, and the ways out. */}
      {PW && live && (job.pollFailures || 0) >= POLL_FAILURE_NOTICE && (
        <div className="flex flex-col gap-2 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10 text-13" data-testid="ha-job-poll-failing">
          <span className="text-rose-600 dark:text-rose-300">{L.pollFailing(job.pollFailures, job.pollError)}</span>
          <span>{L.pollFailingHint}</span>
          {stopAsked ? (
            <div className="flex flex-col gap-2" data-testid="ha-job-stop-confirm">
              <span className="text-amber-700 dark:text-amber-300">{L.stopWatchingConfirm}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setStopAsked(false)} data-testid="ha-job-stop-no">{L.keepWatching}</Button>
                <Button size="sm" variant="secondary" onClick={() => setJob((prev) => ({ ...prev, job_status: NOT_WATCHED }))} data-testid="ha-job-stop-yes">{L.stopWatchingYes}</Button>
              </div>
            </div>
          ) : (
            <div>
              <Button size="sm" variant="secondary" onClick={() => setStopAsked(true)} data-testid="ha-job-stop">{L.stopWatching}</Button>
            </div>
          )}
        </div>
      )}
      {job.job_status === NOT_WATCHED && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-not-watched">{L.notWatchedNote}</span>}
      {RS && isJobGone(job) && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-job-gone">{L.goneNote}</span>}
      {RS && undoLoginFailure && sshLabels && (
        <NodeLoginFailure failure={undoLoginFailure} causes={causes} labels={sshLabels} title={L.loginFailedTitle} testId="ha-undo-login-failed" />
      )}

      {relogOpen && (
        <RelogModal
          hosts={askHosts.filter((h) => !abandoning.includes(h))}
          lost={lostNodes}
          note={passwordsKnown ? L.relogNote : L.relogNoteReopened}
          L={L}
          onCancel={() => setRelogOpen(false)}
          onSubmit={(passwords) => {
            setRelogOpen(false);
            // Those nodes take the passwords just entered; in this tab the others keep what the wizard
            // holds, after a reopen only the nodes asked go (the only ones with a password).
            const asked = askHosts.filter((h) => !abandoning.includes(h));
            const withNew = (node) => (asked.includes(node.host) ? { ...node, osPassword: passwords[node.host] } : node);
            const keep = (node) => passwordsKnown || asked.includes(node.host);
            rollback({
              newNodes: rollbackNodes.newNodes.filter(keep).map(withNew),
              existingNodes: rollbackNodes.existingNodes.filter(keep).map(withNew),
            }, abandoning);
          }}
        />
      )}

      {PS && (
        <>
          {view !== 'steps' && <Typography variant="label">{L.steps}</Typography>}
          {view === 'steps' ? (
            <div ref={stepsRef} className="relative h-64 overflow-auto rounded border border-slate-200 dark:border-white/10 p-3">
              <StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={promoting} states testId="ha-job-steps" />
            </div>
          ) : (
            <StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={promoting} states testId="ha-job-steps" />
          )}
        </>
      )}

      {RD && Array.isArray(job.unrestored) && job.unrestored.length > 0 && (
        <div className="flex flex-col gap-1 text-13 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid="ha-job-unrestored">
          <Typography variant="label">{L.unrestored}</Typography>
          {job.unrestored.map((item) => (
            <span key={`${item.node}|${item.kind}|${item.path}`} className="font-mono">{item.node} · {item.kind} · {item.path}</span>
          ))}
        </div>
      )}
      {RS && uncheckedAsk && !live && (
        <div className={box} data-testid="ha-job-abandon-unchecked">
          <Checkbox label={L.abandonUncheckedConfirm(uncheckedAsk.join(', '))} checked={uncheckedAgreed} onChange={(e) => setUncheckedAgreed(e.target.checked)} data-testid="ha-job-abandon-unchecked-confirm" />
          <div>
            <Button size="sm" variant="secondary" onClick={() => startUndo(uncheckedAsk)} disabled={!uncheckedAgreed || undoing} data-testid="ha-job-abandon-unchecked-go">{L.rollback}</Button>
          </div>
        </div>
      )}
      {RS && abandonable.length > 0 && (
        <div className="flex flex-col gap-1 text-13 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-job-abandon">
          <span className="text-amber-700 dark:text-amber-300">{L.abandonOffer}</span>
          {abandonable.map((h) => (
            <div key={h} className="flex items-center gap-3" data-testid={`ha-job-abandon-${h}`}>
              <b className="font-mono">{h}</b>
              <Button size="sm" variant="secondary" onClick={() => setAbandonAsk(h)} disabled={undoing} data-testid={`ha-job-abandon-${h}-open`}>{L.abandonButton}</Button>
            </div>
          ))}
        </div>
      )}
      {abandonAsk && (
        <AbandonNodeModal
          node={abandonAsk}
          items={job.unrestored}
          master={abandonAsk === masterHost}
          L={L}
          onCancel={() => setAbandonAsk(null)}
          onConfirm={() => { const node = abandonAsk; setAbandonAsk(null); startUndo([node]); }}
        />
      )}
      {RD && (abandonedNodes.length > 0 || abandonedItems.length > 0) && (
        <div className="flex flex-col gap-1 text-13 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-job-abandoned">
          <Typography variant="label">{L.abandonedTitle(abandonedNodes.join(', '))}</Typography>
          {abandonedItems.length > 0
            ? abandonedItems.map((a) => <span key={`${a.node}|${a.kind}|${a.path}`} className="font-mono break-all">{a.node} · {a.kind} · {a.path}</span>)
            : <span className="text-slate-500">{L.abandonedNone}</span>}
          {masterHost && abandonedNodes.includes(masterHost) && <span className="text-rose-600 dark:text-rose-300">{L.abandonMasterNote}</span>}
        </div>
      )}
      {RA && restartPending.length > 0 && (
        <div className="flex flex-col gap-1 text-13 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-job-restart-pending">
          <Typography variant="label">{L.restartPendingTitle}</Typography>
          <span className="text-amber-700 dark:text-amber-300">{L.restartPendingNote}</span>
          {restartPending.map((r) => (
            <span key={r.host} data-testid={`ha-job-restart-pending-${r.host}`}>
              <b className="font-mono">{r.host}</b>: {(Array.isArray(r.reasons) ? r.reasons : []).map((code) => L.restartReason[code] ?? code).join(', ')}
              {r.detail ? <span className="block text-slate-500 break-all">{r.detail}</span> : null}
            </span>
          ))}
        </div>
      )}
      {REPLICATION_VIEWS.has(view) && <ReplicationChecks checks={job.replication_checks} L={L} />}
      {RA && keptPaths.length > 0 && (
        <div className="flex flex-col gap-1 text-13">
          <Typography variant="label">{L.keptDbPaths}</Typography>
          {keptPaths.map((path) => <code key={path} className="font-mono">{path}</code>)}
          {recovery && job.job_status === 'success' && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={cleanupOld} disabled={Boolean(cleanup?.done) || cleanupNodes.length === 0} data-testid="ha-job-cleanup">{L.cleanup}</Button>
              {cleanup?.done && <span className="text-emerald-600">{L.cleanedUp}</span>}
              {cleanup?.error && <span className="text-rose-500">{cleanup.error}</span>}
              {cleanup?.loginFailed && sshLabels && (
                <NodeLoginFailure failure={cleanup.loginFailed} causes={causes} labels={sshLabels} title={L.loginFailedTitle} testId="ha-cleanup-login-failed" />
              )}
            </div>
          )}
        </div>
      )}

      {PL && (
        <>
          {view !== 'log' && <Typography variant="label">{L.log}</Typography>}
          <pre
            ref={logRef}
            className="font-mono text-12 bg-slate-900 text-slate-100 p-3 rounded h-80 overflow-auto whitespace-pre-wrap"
            data-testid="ha-job-log"
          >
            {job.log}
          </pre>
        </>
      )}
    </div>
  );
}
