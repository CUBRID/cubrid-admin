import React from 'react';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { rowsOf } from './haPocShared';

const cell = 'py-0.5 pr-4 align-top';

/**
 * POC (HA): whether each node replicates from the master after the job (status replication_checks):
 * per node and database, verified or not, the master's log end it was judged against (target_lsa) and
 * where the node copied and applied to (LSA "pageid|offset"), the delays in pages, what the result was judged by
 * (basis: applied_lsa, the applied position reached the target; no_replication_records, nothing to apply up to
 * it), and CMS's message as it is.
 */
export default function ReplicationChecks({ checks, L }) {
  const rows = rowsOf(checks);
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-13" data-testid="ha-job-repl-checks">
      <Typography variant="label">{L.replChecksTitle}</Typography>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            {L.replCols.map((h) => <th key={h} className={`${cell} font-medium`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((c, i) => (
            <tr key={`${c.node}|${c.db_name}|${i}`} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-job-repl-check-${c.node}-${c.db_name}`}>
              <td className={`${cell} font-mono`}>{c.node || '-'}</td>
              <td className={`${cell} font-mono`}>{c.db_name || '-'}</td>
              <td className={`${cell} ${c.replication_verified ? 'text-emerald-600' : 'text-rose-500'}`}>{L.replVerified[c.replication_verified ? 'yes' : 'no']}</td>
              <td className={cell}>{c.basis ? (L.replBasis[c.basis] ?? c.basis) : '-'}</td>
              {['target_lsa', 'master_eof_lsa', 'copied_append_lsa', 'applied_final_lsa', 'copy_delay_pages', 'apply_delay_pages'].map((key) => (
                <td key={key} className={`${cell} font-mono`}>{c[key] === undefined || c[key] === null || c[key] === '' ? '-' : String(c[key])}</td>
              ))}
              <td className={`${cell} text-slate-500 break-all`}>{c.message || ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
