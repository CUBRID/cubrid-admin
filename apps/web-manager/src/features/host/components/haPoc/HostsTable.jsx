import React from 'react';
import { Input } from '../../../../components/ds/forms/Input';
import { Button } from '../../../../components/ds/foundation/Button';
import { isIpv4, rowsOf } from './haPocShared';
import { DataTable, Group, State } from './haParts';

/**
 * POC (HA node add): the host name table (hosts_table) of the options' check or of the plan: each host name the
 * nodes look up, the IP the job proposes, where the name is used, the IP each node finds, and what is wrong with
 * it. With `onEdit(name, text | null)` the IPs can be corrected or given (`edits`: { name: typed text }); they go
 * with the next check, the plan and the run as hosts_entries. Without it the table is shown only.
 */
export default function HostsTable({ rows: given, W, edits = {}, onEdit, testId = 'ha-plan-hosts' }) {
  const rows = rowsOf(given);
  if (rows.length === 0) return null;
  const usedBy = (list) => (Array.isArray(list) && list.length ? list.map((u) => W.usedBy[u] ?? u).join(', ') : '-');
  // One IP when every node finds the same; else each IP with the nodes that find it, a line each.
  const byNode = (map) => {
    const nodesOf = new Map();
    Object.entries(map ?? {}).forEach(([node, ip]) => nodesOf.set(ip || '-', [...(nodesOf.get(ip || '-') ?? []), node]));
    if (nodesOf.size <= 1) return [...nodesOf.keys()][0] ?? '-';
    return [...nodesOf].map(([ip, nodes]) => <span key={ip} className="block">{ip}: {nodes.join(', ')}</span>);
  };
  const ipCell = (ip, row) => {
    if (!onEdit) return ip || '-';
    const typed = edits[row.name];
    const bad = typed !== undefined && String(typed).trim() !== '' && !isIpv4(typed);
    return (
      <div className="flex items-start gap-1">
        <Input
          size="sm"
          value={typed ?? ip ?? ''}
          onChange={(e) => onEdit(row.name, e.target.value)}
          autoComplete="off"
          aria-label={`${W.colIp} ${row.name}`}
          error={bad ? W.ipInvalid : undefined}
          data-testid={`${testId}-ip-${row.name}`}
        />
        {typed !== undefined && (
          <Button size="sm" variant="ghost" onClick={() => onEdit(row.name, null)} data-testid={`${testId}-undo-${row.name}`}>{W.hostUndo}</Button>
        )}
      </div>
    );
  };
  return (
    <Group title={W.hostsTitle} data-testid={testId}>
      {onEdit && <span>{W.hostsNote}</span>}
      <DataTable
        columns={[
          { header: W.colHostName, accessor: 'name', width: '140px', cellClassName: 'font-mono break-all', render: (name) => <span data-testid={`${testId}-${name}`}>{name}</span> },
          { header: W.colIp, accessor: 'ip', width: onEdit ? '230px' : '150px', cellClassName: 'font-mono', render: ipCell },
          { header: W.colUsedBy, accessor: 'used_by', width: '210px', render: usedBy },
          { header: W.colByNode, accessor: 'ip_by_node', cellClassName: 'font-mono text-13 break-words', render: byNode },
          {
            header: W.colCheck,
            accessor: 'problem',
            width: '170px',
            render: (problem, row) => (problem ? (
              <>
                <State variant="rose" label={W.hostProblem[problem] ?? problem} />
                {row.message && <span className="mt-1 block break-words text-12 text-slate-600 dark:text-slate-400">{row.message}</span>}
              </>
            ) : <State variant="emerald" label={W.hostOk} />),
          },
        ]}
        data={rows.map((row) => ({ ...row, rowKey: row.name }))}
      />
    </Group>
  );
}
