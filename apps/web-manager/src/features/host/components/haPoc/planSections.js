import { rowsOf, warningsBesideTables } from './haPocShared';

/** The add-nodes plan's parts, one at a time in the wizard (PlanView `section`), in order. */
export const PLAN_SECTIONS = ['overview', 'names', 'hosts', 'changes', 'env', 'paths', 'restart', 'steps', 'checks', 'transfer'];

/** Existing nodes find names with the OS while the job writes cubrid_hosts.conf: they switch, and the group restarts. */
export const planSwitching = (plan) => {
  const existingHosts = new Set(rowsOf(plan?.nodes).filter((n) => !n.new).map((n) => n.host));
  return !plan?.convert && plan?.name_resolution_used === 'cubrid_hosts'
    && rowsOf(plan?.name_nodes).some((n) => existingHosts.has(n.host) && !n.use_user_hosts);
};

/** The parts with something to show for this plan. */
export const planSectionsOf = (plan) => PLAN_SECTIONS.filter((section) => {
  if (section === 'names') return planSwitching(plan);
  if (section === 'hosts') return rowsOf(plan?.hosts_table).length > 0;
  if (section === 'env') return rowsOf(plan?.env_diffs).length > 0 || rowsOf(plan?.ha_param_diffs).length > 0;
  if (section === 'paths') return rowsOf(plan?.node_paths).length > 0;
  if (section === 'restart') return Boolean(plan?.full_restart?.needed);
  if (section === 'checks') return warningsBesideTables(plan ?? {}).length > 0 || rowsOf(plan?.archive_check?.databases).length > 0;
  if (section === 'transfer') return rowsOf(plan?.databases).length > 0 || rowsOf(plan?.process_increase).length > 0;
  return true;
});
