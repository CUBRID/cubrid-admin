import React from 'react';
import { DataTable, Group } from './haParts';
import { rowsOf } from './haPocShared';

const mono = 'font-mono break-all';

/**
 * POC (HA node add): values on the nodes that differ from this server's: [{ host, key, value, local_value }]
 * (the plan's env_diffs, ha_param_diffs and env_mismatch). `note`: what the difference means for the job.
 */
export default function DiffTable({ rows: given, title, keyLabel, note, W, testId }) {
  const rows = rowsOf(given);
  if (rows.length === 0) return null;
  return (
    <Group title={title} data-testid={testId}>
      <span>{note ?? W.diffsNote}</span>
      <DataTable
        columns={[
          { header: W.colNode, accessor: 'host', cellClassName: 'font-mono', render: (host) => <span data-testid={`${testId}-${host}`}>{host}</span> },
          { header: keyLabel, accessor: 'key', cellClassName: 'font-mono' },
          { header: W.colThere, accessor: 'value', cellClassName: mono, render: (v) => v || W.notSet },
          { header: W.colHere, accessor: 'local_value', cellClassName: mono, render: (v) => v || W.notSet },
        ]}
        data={rows.map((d) => ({ ...d, rowKey: `${d.host}|${d.key}` }))}
      />
    </Group>
  );
}
