import React from 'react';
import { useSelector } from 'react-redux';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { useHaJobOpener } from './haJobOpener';

/**
 * POC (HA node add, HA settings apply): a start refused because another job holds the group (busy, from
 * NCA's guard or CMS's lock): which job and where, and the way to open it when it can be.
 */
export default function BusyOwner({ busy, W, openers, testId = 'ha-busy' }) {
  const opener = useHaJobOpener(openers);
  const hosts = useSelector((state) => state.host.hosts);
  if (!busy) return null;
  const owner = busy.lock_owner && typeof busy.lock_owner === 'object' ? busy.lock_owner : null;
  const host = owner && (hosts ?? []).find((h) => h.uid === owner.hostUid);
  const open = opener(owner);
  return (
    <div className="flex flex-col gap-1 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10 text-13" data-testid={testId}>
      <Typography variant="h4">{W.busyTitle}</Typography>
      {owner && (
        <span data-testid={`${testId}-owner`}>
          {W.busyTask[owner.job] ?? String(owner.job ?? owner.task ?? '-')} · <b className="font-mono">{host?.alias || host?.address || String(owner.host || owner.hostUid || '-')}</b>
          {owner.status ? ` · ${owner.status}` : ''}
        </span>
      )}
      {typeof busy.message === 'string' && busy.message && <span className="text-slate-500 break-all">{busy.message}</span>}
      {open ? (
        <div>
          <Button size="sm" variant="secondary" onClick={open} data-testid={`${testId}-open`}>{W.busyOpen}</Button>
        </div>
      ) : (
        <span>{W.busyNote}</span>
      )}
      <span className="text-slate-500">{W.busyRetry}</span>
    </div>
  );
}
