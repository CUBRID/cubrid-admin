import React, { useState } from 'react';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { stepTitle, todoLines, undoneResult } from './haPocShared';
import HaSubViewTabs from './HaSubViewTabs';

// POC (HA node add, HA settings apply): where a run stopped (failed or
// cancelled), what its automatic undo did (and where an undo failed), and
// without one what it had changed by then (what the user needs to set things
// right by hand). CMS gives: failure{no, stage, step, node, command, cause,
// stderr, action}, changes[] (in the order made; kind file, folder or process;
// written only when the run stopped without an undo), remote_maybe_running[],
// undone, auto_rollback, auto_rollback_result, auto_rollback_note and
// rollback_failed_node / _command / _output.

const UNDONE_STYLE = { yes: 'text-emerald-600', no: 'text-slate-600 dark:text-slate-300', notRun: 'text-amber-700 dark:text-amber-300' };
// The automatic undo ran (whole or in part): no change list comes, and a cancel's "nothing was undone" no longer holds.
const UNDO_RAN = new Set(['yes', 'failed', 'blocked']);

const cell = 'py-0.5 pr-6 align-top';

/**
 * `job`: the run's status. `causes`/`sshLabels`: the cause and what to do by
 * CMS's code. Shown only for a run that ended without success. `part`: all of it by default; 'summary' where it
 * stopped and why (the changes only counted; the command, the detail and, when the undo is blocked with its own
 * to-do, the to-do left for the details), 'details' those and what it had changed, one node at a time.
 */
