import React from 'react';
import { Typography } from '../../../../components/ds/foundation/Typography';

const cell = 'py-1 pr-6 align-top';
const RESULT_STYLE = {
  ok: 'text-emerald-600 dark:text-emerald-400',
  warn: 'text-amber-700 dark:text-amber-300',
  fail: 'text-rose-600 dark:text-rose-300',
};

/**
 * The table of the checks: node, what was checked, its result (a failed one blocks the run; a warning does
 * not), and CMS's cause and what to do.
 */
export default function RestartChecks({ rows, A }) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="ha-restart-checks">
      <Typography variant="h4">{A.checksTitle}</Typography>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            {A.checkCols.map((h) => <th key={h} className={`${cell} font-medium`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            // A check may come more than once for a node (one row per file or key).
            <tr key={`${r.node}|${r.check}|${i}`} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-restart-check-${r.node}-${r.check}`}>
              <td className={`${cell} font-mono`}>{String(r.node)}</td>
              <td className={cell}>{A.checkNames[r.check] ?? String(r.check)}</td>
              <td className={`${cell} font-medium ${RESULT_STYLE[r.result] ?? ''}`}>{A.checkResults[r.result] ?? String(r.result ?? '-')}</td>
              <td className={`${cell} break-words`}>{r.cause ? String(r.cause) : ''}</td>
              <td className={`${cell} text-slate-500 break-words`}>{r.action ? String(r.action) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
