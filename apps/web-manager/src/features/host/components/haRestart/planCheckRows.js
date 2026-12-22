import { rowsOf } from '../haPoc/haPocShared';

/**
 * The check of every node a restart plan made (CMS checks: [{ node, check, result, cause, action }]), as CMS
 * gives it beside the plan; an older answer has it in the plan. The rows of a node stay together, the nodes
 * in the order CMS gave them.
 */
export const checkRowsOf = (job) => {
  const rows = rowsOf(Array.isArray(job?.checks) ? job.checks : job?.plan?.checks).filter((r) => r.node && r.check);
  const order = [...new Set(rows.map((r) => String(r.node)))];
  return order.flatMap((node) => rows.filter((r) => String(r.node) === node));
};