export default function FailureSummary({ job, L, causes = {}, sshLabels, part = 'all' }) {
  const steps = Array.isArray(job.steps) ? job.steps : [];
  // CMS fills failure only when the run stopped without an undo; after an automatic one it comes with no step
  // (no 0, step ''), which is taken as none.
  const f = job.failure && typeof job.failure === 'object' && (Number(job.failure.no) > 0 || job.failure.step) ? job.failure : null;
  // The step it stopped at: CMS's failure, else the failed step, else (a cancel) the one it was on.
  const stepAt = steps.find((s) => s.state === 'failed') ?? steps.find((s) => String(s.no) === String(job.step_no)) ?? null;
  const at = f
    ? { no: f.no, stage: f.stage, title: stepAt && String(stepAt.no) === String(f.no) ? stepAt.title : f.step, id: f.step, node: f.node, db: stepAt?.db }
    : stepAt;
  const cancelled = job.job_status === 'cancelled';
  const known = causes[job.error];
  // failure.cause is a code like the top-level error: its words first.
  const cause = causes[f?.cause]?.cause || known?.cause || f?.cause || job.error;
  const undone = undoneResult(job);
  const autoUndone = UNDO_RAN.has(undone);
  const { todo, cms: cmsTodo } = cancelled && autoUndone ? { todo: '', cms: '' } : todoLines(known, job.error_action || f?.action, sshLabels);
  // The detail only when it says more than the message beside the cause.
  const rawDetail = f?.stderr || job.detail || stepAt?.detail || '';
  const detail = rawDetail && rawDetail !== job.message ? rawDetail : '';
  // No list at all (a CMS that does not report it) is not "nothing changed".
  const reported = Array.isArray(job.changes);
  const changed = reported ? job.changes : [];
  const running = Array.isArray(job.remote_maybe_running) ? job.remote_maybe_running : [];
  // The changes per node, in the order they were made.
  const byNode = [];
  for (const c of changed) {
    const last = byNode.find((b) => b.node === c.node);
    if (last) last.items.push(c);
    else byNode.push({ node: c.node, items: [c] });
  }
  const [nodePicked, setNodePicked] = useState(null);
  const nodes = byNode.map((b) => b.node);
  const nodeShown = part === 'details' && nodes.length > 1 ? (nodes.includes(nodePicked) ? nodePicked : nodes[0]) : null;
  const changedList = !autoUndone && (
    <div className="flex flex-col gap-1" data-testid="ha-failure-changed">
      <span className="font-medium">{L.changedTitle}</span>
      {nodeShown && (
        <HaSubViewTabs view={nodeShown} onView={setNodePicked} views={nodes} labels={Object.fromEntries(nodes.map((n) => [n, n]))} testId="ha-failure-node" />
      )}
      {!reported ? (
        <span className="text-amber-700 dark:text-amber-300">{L.changedUnknown}</span>
      ) : byNode.length === 0 ? (
        <span className="text-slate-500">{L.changedNone}</span>
      ) : (
        <div className={part === 'details' ? 'max-h-60 overflow-auto' : ''} data-testid="ha-failure-changed-list">
        <table className="w-full border-collapse">
          <tbody>
            {byNode.filter((b) => !nodeShown || b.node === nodeShown).map((b) => b.items.map((c, i) => (
              <tr key={`${b.node}|${i}`} className={i === 0 ? 'border-t border-rose-200 dark:border-white/10' : ''} data-testid={`ha-failure-changed-${b.node}`}>
                <td className={`${cell} font-mono font-bold`}>{i === 0 ? b.node : ''}</td>
                <td className={`${cell} text-slate-500`}>{c.stage || ''}</td>
                <td className={cell}>{L.changeKind[c.kind] ?? c.kind ?? ''}{c.step ? ` · ${c.step}` : ''}</td>
                <td className={`${cell} break-all`}>
                  <span className="font-mono">{c.path || ''}</span>
                  {c.detail && <span className="block text-slate-500">{c.detail}</span>}
                </td>
              </tr>
            )))}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
  // On the summary the cause alone (the undo blocked says what to do itself); the rest on the details.
  const brief = part === 'summary';
  const todoBrief = brief && job.job_status === 'rollback_blocked';
  // The to-do on the details only when the summary leaves it out (an undo blocked); the command and the detail always.
  const todoMoved = job.job_status === 'rollback_blocked';
  const causeMore = (job.error || job.message) && (f?.command || (todoMoved && (todo || cmsTodo)) || detail) && (
    <div className="flex flex-col gap-0.5" data-testid="ha-failure-cause-details">
      {f?.command && <span className="font-mono break-all">{L.failedCommand}: {f.command}</span>}
      {todoMoved && todo && <span>{sshLabels.todo}: {todo}</span>}
      {todoMoved && cmsTodo && <span className="text-slate-500 break-all" data-testid="ha-failure-cms-todo">{sshLabels.detail}: {cmsTodo}</span>}
      {detail && <span className="font-mono text-slate-600 dark:text-slate-300 break-all">{sshLabels.detail}: {detail}</span>}
    </div>
  );
  if (part === 'details') {
    return changedList || causeMore ? (
      <div className="flex flex-col gap-3 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10 text-13" data-testid="ha-failure-details">
        {causeMore}
        {changedList}
      </div>
    ) : null;
  }
  return (
    <div className="flex flex-col gap-3 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10 text-13" data-testid="ha-failure">
      <Typography variant="h4">{cancelled ? L.stoppedTitle : L.failedTitle}</Typography>
      {undone && (
        <span className={UNDONE_STYLE[undone] ?? 'text-rose-600 dark:text-rose-300'} data-testid="ha-failure-undone" data-undone={undone}>
          {undone === 'no' ? L.notUndone : L.undone[undone]}
          {undone !== 'no' && job.auto_rollback_note ? <span className="block text-slate-500 break-words">{job.auto_rollback_note}</span> : null}
        </span>
      )}
      {job.rollback_failed_node && (
        <div className="flex flex-col gap-0.5" data-testid="ha-failure-undo-failed">
          <span>
            {L.rollbackFailedAt}: <b className="font-mono">{job.rollback_failed_node}</b>
            {job.rollback_failed_command ? <> · <code className="font-mono break-all">{job.rollback_failed_command}</code></> : null}
          </span>
          {job.rollback_failed_output && <span className="font-mono text-slate-600 dark:text-slate-300 break-all">{job.rollback_failed_output}</span>}
        </div>
      )}
      {at && (
        <span data-testid="ha-failure-step">
          {L.stoppedAt}: {L.stepOf(at.no, job.step_count || steps.length)} {at.stage ? `(${at.stage}) ` : ''}{stepTitle(at, L.stepTitles)}
          {at.node ? ` · ${at.node}` : ''}{at.db ? ` · ${at.db}` : ''}
        </span>
      )}
      {(job.error || job.message) && (
        <div className="flex flex-col gap-0.5" data-testid="ha-failure-cause">
          <span className="text-rose-600 dark:text-rose-300">
            {sshLabels.cause}: {cause}{job.message ? ` — ${job.message}` : ''}
          </span>
          {!brief && f?.command && <span className="font-mono break-all">{L.failedCommand}: {f.command}</span>}
          {!todoBrief && todo && <span>{sshLabels.todo}: {todo}</span>}
          {!todoBrief && cmsTodo && <span className="text-slate-500 break-all" data-testid="ha-failure-cms-todo">{sshLabels.detail}: {cmsTodo}</span>}
          {!brief && detail && <span className="font-mono text-slate-600 dark:text-slate-300 break-all">{sshLabels.detail}: {detail}</span>}
        </div>
      )}
      {running.length > 0 && (
        <div className="flex flex-col gap-1 p-2 rounded border-2 border-amber-500 bg-amber-100 dark:bg-amber-500/20" data-testid="ha-failure-running">
          <span className="font-bold text-amber-800 dark:text-amber-200">{L.maybeRunningTitle}</span>
          {running.map((r) => (
            <span key={`${r.node}|${r.what}`} className="font-mono">{r.node} · {r.what}{r.detail ? ` — ${r.detail}` : ''}</span>
          ))}
        </div>
      )}
      {part === 'all' && changedList}
      {part === 'summary' && !autoUndone && reported && changed.length > 0 && (
        <span data-testid="ha-failure-changed-count">{L.changedInDetails(changed.length)}</span>
      )}
      {part === 'summary' && !autoUndone && !(reported && changed.length > 0) && changedList}
    </div>
  );
}
