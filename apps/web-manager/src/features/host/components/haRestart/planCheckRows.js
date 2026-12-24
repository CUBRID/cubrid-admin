import { rowsOf } from '../haPoc/haPocShared';

/**
 * The checks a restart plan made, as CMS gives them in the status: node_checks (one row per node: its login and
 * what the script found on it, code `ok` when nothing) and preflight_failures (what was tried and failed, by node
 * and path). Rows: { node, check: 'node' | 'preflight', result: 'ok' | 'fail', ... }. The rows of a node stay
 * together, the nodes in the order CMS gave them.
 */
export const checkRowsOf = (job) => {
  const nodeRows = rowsOf(job?.node_checks).filter((r) => r.node && r.code).map((r) => ({
    node: String(r.node), check: 'node', result: r.code === 'ok' ? 'ok' : 'fail', code: String(r.code), message: r.message, action: r.action,
  }));
  const preflightRows = rowsOf(job?.preflight_failures).filter((r) => r.node).map((r) => ({
    node: String(r.node), check: 'preflight', result: 'fail', reason: r.reason, path: r.path, detail: r.detail,
  }));
  const rows = [...nodeRows, ...preflightRows];
  const order = [...new Set(rows.map((r) => r.node))];
  return order.flatMap((node) => rows.filter((r) => r.node === node));
};
