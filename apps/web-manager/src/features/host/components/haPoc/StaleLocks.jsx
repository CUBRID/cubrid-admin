import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { rowsOf } from './haPocShared';

const cell = 'py-1 pr-6 align-top';
const LOST_OWNER = 'owner_unreachable';

/**
 * POC (HA node add, HA settings apply): the HA group lock other jobs left on nodes (the plan's
 * stale_locks: node, holder_host, uuid, task, status): of ended jobs, or of a job whose host does not
 * answer (status owner_unreachable). Each kind is taken over by the run only when agreed, with the
 * confirmation the plan asks for it (`required`: clear_stale_locks, take_over_lost_owner).
 * `agreed`: the keys agreed; `onAgree(key, on)`.
 */
export default function StaleLocks({ locks, required = [], W, agreed = [], onAgree }) {
  const rows = rowsOf(locks);
  if (rows.length === 0) return null;
  const lost = rows.some((l) => l.status === LOST_OWNER);
  const ended = rows.some((l) => l.status !== LOST_OWNER);
  // The plan's confirmation keys decide the boxes; an older CMS without take_over_lost_owner has only the first.
  const asks = (key) => (Array.isArray(required) ? required : []).includes(key);
  const box = (key, label, testId) => (
    <Checkbox label={label} checked={agreed.includes(key)} onChange={(e) => onAgree(key, e.target.checked)} data-testid={testId} />
  );
  return (
    <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid="ha-plan-stale-locks">
      <Typography variant="h4">{lost && !ended ? W.lostOwnerLocksTitle : W.staleLocksTitle}</Typography>
      {ended && <span className="text-amber-700 dark:text-amber-300">{W.staleLocksNote}</span>}
      {lost && <span className="text-amber-700 dark:text-amber-300" data-testid="ha-plan-lost-owner-note">{W.lostOwnerLocksNote}</span>}
      <table className="w-fit border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            {W.staleLocksCols.map((h) => <th key={h} className={`${cell} font-medium`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={`${l.node}|${l.uuid}`} className="border-t border-amber-200 dark:border-white/10" data-testid={`ha-plan-stale-lock-${l.node}`}>
              <td className={`${cell} font-mono`}>{String(l.node ?? '-')}</td>
              <td className={`${cell} font-mono`}>{String(l.holder_host ?? '-')}</td>
              <td className={`${cell} font-mono`}>{String(l.uuid ?? '-')}</td>
              <td className={cell}>{W.busyTask[l.job] ?? String(l.job ?? l.task ?? '-')}</td>
              <td className={l.status === LOST_OWNER ? `${cell} text-rose-600 dark:text-rose-300` : cell}>{W.staleLockStatus[l.status] ?? String(l.status ?? '-')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {asks('clear_stale_locks') && box('clear_stale_locks', W.staleLocksConfirm, 'ha-plan-stale-locks-confirm')}
      {asks('take_over_lost_owner') && box('take_over_lost_owner', W.takeOverLostOwnerConfirm, 'ha-plan-lost-owner-confirm')}
    </div>
  );
}
