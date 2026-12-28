import React from 'react';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { STATE_STYLE, hasUndoLeft, rollbackNotStarted } from './haPocShared';

/**
 * POC (HA node add job): this host's runs that still go on or ended with an undo still to do:
 * { record, status, job? } each (CMS's held jobs, with NCA's record of the run when there is one:
 * record.noRecord when not, so its undo cannot be asked from here; and NCA's records of the runs that ended
 * with what they changed left, said with the nodes it is left on), opened with `onOpen(item)` when
 * `canOpen(item)`. `nodesOf(record)`: the nodes named per run (the new ones for a node add, the others for
 * a settings apply). A rollback that did not start is said so. `title`, `note`, `openLabel`: for another list of
 * jobs (the recently ended ones).
 */
export default function UnfinishedJobs({
  items, onOpen, canOpen = () => true, W, L, nodesOf, error, testId = 'ha-unfinished', title = W.unfinishedTitle, note = W.unfinishedNote, openLabel = W.unfinishedOpen,
}) {
  const rows = Array.isArray(items) ? items.filter((u) => u?.record && typeof u.record.uuid === 'string' && u.record.uuid) : [];
  if (rows.length === 0) return null;
  const when = (text) => {
    const at = new Date(text);
    return Number.isNaN(at.getTime()) ? '-' : at.toLocaleString();
  };
  const stateText = (status) => {
    if (status?.job_status === 'fail' && status?.error === 'master_start_stalled') return L.stalledTitle;
    if (status?.rollback_result === 'rolled_back_with_warnings') return `${status.job_status} · ${L.rollbackWarningsTitle}`;
    return status?.job_status;
  };
  // The nodes an ended run left changed: those its undo did not put back (unrestored); with nothing undone, those
  // it changed.
  const leftOn = (status) => {
    if (!hasUndoLeft(status)) return [];
    const nodes = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => x?.node).filter(Boolean))];
    const left = nodes(status.unrestored);
    return left.length > 0 || status.undone !== 'no' ? left : nodes(status.changes);
  };
  const notStartedText = (status) => {
    const code = rollbackNotStarted(status);
    return code ? W.rollbackNotStarted(W.sshCauses?.[code]?.cause ?? code) : '';
  };
  return (
    <section className="flex flex-col gap-2 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid={testId}>
      <Typography variant="h4">{title}</Typography>
      <span className="text-amber-700 dark:text-amber-300">{note}</span>
      {rows.map((u) => (
        <div key={u.record.uuid} className="flex items-center gap-3" data-testid={`${testId}-${u.record.uuid}`}>
          <span className="font-mono">{u.record.uuid.slice(0, 8)}</span>
          <span>{when(u.record.startedAt)}</span>
          <span>{(Array.isArray(nodesOf(u.record)) ? nodesOf(u.record) : []).map((n) => n?.host).filter(Boolean).join(', ')}</span>
          {u.job && <span>{W.busyTask[u.job] ?? String(u.job)}</span>}
          <span className={STATE_STYLE[u.status?.job_status] ?? ''}>{stateText(u.status)}</span>
          {notStartedText(u.status) && <span className="text-rose-600 dark:text-rose-300" data-testid={`${testId}-${u.record.uuid}-not-started`}>{notStartedText(u.status)}</span>}
          {leftOn(u.status).length > 0 && <span className="text-rose-600 dark:text-rose-300" data-testid={`${testId}-${u.record.uuid}-left`}>{W.unfinishedLeftOn(leftOn(u.status).join(', '))}</span>}
          {u.status?.group_down === true && <span className="text-rose-600 dark:text-rose-300">{W.unfinishedGroupDown}</span>}
          {u.record.noRecord && <span className="text-slate-500">{W.unfinishedNoRecord}</span>}
          {canOpen(u) && <Button size="sm" variant="secondary" onClick={() => onOpen(u)} data-testid={`${testId}-${u.record.uuid}-open`}>{openLabel}</Button>}
        </div>
      ))}
      {error && <span className="text-rose-500">{error}</span>}
    </section>
  );
}
