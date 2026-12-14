import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import FullRestartBox from '../haPoc/FullRestartBox';
import DiffTable from '../haPoc/DiffTable';
import AutoRollbackOption from '../haPoc/AutoRollbackOption';
import StaleLocks from '../haPoc/StaleLocks';
import { warningsBesideTables } from '../haPoc/haPocShared';

const cell = 'py-1 pr-6 align-top';

/**
 * POC (HA settings apply): what ha_apply_config's plan says: the values that differ, applied by the full restart
 * (every node stops, the old master starts first), or refused; the choice between applying now (the full restart
 * agreed) and later by hand (nothing restarts, the restarts are only recorded). `later`: the user chose later.
 * The node restart (each node on its own, one at a time) is off for now: its parts are kept below in comments.
 * `agreed`: the confirmation keys given; `onAgree(key, on)`; `onChoose(later)`. `autoRollback`: the run undoes
 * what it changed on a failure or cancel (applying now only); `onAutoRollback(on)`.
 */
export default function ApplyPlanView({ plan, A, W, L, later, onChoose, agreed, onAgree, autoRollback = false, onAutoRollback }) {
  const changes = Array.isArray(plan.changes) ? plan.changes : [];
  // Node restart (off for now): const nodes = Array.isArray(plan.nodes) ? plan.nodes : [];
  // Node restart (off for now): const order = Array.isArray(plan.order) ? plan.order : [];
  const required = Array.isArray(plan.confirm_required) ? plan.confirm_required : [];
  const refused = plan.overall === 'refused';
  // Node restart (off for now): const nodeRestarts = order.some((o) => o.action === 'node_restart');
  const nothing = plan.overall === 'none';
  // Node restart (off for now): const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  const warnings = warningsBesideTables(plan);
  // "*": the file changed after cub_master started, but which key is not known (found by its time).
  const keyText = (key) => (key === '*' ? A.unknownKey : key);
  return (
    <div className="flex flex-col gap-4 text-13" data-testid="ha-apply-plan">
      {/* Node restart (off for now): what the whole apply needs.
      <span data-testid="ha-apply-overall">
        {A.overallLabel}: <b className={refused ? 'text-rose-500' : ''}>{A.overall[plan.overall] ?? plan.overall ?? '-'}</b>
      </span>
      */}
      {refused && (
        <div className="flex flex-col gap-1 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid="ha-apply-refused">
          <Typography variant="h4">{A.refusedTitle}</Typography>
          {changes.filter((c) => c.needed === 'refuse').map((c) => (
            <span key={`${c.host}|${c.file}|${c.key}`}><b className="font-mono">{c.host} · {keyText(c.key)}</b>{c.reason ? `: ${c.reason}` : ''}</span>
          ))}
          <span>{A.refusedNote}</span>
        </div>
      )}
      {nothing && <span className="text-emerald-600" data-testid="ha-apply-nothing">{A.nothingNote}</span>}

      {changes.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-apply-changes">
          <Typography variant="h4">{A.changesTitle}</Typography>
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left text-slate-500">
                {/* Node restart (off for now): A.colNeeded after A.colDetected */}
                {[A.colNode, A.colFile, A.colKey, A.colRunning, A.colFileValue, A.colDetected, A.colReason].map((h) => (
                  <th key={h} className={`${cell} font-medium`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => (
                <tr key={`${c.host}|${c.file}|${c.key}`} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-apply-change-${c.host}-${c.key}`}>
                  <td className={`${cell} font-mono`}>{c.host}</td>
                  <td className={`${cell} font-mono`}>{c.file}</td>
                  <td className={`${cell} ${c.key === '*' ? 'text-amber-700 dark:text-amber-300' : 'font-mono'}`}>{keyText(c.key)}</td>
                  <td className={`${cell} font-mono break-all`}>{c.running_value || (c.detected_by === 'start_time' ? '-' : W.notSet)}</td>
                  <td className={`${cell} font-mono break-all`}>{c.file_value || W.notSet}</td>
                  <td className={cell}>{A.detectedBy[c.detected_by] ?? c.detected_by ?? '-'}</td>
                  {/* Node restart (off for now): what this value needs.
                  <td className={`${cell} ${c.needed === 'refuse' ? 'text-rose-500' : ''}`}>{A.needed[c.needed] ?? c.needed ?? '-'}</td>
                  */}
                  <td className={`${cell} text-slate-500 break-all`}>
                    {c.key === '*' && <span className="block text-amber-700 dark:text-amber-300">{A.unknownKeyNote}</span>}
                    {c.reason || ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Node restart (off for now): what each node needs, and the order of the node restarts.
      {nodes.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-apply-nodes">
          <Typography variant="h4">{A.nodesTitle}</Typography>
          <table className="w-fit border-collapse">
            <thead>
              <tr className="text-left text-slate-500">
                {[A.colNode, A.colRole, A.colNeeded, A.colKeys].map((h) => <th key={h} className={`${cell} font-medium`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {nodes.map((n) => (
                <tr key={n.host} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-apply-node-${n.host}`}>
                  <td className={`${cell} font-mono`}>{n.host}</td>
                  <td className={cell}>{roleName[n.role] ?? n.role ?? '-'}</td>
                  <td className={cell}>{A.needed[n.needed] ?? A.overall[n.needed] ?? n.needed ?? '-'}</td>
                  <td className={`${cell} font-mono`}>{Array.isArray(n.why) && n.why.length ? n.why.map(keyText).join(', ') : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {order.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-apply-order">
          <Typography variant="h4">{A.orderTitle}</Typography>
          <ol className="flex flex-col gap-0.5 list-decimal pl-5">
            {order.map((o, i) => (
              <li key={`${o.host}|${o.action}|${i}`}>
                {o.host ? <><span className="font-mono">{o.host}</span>: </> : null}{A.action[o.action] ?? o.action}
                (CMS checks each restarted node's replication before the next one: its verify step)
                {o.action === 'node_restart' && <span className="ml-1 text-slate-500">{A.orderCheck}</span>}
              </li>
            ))}
          </ol>
          {nodeRestarts && <span className="text-slate-500" data-testid="ha-apply-one-by-one">{A.orderOneByOne}</span>}
        </div>
      )}
      */}

      {warnings.length > 0 && (
        <div className="flex flex-col gap-1 text-amber-700 dark:text-amber-300" data-testid="ha-apply-warnings">
          {warnings.map((text) => <span key={text}>{text}</span>)}
        </div>
      )}
      <DiffTable rows={plan.env_diffs} title={W.envDiffsTitle} keyLabel={W.colVariable} W={W} testId="ha-apply-env-diffs" />
      <DiffTable rows={plan.ha_param_diffs} title={W.haParamDiffsTitle} keyLabel={W.colParameter} W={W} testId="ha-apply-ha-param-diffs" />

      {/* The old group locks are taken over (or not) whether the restarts are now or later. */}
      {!refused && (
        <StaleLocks locks={plan.stale_locks} required={required} W={W} agreed={agreed} onAgree={onAgree} />
      )}
      {!refused && !nothing && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Button size="sm" variant={later ? 'secondary' : 'primary'} onClick={() => onChoose(false)} data-testid="ha-apply-now">{A.applyNow}</Button>
            <Button size="sm" variant={later ? 'primary' : 'secondary'} onClick={() => onChoose(true)} data-testid="ha-apply-later">{A.applyLater}</Button>
          </div>
          {later && <span data-testid="ha-apply-later-note">{A.applyLaterNote}</span>}
          {!later && (
            <>
              {/* Its own agreement below: every node stops. */}
              <FullRestartBox
                fullRestart={plan.full_restart ? { ...plan.full_restart, chosen: false } : plan.full_restart}
                masterHost={plan.master_host || plan.full_restart?.start_order?.[0]}
                W={W}
                L={L}
                later={false}
                chooser={false}
                note={A.fullRestartNote}
                startNote={A.fullRestartStartNote}
                agreed={agreed.includes('confirm_full_restart')}
                onAgree={(on) => onAgree('confirm_full_restart', on)}
              />
              {required.includes('confirm_full_restart') && (
                <Checkbox
                  label={A.fullRestartConfirm}
                  checked={agreed.includes('confirm_full_restart')}
                  onChange={(e) => onAgree('confirm_full_restart', e.target.checked)}
                  data-testid="ha-apply-full-restart-confirm"
                />
              )}
              {plan.full_restart?.needed && (
                <span className="text-slate-500" data-testid="ha-apply-undo-note">{A.undoNote}</span>
              )}
              {/* Node restart (off for now): what a node restart stops, and its agreement.
              {required.includes('confirm_node_restart') && (
                <span data-testid="ha-apply-node-restart-note">{A.nodeRestartNote}</span>
              )}
              {required.includes('confirm_node_restart') && (
                <Checkbox
                  label={A.nodeRestartConfirm}
                  checked={agreed.includes('confirm_node_restart')}
                  onChange={(e) => onAgree('confirm_node_restart', e.target.checked)}
                  data-testid="ha-apply-node-restart-confirm"
                />
              )}
              */}
              {onAutoRollback && (
                <AutoRollbackOption info={plan.auto_rollback} checked={autoRollback} onChange={onAutoRollback} W={W} />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
