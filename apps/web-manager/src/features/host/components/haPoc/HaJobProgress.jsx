import React, { useEffect, useRef, useState } from 'react';
import { hostApi } from '../../hostApi';
import { useCM } from '../../../../constants/useCM';
import { Button } from '../../../../components/ds/foundation/Button';
import { ENDED_UNWELL, LATE_LOOKUP_MS, LATE_LOOKUP_STEP_MS, NOT_WATCHED, isAnswerLate, isJobGone, POLL_FAILURE_NOTICE, NO_LEFTOVERS, hasUndoLeft, endLeftovers, errorText, jobNotes, nodeFindings, fullRestartPhases, spaceItems, isJobLive, isPromoteStep, notStartedMessage, refusalText, rollbackNotStarted, rollbackWarnings, rollbackCancelInfo, undoneResult, jobRunNotes, stepTitle, stepTotal, stoppedStep, takeCmsAnswer, jobViewFills } from './haPocShared';
import { DataTable, Group, KV, Notice, Pick } from './haParts';
import FailureSummary, { UndoneNote } from './FailureSummary';
import { JobBand, PhaseLine } from './JobBand';
import { useHaJobPolling } from './useHaJobPolling';
import StageSteps from './StageSteps';
import SshProblem, { NodeLoginFailure } from './SshProblem';
import RelogModal from './RelogModal';
import AbandonNodeModal from './AbandonNodeModal';
import OldRecords, { OldRecordsRemoved } from './OldRecords';
import BusyOwner from './BusyOwner';
import ReplicationChecks from './ReplicationChecks';

// The job stopped over what an earlier node of the same name left (its list is shown with the failure).
const OLD_RECORD_ERRORS = new Set(['confirm_old_records_removal', 'dba_password_needed', 'dba_login_failed', 'old_records_in_use', 'old_records_failed', 'no_pty_tool']);

// The automatic undo's results that ran it (ha_task.sh auto_rollback_result; not_run: it did not).
const AUTO_UNDO_RAN = new Set(['rolled_back', 'rollback_failed', 'rollback_cancelled', 'rollback_blocked']);
// A box that takes the height left in the window (some of it always), its content scrolling inside.
const FILL = 'min-h-20 max-h-[60vh] flex-1 overflow-auto';
const PROGRESS_VIEWS = new Set(['all', 'progress', 'steps', 'log']);
const REPLICATION_VIEWS = new Set(['all', 'progress', 'result', 'replication']);
const RESULT_VIEWS = new Set(['all', 'result', 'summary', 'details', 'after']);

/** What an undo left on the nodes: the node, what kind of thing it is and where. */
function LeftItems({ items, L }) {
  const W = useCM().haAddSlave;
  return (
    <DataTable
      columns={[
        { header: W.colNode, accessor: 'node', width: '160px', cellClassName: 'font-mono' },
        { header: W.colItem, accessor: 'kind', width: '140px', render: (kind) => L.changeKind[kind] ?? kind },
        { header: W.planTabs.paths, accessor: 'path', cellClassName: 'font-mono break-all' },
      ]}
      data={items.map((x) => ({ ...x, rowKey: `${x.node}|${x.kind}|${x.path}` }))}
    />
  );
}

/** The nodes that still run on settings from before the job, and why. */
function RestartRows({ rows, L }) {
  const W = useCM().haAddSlave;
  return (
    <DataTable
      columns={[
        { header: W.colNode, accessor: 'host', width: '160px', cellClassName: 'font-mono', render: (host) => <span data-testid={`ha-job-restart-pending-${host}`}>{host}</span> },
        {
          header: W.fullRestartReasons,
          accessor: 'reasons',
          render: (codes, x) => (
            <>
              {(Array.isArray(codes) ? codes : []).map((code) => L.restartReason[code] ?? code).join(', ')}
              {x.detail ? <span className="block text-13 break-all">{x.detail}</span> : null}
            </>
          ),
        },
      ]}
      data={rows.map((x) => ({ ...x, rowKey: x.host }))}
    />
  );
}

