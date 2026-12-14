import React from 'react';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { rowsOf } from './haPocShared';

const cell = 'py-1 pr-6 align-top';

/**
 * POC (HA node add): values on the nodes that differ from this server's: [{ host, key, value, local_value }]
 * (the plan's env_diffs, ha_param_diffs and env_mismatch). `note`: what the difference means for the job.
 */
export default function DiffTable({ rows: given, title, keyLabel, note, W, testId, tone = 'amber' }) {
  const rows = rowsOf(given);
  if (rows.length === 0) return null;
  const noteStyle = tone === 'rose' ? 'text-rose-600 dark:text-rose-300' : 'text-amber-700 dark:text-amber-300';
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <Typography variant="h4">{title}</Typography>
      <span className={noteStyle}>{note ?? W.diffsNote}</span>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            <th className={`${cell} font-medium`}>{W.colNode}</th>
            <th className={`${cell} font-medium`}>{keyLabel}</th>
            <th className={`${cell} font-medium`}>{W.colThere}</th>
            <th className={`${cell} font-medium`}>{W.colHere}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={`${d.host}|${d.key}`} className="border-t border-slate-100 dark:border-white/5" data-testid={`${testId}-${d.host}`}>
              <td className={`${cell} font-mono`}>{d.host}</td>
              <td className={`${cell} font-mono`}>{d.key}</td>
              <td className={`${cell} font-mono break-all`}>{d.value || W.notSet}</td>
              <td className={`${cell} font-mono break-all`}>{d.local_value || W.notSet}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
