import React from 'react';
import { Typography } from '../../../../components/ds/foundation/Typography';

const cell = 'py-1 pr-6 align-top';
const RESULT_STYLE = {
  ok: 'text-emerald-600 dark:text-emerald-400',
  fail: 'text-rose-600 dark:text-rose-300',
};

// A node row: CMS's code (its known cause when this screen has one) and message, and CMS's action. A path that was
// tried: the path, why it failed and CMS's detail (blocked ports one per line).
const causeOf = (r, W) => {
  if (r.check === 'preflight') {
    const reason = W.preflightReason[r.reason] ?? String(r.reason ?? '');
    return [r.path ? `${r.path}: ${reason}` : reason, r.detail ? String(r.detail) : ''].filter(Boolean);
  }
  if (r.result === 'ok') return [];
  return [W.sshCauses[r.code]?.cause ?? r.code, r.message ? String(r.message) : ''].filter(Boolean);
};

/**
 * The table of the checks CMS made (checkRowsOf): node, what was checked, its result (a failed one blocks the run),
 * the cause and what to do.
 */
export default function RestartChecks({ rows, A, W }) {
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
            // A node may have more than one path that failed.
            <tr key={`${r.node}|${r.check}|${i}`} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-restart-check-${r.node}-${r.check}`}>
              <td className={`${cell} font-mono`}>{r.node}</td>
              <td className={cell}>{A.checkNames[r.check]}</td>
              <td className={`${cell} font-medium ${RESULT_STYLE[r.result]}`}>{A.checkResults[r.result]}</td>
              <td className={`${cell} break-words`}>
                {causeOf(r, W).flatMap((x) => (r.reason === 'port_blocked' ? x.split(';') : [x])).map((x) => x.trim()).filter(Boolean)
                  .map((x, j) => <span key={j} className="block">{x}</span>)}
              </td>
              <td className={`${cell} text-slate-500 break-words`}>{r.action ? String(r.action) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