/**
 * A run's state, its steps under their stage groups, the log and cancel.
 * `promoting`: a single server's promotion is part of the run.
 * `view`: what is shown of the job, all of it by default. A wizard shows its
 * progress ('progress': steps, log, cancel) and its result ('result': failure,
 * undo, what is left) as two steps, with this one component (and its state)
 * kept for both. Each of the two can be split in more: the progress into
 * 'steps' (where the job is, its steps) and 'log'; the result into 'summary'
 * (its state, why it failed, the undo with what it needs agreed), 'details'
 * (the lists of what it found and changed) and 'after' (the restarts still
 * needed, what the end left, the old databases kept); both into 'replication'
 * (its replication checks; see jobAfterParts). `lead`: put above it all
 * (the wizard's tabs for those parts); `placeButtons`: puts the undo button (none: false) in the
 * window's button row, given it; without it the button is at the end here.
 */
export default function HaJobProgress({
  hostUid, job, setJob, L, W, rollbackNodes = null, passwordsKnown = true, promoting = false, causes = {}, sshLabels,
  view = 'all', lead: leadNode = null, placeButtons = null,
}) {
  const [relogOpen, setRelogOpen] = useState(false);
  // CMS could not log in to every node for the undo: shown per node, and the passwords asked again.
  const [undoLoginFailure, setUndoLoginFailure] = useState(null);
  // The nodes CMS could not log in to on the last undo: their passwords are asked (again) too.
  const [retryHosts, setRetryHosts] = useState([]);
  // The old master did not become active in the full restart: the undo restarts the group once more, agreed first.
  const [stallUndoAgreed, setStallUndoAgreed] = useState(false);
  // An undo request on its way: its buttons are off until it is answered.
  const [undoing, setUndoing] = useState(false);
  // Stop watching asked once: confirmed before the run is let go (it stays kept, see useHaRunHint).
  const [stopAsked, setStopAsked] = useState(false);
  // A node gone for good the user is asked about leaving out of the undo, and the nodes the next undo leaves out.
  const [abandonAsk, setAbandonAsk] = useState(null);
  const [abandoning, setAbandoning] = useState([]);
  // An undo CMS refused at once because another job runs on the host (busy): that job, and the undo offered again.
  const [undoBusy, setUndoBusy] = useState(null);
  // Undo over the files changed again after the job (CMS changed_after_job), agreed for this undo.
  const [overwriteAgreed, setOverwriteAgreed] = useState(false);
  // The nodes the last undo asked for left out. When it did not start since their names do not resolve on the CMS host
  // (abandon_node_unchecked), they are left out only once the user agrees they checked elsewhere that the nodes are
  // gone, for that undo only.
  const [abandonSent, setAbandonSent] = useState([]);
  const [uncheckedAgreed, setUncheckedAgreed] = useState(false);
  // An undo whose answer came late: the job's state before it, looked at again until the undo shows.
  const [undoLate, setUndoLate] = useState(null);
  const logRef = useRef(null);
  const stepsRef = useRef(null);
  useHaJobPolling(hostUid, job, setJob);

  // Keeps the step the job is on in view (the steps in a box of their own).
  useEffect(() => {
    const box = stepsRef.current;
    const at = box?.querySelector('li[data-state="running"], li[data-state="failed"]');
    // Not under the group's name, which stays at the top.
    if (box && at) box.scrollTop = Math.max(0, at.offsetTop - Math.max(40, (box.clientHeight - at.offsetHeight) / 2));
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
  // A cancel request on its way: its button is off until it is answered.
  const [cancelling, setCancelling] = useState(false);
  // The cancel of an undo asked about, and the stop of watching asked about, go with what they were asked on: an undo
  // that ended, polls that came through again.
  if (cancelUndoAsk && !(live && job.phase === 'rollback')) setCancelUndoAsk(false);
  if (stopAsked && !(live && (job.pollFailures || 0) >= POLL_FAILURE_NOTICE)) setStopAsked(false);
  const cancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    setCancelUndoAsk(false);
    try {
      const res = await hostApi.haAddNodesCancel(hostUid, job.uuid);
      if (tookAnswer(res)) return;
      setJob((prev) => ({ ...prev, phase: res?.phase ?? prev.phase }));
    } catch (err) {
      setJob((prev) => ({ ...prev, requestError: errorText(err) }));
    } finally {
      setCancelling(false);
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
  const interrupted = job?.job_status === 'interrupted';
  // A rollback that did not start: CMS left the job as it was (its state and buttons) and says why.
  const notStarted = live ? '' : rollbackNotStarted(job);
  const uncheckedAsk = notStarted === 'abandon_node_unchecked' && abandonSent.length > 0;
  const refusedUndo = (code) => !live && (notStarted === code || (job?.action === 'rollback' && job?.error === code));
  // An undo refused because another job runs on the host (busy): offered again for a moment later.
  const busyUndo = refusedUndo('busy');
  // Files the job changed that were changed again after it: the undo refused them (or the automatic undo did not
  // run); undone over them only when agreed. Once undone over them, the copies kept of them.
  const changedKept = live ? [] : spaceItems(job?.changed_kept);
  const changedFiles = live || changedKept.length > 0 ? [] : spaceItems(job?.changed_files);
  const changedUndo = refusedUndo('changed_after_job');
  // The undo is offered on a job that ended with what it changed left (undone from its record on request, then polled
  // again), and on one whose undo CMS refused for a reason that can be dealt with here.
  const canUndo = Boolean(rollbackNodes) && (hasUndoLeft(job) || busyUndo || changedUndo);
  const stalled = job?.job_status === 'fail' && job?.error === 'master_start_stalled';
  // An undo stopped on a command that may still run on a node (rollback_blocked): which node and command, and
  // the undo again once it has ended.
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
      // Over the files changed after the job only when agreed here, for this undo only.
      const opts = {
        ...(changedFiles.length > 0 && overwriteAgreed ? { overwriteChanged: true } : {}),
        ...(abandon.length > 0 && uncheckedAgreed ? { confirmAbandonUnchecked: true } : {}),
      };
      setOverwriteAgreed(false);
      setUncheckedAgreed(false);
      setAbandonSent(abandon);
      const extra = Object.keys(opts).length > 0 ? [opts] : [];
      const res = await hostApi.haAddNodesRollback(hostUid, job.uuid, { newNodes: kept(nodes?.newNodes), existingNodes: kept(nodes?.existingNodes) }, abandon, ...extra);
      if (res?.login_failed) {
        setUndoLoginFailure(res);
        // The refused nodes' passwords are asked again. A node not logged in to (not_started) was not refused: only one
        // refused before stays asked, as the password entered for it since is not kept.
        const failed = (Array.isArray(res.node_checks) ? res.node_checks : [])
          .filter((c) => c.code && c.code !== 'ok' && (c.code !== 'not_started' || retryHosts.includes(c.node)))
          .map((c) => c.node);
        setRetryHosts(failed);
        if (askHosts.some((h) => !abandon.includes(h)) || failed.length > 0) setRelogOpen(true);
        return;
      }
      setUndoLoginFailure(null);
      setRetryHosts([]);
      // Another job runs on the host: the job's state stays as it was, the undo is offered again.
      if (res?.busy) {
        setUndoBusy(res);
        return;
      }
      setUndoBusy(null);
      // Refused or the job gone: the job's state stays as it was.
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
  const mono = 'block font-mono break-all';
  // How long the job has waited, by CMS's own clock (now, waiting_since: epoch seconds).
  const waitedMin = job?.waiting_since ? Math.floor(Math.max(0, Number(job.now) - Number(job.waiting_since)) / 60) || 0 : 0;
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
  // A running job's steps or the log take the height that is left and scroll inside; the window does not.
  const fills = jobViewFills(view, job);
  const given = (v) => v !== undefined && v !== null && v !== '';
  const undoBusyText = undoBusy ?? (notStarted === 'busy' ? { message: notStartedMessage(job) } : null);
  const undoButton = RS && canUndo && !blocked && !stalled && (
    <Button variant="secondary" onClick={() => startUndo()} disabled={undoing || Boolean(undoLate) || (changedFiles.length > 0 && !overwriteAgreed)} data-testid="ha-job-undo">
      {busyUndo || undoBusy ? L.undoAgainLater : L.rollback}
    </Button>
  );
  // Where it is while it runs, or stopped at when it ended without success: in its band.
  const ended = !live && ENDED_UNWELL.has(job.job_status);
  const stop = ended ? stoppedStep(job) : null;
  const count = stepTotal(job);
  const atNo = stop ? stop.no : live ? job.step_no : job.job_status === 'success' ? count : null;
  // What is said of the job in one line each, with its state.
  const lines = [
    // What a running job waits for, with no time limit (CMS waiting_for, waiting_node): its way out is Cancel.
    PW && live && L.waitingFor[job.waiting_for] && (
      <span key="waiting" data-testid="ha-job-waiting">{L.waitingFor[job.waiting_for](waitedMin, job.waiting_node || '-')}</span>
    ),
    PS && runNotes.boot && (
      <span key="boot" data-testid="ha-job-boot">{L.bootLine(L.bootState[runNotes.boot.state] ?? runNotes.boot.state, runNotes.boot.percent, runNotes.boot.phase)}</span>
    ),
    RS && given(job.downtime_sec) && <span key="down">{L.downtime(job.downtime_sec)}</span>,
    RS && given(job.full_restart_downtime_sec) && <span key="fullDown" data-testid="ha-job-full-downtime">{L.fullDowntime(job.full_restart_downtime_sec)}</span>,
    RS && interrupted && rollbackNodes && <span key="interrupted" data-testid="ha-job-interrupted">{L.interruptedNote}</span>,
    notes.cancelIgnored && <span key="cancelIgnored" data-testid="ha-job-cancel-ignored">{L.cancelIgnored}</span>,
    info && notes.frChanged.length > 0 && <span key="frChanged" data-testid="ha-job-fr-changed">{L.frChanged(notes.frChanged.join(', '))}</span>,
    lead && notes.stalledTakeover && (
      <span key="takeover" data-testid="ha-job-stalled-takeover">{L.stalledTakeover(notes.stalledTakeover.host, notes.stalledTakeover.state, notes.stalledTakeover.at)}</span>
    ),
    inDetails && (inDetails.unrestored + inDetails.left + inDetails.warnings) > 0 && (
      <span key="inDetails" data-testid="ha-job-in-details" data-unrestored={inDetails.unrestored} data-left={inDetails.left} data-warnings={inDetails.warnings}>{L.moreInDetails(inDetails)}</span>
    ),
    RS && undoLate && <span key="undoLate" data-testid="ha-job-undo-late">{L.undoLate}</span>,
    job.requestError && <span key="requestError" className="font-semibold text-rose-700 dark:text-rose-300">{job.requestError}</span>,
    job.registryError && <span key="registryError" data-testid="ha-job-registry-error">{L.registryError(job.registryError)}</span>,
    job.job_status === NOT_WATCHED && <span key="notWatched" data-testid="ha-job-not-watched">{L.notWatchedNote}</span>,
    RS && isJobGone(job) && <span key="gone" data-testid="ha-job-gone">{L.goneNote}</span>,
  ].filter(Boolean);
  return (
    <div className={`flex flex-col gap-4 ${fills ? 'min-h-0 flex-1' : ''}`}>
      {leadNode}
      <JobBand
        job={job}
        live={live}
        L={L}
        W={W}
        covers={covers}
        at={given(atNo) && count ? { no: atNo, count } : null}
        says={live ? (currentTitle && (
          <>
            {promoting && isPromoteStep(current) ? `${L.promoteGroup}: ` : ''}{currentTitle}
            {[job.step_node, job.step_db].filter(Boolean).map((x) => (
              <span key={x} className="ml-2 inline-block rounded border border-amber-200 dark:border-amber-500/30 bg-white dark:bg-bk-card px-1.5 font-mono text-13">{x}</span>
            ))}
          </>
        )) : ended && undoneResult(job) && <UndoneNote job={job} L={L} />}
        action={PW && (
          <Button size="sm" variant="secondary" onClick={() => (job.phase === 'rollback' ? setCancelUndoAsk(true) : cancel())} disabled={!live || cancelUndoAsk || cancelling} data-testid="ha-job-cancel">{L.cancel}</Button>
        )}
        rows={stop ? [
          [L.stoppedAt, <span data-testid="ha-failure-step">{stepTitle(stop, L.stepTitles)}{stop.stage ? ` (${stop.stage})` : ''}</span>],
          stop.node && [W?.colNode ?? L.nodes, <span className="font-mono">{stop.node}</span>],
          stop.db && [W?.colDatabase ?? L.databases, <span className="font-mono">{stop.db}</span>],
        ] : []}
      >
        {lines.length > 0 && <div className="flex flex-col gap-1 text-14 text-slate-800 dark:text-slate-200">{lines}</div>}
      </JobBand>
      {PS && phases.length > 0 && <Group title={L.fullPhaseTitle}><PhaseLine phases={phases} names={L.fullPhases} /></Group>}
      {PW && cancelUndoAsk && live && job.phase === 'rollback' && (
        <Notice title={L.cancelUndoGo} data-testid="ha-job-cancel-undo-ask">
          <span>{L.cancelUndoAsk}</span>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setCancelUndoAsk(false)} data-testid="ha-job-cancel-undo-keep">{L.cancelUndoKeep}</Button>
            <Button size="sm" variant="danger" onClick={cancel} data-testid="ha-job-cancel-undo-go">{L.cancelUndoGo}</Button>
          </div>
        </Notice>
      )}
      {/* Its state cannot be read (host disconnected, CMS restarted, the job gone): what failed, and the ways out. */}
      {PW && live && (job.pollFailures || 0) >= POLL_FAILURE_NOTICE && (
        <Notice variant="danger" title={L.pollFailing(job.pollFailures)} data-testid="ha-job-poll-failing">
          {/* Under the title, which the banner would capitalize. */}
          {job.pollError && <span className="break-words">{job.pollError}</span>}
          <span>{L.pollFailingHint}</span>
          {stopAsked ? (
            <div className="flex flex-col gap-2" data-testid="ha-job-stop-confirm">
              <span>{L.stopWatchingConfirm}</span>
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
        </Notice>
      )}
      {/* An undo that did not start: why, what to do and CMS's words for it (those of another job running, busy: below). */}
      {RS && notStarted && (
        <Notice variant="danger" title={L.rollbackNotStarted(causes[notStarted]?.cause)} data-testid="ha-job-rollback-not-started">
          {!causes[notStarted]?.cause && <b className="font-mono">{notStarted}</b>}
          {causes[notStarted]?.todo && <span>{causes[notStarted].todo}</span>}
          {notStarted !== 'busy' && notStartedMessage(job) && <span className="text-13 break-words">{notStartedMessage(job)}</span>}
        </Notice>
      )}
      {RS && uncheckedAsk && (
        <Group title={L.agreeTitle} data-testid="ha-job-abandon-unchecked">
          <Pick label={L.abandonUncheckedConfirm(abandonSent.join(', '))} checked={uncheckedAgreed} onChange={(e) => setUncheckedAgreed(e.target.checked)} data-testid="ha-job-abandon-unchecked-confirm" />
          <div>
            <Button size="sm" variant="secondary" onClick={() => startUndo(abandonSent)} disabled={!uncheckedAgreed || undoing} data-testid="ha-job-abandon-unchecked-go">{L.rollback}</Button>
          </div>
        </Group>
      )}
      {RS && W && !live && job.error === 'busy' && !undoBusyText && <BusyOwner busy={job} W={W} testId="ha-job-busy" />}
      {RS && undoBusyText && (W ? <BusyOwner busy={undoBusyText} W={W} testId={undoBusy ? 'ha-job-undo-busy' : 'ha-job-busy'} /> : undoBusy && (
        <span className="text-14 break-all" data-testid="ha-job-undo-busy">{undoBusy.message}</span>
      ))}
      {RS && undoLoginFailure && sshLabels && (
        <NodeLoginFailure failure={undoLoginFailure} causes={causes} labels={sshLabels} title={L.loginFailedTitle} testId="ha-undo-login-failed" />
      )}
      {RS && changedFiles.length > 0 && (
        <Notice title={L.changedFilesTitle} data-testid="ha-job-changed-files">
          {changedFiles.map((f) => <span key={f} className={mono}>{f}</span>)}
        </Notice>
      )}
      {RS && changedFiles.length > 0 && canUndo && (
        <Group title={L.agreeTitle}>
          <Pick label={L.overwriteChangedConfirm} checked={overwriteAgreed} onChange={(e) => setOverwriteAgreed(e.target.checked)} data-testid="ha-job-overwrite-changed-confirm" />
        </Group>
      )}
      {RS && blocked && (
        <Notice title={blockedWhy?.title ?? (notYetUndone ? L.notYetUndoneTitle : L.blockedTitle)} data-testid="ha-job-blocked">
          {(job.blocked_node || job.blocked_command) && (
            <div data-testid="ha-job-blocked-where">
              <KV
                labelWidth="110px"
                rows={[
                  [W?.colNode ?? L.nodes, <span className="font-mono">{job.blocked_node || '-'}</span>],
                  job.blocked_command && [L.failedCommand, <code className="font-mono break-all">{job.blocked_command}</code>],
                ]}
              />
            </div>
          )}
          <span data-testid="ha-job-blocked-todo">{blockedWhy?.todo ?? (notYetUndone ? L.notYetUndoneTodo : L.blockedTodo)}</span>
          {rollbackNodes && (
            <div>
              <Button size="sm" variant="secondary" onClick={() => startUndo()} disabled={live || undoing} data-testid="ha-job-blocked-undo">{notYetUndone ? L.rollback : L.blockedRetry}</Button>
            </div>
          )}
        </Notice>
      )}
      {RS && stalled && (
        <Notice variant="danger" title={L.stalledTitle} data-testid="ha-job-stalled">
          <span>{L.stalledNote}</span>
        </Notice>
      )}
      {RS && stalled && rollbackNodes && (
        <Group title={L.agreeTitle}>
          <Pick label={L.stalledConfirm} checked={stallUndoAgreed} onChange={(e) => setStallUndoAgreed(e.target.checked)} data-testid="ha-job-stalled-confirm" />
          <div>
            <Button size="sm" variant="secondary" onClick={() => startUndo()} disabled={!stallUndoAgreed || undoing} data-testid="ha-job-stalled-undo">{L.stalledUndo}</Button>
          </div>
        </Group>
      )}
      {RS && undoCancelled && (
        <Notice title={L.undoCancelledTitle} data-testid="ha-job-undo-cancelled">
          {(undoCancelled.step || undoCancelled.node) && (
            <span data-testid="ha-job-undo-cancelled-at">{L.undoCancelledAt(undoCancelled.step && undoCancelled.node ? `${undoCancelled.step} (${undoCancelled.node})` : undoCancelled.step || undoCancelled.node)}</span>
          )}
          {undoCancelled.remaining.length > 0 && (
            <div data-testid="ha-job-undo-cancelled-remaining">
              <span className="font-semibold">{L.undoCancelledRemaining}</span>
              {undoCancelled.remaining.map((x) => <span key={x} className={mono}>{x}</span>)}
            </div>
          )}
          {undoCancelled.leftStarting.length > 0 && (
            <div data-testid="ha-job-undo-cancelled-starting">
              <span className="font-semibold">{L.undoCancelledStarting}</span>
              {undoCancelled.leftStarting.map((x) => <span key={x} className={mono}>{x}</span>)}
            </div>
          )}
        </Notice>
      )}
      {/* A known cause (or CMS's own action line): the node, the cause and what to do; otherwise CMS's text. */}
      {/* (The top-level `action` is plan/run; what to do is `error_action`.) */}
      {!RS ? null : ENDED_UNWELL.has(job.job_status) && sshLabels ? (
        <FailureSummary job={job} L={L} causes={causes} sshLabels={sshLabels} part={view === 'summary' ? 'summary' : 'all'} />
      ) : job.error && sshLabels && (causes[job.error] || job.error_action) ? (
        <SshProblem node={job.step_node} code={job.error} message={job.message} hint={job.error_action} causes={causes} labels={sshLabels} testId="ha-job-problem" />
      ) : (job.error || job.message) && (
        <span className="text-14 text-rose-700 dark:text-rose-300">{[job.error, job.message].filter(Boolean).join(': ')}</span>
      )}
      {/* What an earlier node of the same name left: listed when the job stopped over it; what the run removed, and
          after an undo that it was not put back. */}
      {RS && OLD_RECORD_ERRORS.has(job.error) && <OldRecords rows={job.old_records} L={L} testId="ha-job-old-records" />}
      {RS && abandonable.length > 0 && (
        <Notice title={L.abandonButton} data-testid="ha-job-abandon">
          <span>{L.abandonOffer}</span>
          {abandonable.map((h) => (
            <div key={h} className="flex items-center gap-3" data-testid={`ha-job-abandon-${h}`}>
              <b className="font-mono">{h}</b>
              <Button size="sm" variant="secondary" onClick={() => setAbandonAsk(h)} disabled={undoing} data-testid={`ha-job-abandon-${h}-open`}>{L.abandonButton}</Button>
            </div>
          ))}
        </Notice>
      )}
      {view === 'details' && ENDED_UNWELL.has(job.job_status) && sshLabels && (
        <FailureSummary job={job} L={L} causes={causes} sshLabels={sshLabels} part="details" />
      )}
      {RD && Array.isArray(job.unrestored) && job.unrestored.length > 0 && (
        <Notice variant="danger" title={L.unrestored} data-testid="ha-job-unrestored">
          <LeftItems items={job.unrestored} L={L} />
        </Notice>
      )}
      {RD && (abandonedNodes.length > 0 || abandonedItems.length > 0) && (
        <Notice title={L.abandonedTitle(abandonedNodes.join(', '))} data-testid="ha-job-abandoned">
          {abandonedItems.length > 0
            ? <LeftItems items={abandonedItems} L={L} />
            : <span>{L.abandonedNone}</span>}
          {masterHost && abandonedNodes.includes(masterHost) && <span className="font-semibold">{L.abandonMasterNote}</span>}
        </Notice>
      )}
      {RD && warnings.length > 0 && (
        <Notice title={L.rollbackWarningsTitle} data-testid="ha-job-rollback-warnings">
          {warnings.map((w) => <span key={w} className="break-words">{w}</span>)}
        </Notice>
      )}
      {info && runNotes.runWarnings.length > 0 && (
        <Notice title={L.runWarningsTitle} data-testid="ha-job-run-warnings">
          {runNotes.runWarnings.map((w) => <span key={w} className="break-words">{w}</span>)}
        </Notice>
      )}
      {/* A cancelled start's processes (those a cancelled undo lists are shown with it there). */}
      {RD && leftStarting.length > 0 && (
        <Notice title={L.leftStartingTitle} data-testid="ha-job-left-starting">
          <span>{undoneSince ? L.leftStartingAfterUndo : L.leftStartingNote}</span>
          {leftStarting.map((x) => (
            <span key={`${x.host}|${x.program}|${x.pid}|${x.db}`} className={mono}>
              {x.unknown ? L.leftStartingUnknown(x.host) : `${x.host}: ${[x.program, x.pid, x.db].filter(Boolean).join(' ')}`}
            </span>
          ))}
        </Notice>
      )}
      {[['ha-job-changed-kept', L.changedKeptTitle, changedKept], ['ha-job-file-errors', L.jobFilesUnread, notes.fileErrors],
        ['ha-job-stalled-unstopped', L.stalledUnstopped, notes.stalledUnstopped], ['ha-job-stalled-stopped', L.stalledStopped, notes.stalledStopped],
        ['ha-job-sa-utilities', L.saUtilitiesTitle, notes.saUtilities],
        ['ha-job-nodes-not-seen', L.nodesNotSeenTitle, findings.notSeen, true], ['ha-job-port-blocked', L.portBlockedTitle, findings.blocked, true],
        ['ha-job-self-started', L.selfStartedTitle, findings.selfStarted, true]]
        // What the run finds on the nodes as it goes on is on its progress too.
        .filter(([, , items, asItGoes]) => (RD || (asItGoes && PS)) && items.length > 0)
        .map(([testId, title, items]) => (
          <Notice key={testId} title={title} data-testid={testId}>
            {items.map((x) => <span key={x} className={mono}>{x}</span>)}
          </Notice>
        ))}
      {RD && <OldRecordsRemoved job={job} L={L} testId="ha-job-old-records-removed" />}
      {RA && (leftovers.backups.length > 0 || leftovers.listeners.length > 0) && (
        <Notice title={L.endLeftTitle} data-testid="ha-job-end-left">
          {leftovers.backups.length > 0 && (
            <span data-testid="ha-job-backup-left">
              {L.backupLeft}:
              {leftovers.backups.map((b) => <span key={b} className={mono}>{b}</span>)}
            </span>
          )}
          {leftovers.listeners.length > 0 && (
            <span data-testid="ha-job-listener-left">
              {L.listenerLeft}:
              {leftovers.listeners.map((x) => <span key={x} className={mono}>{x}</span>)}
            </span>
          )}
        </Notice>
      )}
      {RA && restartPending.length > 0 && (
        <Notice title={L.restartPendingTitle} data-testid="ha-job-restart-pending">
          <span>{L.restartPendingNote}</span>
          <RestartRows rows={restartPending} L={L} />
        </Notice>
      )}
      {RA && keptPaths.length > 0 && (
        <Group title={L.keptDbPaths}>
          {keptPaths.map((path) => <code key={path} className={mono}>{path}</code>)}
        </Group>
      )}
      {REPLICATION_VIEWS.has(view) && <ReplicationChecks checks={job.replication_checks} L={L} />}

      {PS && (
        <div ref={stepsRef} className={`relative rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-bk-card ${fills ? FILL : 'overflow-clip'}`}>
          <StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={promoting} states={L.stepState} testId="ha-job-steps" />
        </div>
      )}
      {PL && (
        <pre
          ref={logRef}
          className={`font-mono text-12 bg-slate-900 text-slate-100 p-3 rounded-xl whitespace-pre-wrap ${fills ? FILL : 'h-60 overflow-auto'}`}
          data-testid="ha-job-log"
        >
          {job.log}
        </pre>
      )}

      {placeButtons ? placeButtons(undoButton) : undoButton && <div className="flex justify-end">{undoButton}</div>}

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
    </div>
  );
}
