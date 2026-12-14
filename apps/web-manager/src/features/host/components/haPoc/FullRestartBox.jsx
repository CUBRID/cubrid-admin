import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { rowsOf } from './haPocShared';

const cell = 'py-1 pr-6 align-top';
const list = (names, none = '-') => (Array.isArray(names) && names.length ? names.join(', ') : none);

/**
 * POC (HA node add): the plan's full restart (plan.full_restart), when existing nodes take new host names
 * in a running group: why, the stop and start order, what restarts on each node, and the choice between
 * restarting now (the job does it, after the user agrees) and later by hand (restart_later; the plan is
 * asked again so its steps match). `later`: the plan was made with restart_later. `onChoose(later)`.
 * `chooser` false: the choice is made elsewhere (the HA settings apply); only what happens and the agreement.
 * `note`, `startNote(master)`: why it restarts and the start order in words, when not for new host names.
 */
export default function FullRestartBox({ fullRestart, masterHost, W, L, later, onChoose, agreed, onAgree, planning = false, chooser = true, note, startNote }) {
  if (!fullRestart?.needed) return null;
  const master = masterHost || '-';
  const nodes = rowsOf(fullRestart.nodes);
  const reasons = rowsOf(fullRestart.reasons);
  return (
    <div className="flex flex-col gap-2 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-plan-full-restart">
      <Typography variant="h4">{W.fullRestartTitle}</Typography>
      <span className="text-amber-700 dark:text-amber-300">{note ?? W.fullRestartNote}</span>
      {reasons.length > 0 && (
        <div className="flex flex-col gap-0.5" data-testid="ha-plan-full-restart-reasons">
          <span className="font-medium">{W.fullRestartReasons}</span>
          {reasons.map((r) => (
            <span key={r.host}>
              <b className="font-mono">{r.host}</b>: {(Array.isArray(r.reasons) ? r.reasons : []).map((code) => L.restartReason[code] ?? code).join(', ')}
            </span>
          ))}
        </div>
      )}
      {chooser && <div className="flex items-center gap-2">
        <Button size="sm" variant={later ? 'secondary' : 'primary'} disabled={planning} onClick={() => later && onChoose(false)} data-testid="ha-full-restart-now">
          {W.fullRestartNow}
        </Button>
        <Button size="sm" variant={later ? 'primary' : 'secondary'} disabled={planning} onClick={() => !later && onChoose(true)} data-testid="ha-full-restart-later">
          {W.fullRestartLater}
        </Button>
      </div>}
      {planning && <span className="text-slate-500" data-testid="ha-full-restart-planning">{W.fullRestartPlanning}</span>}
      {!planning && later && <span data-testid="ha-full-restart-later-note">{W.fullRestartLaterNote(master)}</span>}
      {!planning && !later && (
        <>
          <span data-testid="ha-full-restart-stop">{W.fullRestartStopOrder(list(fullRestart.stop_order))}</span>
          <span className="text-slate-500">{W.fullRestartStopEach}</span>
          <span data-testid="ha-full-restart-start">{W.fullRestartStartOrder(list(fullRestart.start_order))}</span>
          <span className="text-slate-500">{(startNote ?? W.fullRestartStartNote)(master)}</span>
          {nodes.length > 0 && (
            <table className="w-fit border-collapse" data-testid="ha-full-restart-nodes">
              <thead>
                <tr className="text-left text-slate-500">
                  <th className={`${cell} font-medium`}>{W.colNode}</th>
                  <th className={`${cell} font-medium`}>{W.colBroker}</th>
                  <th className={`${cell} font-medium`}>{W.colGateway}</th>
                  <th className={`${cell} font-medium`}>{W.colOtherDbs}</th>
                </tr>
              </thead>
              <tbody>
                {nodes.map((n) => (
                  <tr key={n.host} className="border-t border-amber-200 dark:border-white/10" data-testid={`ha-full-restart-node-${n.host}`}>
                    <td className={`${cell} font-mono`}>{n.host}</td>
                    <td className={cell}>{n.broker ? W.restarts : '-'}</td>
                    <td className={cell}>{n.gateway ? W.restarts : '-'}</td>
                    <td className={`${cell} font-mono`}>{list(n.other_databases)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <span>{W.fullRestartManager}</span>
          <span>{W.fullRestartIdle(master, fullRestart.master_active_idle_sec ?? 60)}</span>
          {fullRestart.rollback_restarts_group && <span className="text-amber-700 dark:text-amber-300">{W.fullRestartRollback}</span>}
          {fullRestart.chosen && (
            <Checkbox label={W.fullRestartConfirm} checked={agreed} onChange={(e) => onAgree(e.target.checked)} data-testid="ha-full-restart-confirm" />
          )}
        </>
      )}
    </div>
  );
}
