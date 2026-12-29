import React from 'react';
import { DataTable, Group, State } from './haParts';
import { rowsOf } from './haPocShared';

const VALUES = ['target_lsa', 'master_eof_lsa', 'copied_append_lsa', 'applied_final_lsa', 'copy_delay_pages', 'apply_delay_pages'];

/**
 * POC (HA): whether each node replicates from the master after the job (status replication_checks), a column per node
 * and database: verified or not, what the result was judged by (basis: applied_lsa, the applied position reached the
 * target; no_replication_records, nothing to apply up to it), the master's log end it was judged against
 * (target_lsa) and where the node copied and applied to (LSA "pageid|offset"), the delays in pages, and CMS's
 * message as it is.
 */
export default function ReplicationChecks({ checks, L }) {
  const rows = rowsOf(checks);
  if (rows.length === 0) return null;
  const [node, db, result, basis, ...rest] = L.replCols;
  const message = rest[VALUES.length];
  const lines = [
    [result, (c) => <State variant={c.replication_verified ? 'emerald' : 'rose'} label={L.replVerified[c.replication_verified ? 'yes' : 'no']} />],
    [basis, (c) => (c.basis ? (L.replBasis[c.basis] ?? c.basis) : '-')],
    ...VALUES.map((key, i) => [rest[i], (c) => <span className="font-mono">{c[key] === undefined || c[key] === null || c[key] === '' ? '-' : String(c[key])}</span>]),
    [message, (c) => <span className="break-words">{c.message || '-'}</span>],
  ];
  return (
    <Group title={L.replChecksTitle} data-testid="ha-job-repl-checks">
      <DataTable
        columns={[
          { header: <>{node}<span className="block">{db}</span></>, accessor: 'line', width: '210px' },
          ...rows.map((c, i) => ({
            header: <span className="font-mono" data-testid={`ha-job-repl-check-${c.node}-${c.db_name}`}>{c.node || '-'}<span className="block">{c.db_name || '-'}</span></span>,
            accessor: `check${i}`,
          })),
        ]}
        data={lines.map(([line, valueOf]) => ({ rowKey: line, line, ...Object.fromEntries(rows.map((c, i) => [`check${i}`, valueOf(c)])) }))}
      />
    </Group>
  );
}
