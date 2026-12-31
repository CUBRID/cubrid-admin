import React from 'react';
import { todoLines } from './haPocShared';

// POC (HA node add): why an ssh connection to a node failed, as CMS reports
// it (ha_check_ssh's result, or a plan's failed node check): the node, the
// cause, what to do, and CMS's own text. A code not known here shows as it
// is, with CMS's own hint if it gives one. The codes follow CMS's list.

/**
 * `node`: the node's name; `code`: CMS's code; `message`: its text; `hint`:
 * its "what to do" line if it sends one. `causes`: { code: { cause, todo } }.
 */
export default function SshProblem({ node, code, message, hint, causes, labels, testId }) {
  const known = causes[code];
  const { todo, cms } = todoLines(known, hint, labels);
  return (
    <div className="flex flex-col gap-0.5 text-13" data-testid={testId}>
      <span className="text-rose-600 dark:text-rose-300">
        {node ? <b className="font-mono">{node}</b> : null}{node ? ' · ' : ''}{labels.cause}: {known?.cause ?? code}
      </span>
      {todo && <span>{labels.todo}: {todo}</span>}
      {cms && <span className="text-slate-500 break-all" data-testid={testId ? `${testId}-cms-todo` : undefined}>{labels.detail}: {cms}</span>}
      {message && <span className="text-slate-500 break-all">{labels.detail}: {message}</span>}
    </div>
  );
}

/**
 * CMS could not log in to every node, so the request (plan, run, undo) did not start: the nodes that failed, each with its cause and what
 * to do. `failure`: { error, message, error_action, node_checks } (each node check has its own `action`).
 */
export function NodeLoginFailure({ failure, causes, labels, title, testId }) {
  const checks = Array.isArray(failure.node_checks) ? failure.node_checks : [];
  // not_started: CMS stopped before it logged in to that node, so the cause is another node's or the request's own.
  const notTried = checks.filter((c) => c.code === 'not_started').map((c) => c.node);
  const failed = checks.filter((c) => c.code && c.code !== 'ok' && c.code !== 'not_started');
  return (
    <div className="flex flex-col gap-2 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid={testId}>
      <span className="text-13 font-medium text-rose-600 dark:text-rose-300">{title}</span>
      {failed.length > 0
        ? failed.map((c) => (
          <SshProblem key={c.node} node={c.node} code={c.code} message={c.message} hint={c.action} causes={causes} labels={labels} testId={`${testId}-${c.node}`} />
        ))
        : <SshProblem code={failure.error} message={failure.message} hint={failure.error_action} causes={causes} labels={labels} />}
      {notTried.length > 0 && <span className="text-13" data-testid={`${testId}-not-tried`}>{labels.notTried(notTried.join(', '))}</span>}
    </div>
  );
}
