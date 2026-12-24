import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Typography } from '../../../../components/ds/foundation/Typography';
import StaleLocks from '../haPoc/StaleLocks';

const STOP_ROLES = ['replica', 'slave', 'master'];

/**
 * The stop and start order of the full restart and its old Master: as the plan gives them (full_restart.stop_order,
 * start_order, nodes' roles, master_host); without them, from the roles the heartbeat list gave (Replica, then
 * Slave, then Master; the Master first, the others once it is active).
 */
const orderOf = (plan, nodes) => {
  const fr = plan?.full_restart;
  const stop = Array.isArray(fr?.stop_order) ? fr.stop_order.filter((h) => typeof h === 'string' && h) : [];
  const start = Array.isArray(fr?.start_order) ? fr.start_order.filter((h) => typeof h === 'string' && h) : [];
  if (stop.length > 0 && start.length > 0) {
    const roles = new Map(nodes.map((n) => [n.name, n.role]));
    for (const n of Array.isArray(fr.nodes) ? fr.nodes : []) if (n && typeof n.host === 'string') roles.set(n.host, n.role);
    const at = (name) => ({ name, role: roles.get(name) });
    const masterName = typeof plan.master_host === 'string' && plan.master_host ? plan.master_host : start[0];
    return { stop: stop.map(at), master: at(masterName), others: start.filter((h) => h !== masterName).map(at) };
  }
  const master = nodes.find((n) => n.role === 'master');
  return { stop: STOP_ROLES.flatMap((role) => nodes.filter((n) => n.role === role)), master, others: nodes.filter((n) => n !== master) };
};

/**
 * What a checked restart asks before it runs: the HA group lock other jobs left (taken over only when agreed,
 * as the plan asks: `lockKeys`), the order of the full restart with its agreement (every node stops, then the old
 * Master starts first and the others once it is active), and the automatic start of the stopped nodes again on a
 * failure or cancel. `plan`: the restart plan (its order); `self`, `peers`: the group's nodes ({ name, role }) as
 * the heartbeat list gave them, used when the plan has no order. `agreed`: the keys agreed; `onAgree(key, on)`.
 */
export default function RestartAgreements({ plan, self, peers, staleLocks, lockKeys, A, W, agreed, onAgree, autoRollback, onAutoRollback }) {
  const nodes = [self, ...(Array.isArray(peers) ? peers : [])].filter((n) => n?.name);
  const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  const named = (n) => (n.role ? `${n.name} (${roleName[n.role] ?? n.role})` : n.name);
  const order = orderOf(plan, nodes);
  const stopOrder = order.stop.map(named).join(' → ');
  const master = order.master;
  // The old Master first; the others together once it is active (no order among them).
  const others = order.others.map(named).join(', ');
  const startOrder = master ? [named(master), others].filter(Boolean).join(' → ') : others;
  return (
    <div className="flex flex-col gap-4 text-13" data-testid="ha-restart-agreements">
      <StaleLocks locks={staleLocks} required={lockKeys} W={W} agreed={agreed} onAgree={onAgree} />
      <div className="flex flex-col gap-2 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-restart-order">
        <Typography variant="h4">{A.orderTitle}</Typography>
        <span className="text-amber-700 dark:text-amber-300">{A.orderNote}</span>
        <span data-testid="ha-restart-stop-order">{W.fullRestartStopOrder(stopOrder)}</span>
        <span className="text-slate-500">{W.fullRestartStopEach}</span>
        <span data-testid="ha-restart-start-order">{W.fullRestartStartOrder(startOrder)}</span>
        <span className="text-slate-500">{A.startNote(master?.name ?? '-')}</span>
        <Checkbox
          label={A.fullRestartConfirm}
          checked={agreed.includes('confirm_full_restart')}
          onChange={(e) => onAgree('confirm_full_restart', e.target.checked)}
          data-testid="ha-restart-full-restart-confirm"
        />
      </div>
      <Checkbox
        label={A.autoRollback}
        checked={autoRollback}
        onChange={(e) => onAutoRollback(e.target.checked)}
        data-testid="ha-restart-auto-rollback"
      />
    </div>
  );
}
