import React from 'react';
import { Input } from '../../../../components/ds/forms/Input';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { isIpv4, rowsOf } from './haPocShared';

const cell = 'py-1 pr-4 align-top';

/**
 * POC (HA node add): the plan's host name table (hosts_table): each host name the nodes look up, the IP
 * the job proposes, where the name is used, the IP each node finds, and what is wrong with it. With
 * cubrid_hosts.conf the IPs can be corrected or given here (`edits`: { name: typed text };
 * `onEdit(name, text | null)`); they go with the next plan as hosts_entries. `stale`: they changed since
 * this plan. `editable` false: shown only.
 */
export default function HostsTable({ rows: given, W, edits = {}, onEdit, editable = true, stale = false, testId = 'ha-plan-hosts' }) {
  const rows = rowsOf(given);
  if (rows.length === 0) return null;
  const usedBy = (list) => (Array.isArray(list) && list.length ? list.map((u) => W.usedBy[u] ?? u).join(', ') : '-');
  const byNode = (map) => {
    const pairs = Object.entries(map ?? {});
    return pairs.length ? pairs.map(([node, ip]) => `${node}: ${ip || '-'}`).join(', ') : '-';
  };
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <Typography variant="h4">{W.hostsTitle}</Typography>
      <span className="text-slate-500">{editable ? W.hostsNote : W.hostsReadOnly}</span>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            <th className={`${cell} font-medium`}>{W.colHostName}</th>
            <th className={`${cell} font-medium`}>{W.colIp}</th>
            <th className={`${cell} font-medium`}>{W.colUsedBy}</th>
            <th className={`${cell} font-medium`}>{W.colByNode}</th>
            <th className={`${cell} font-medium`}>{W.colCheck}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const typed = edits[row.name];
            const value = typed ?? row.ip ?? '';
            const bad = typed !== undefined && String(typed).trim() !== '' && !isIpv4(typed);
            return (
              <tr key={row.name} className="border-t border-slate-100 dark:border-white/5" data-testid={`${testId}-${row.name}`}>
                <td className={`${cell} font-mono`}>{row.name}</td>
                <td className={`${cell} font-mono min-w-[11rem]`}>
                  {editable ? (
                    <div className="flex items-start gap-1">
                      <Input
                        value={value}
                        onChange={(e) => onEdit?.(row.name, e.target.value)}
                        autoComplete="off"
                        aria-label={`${W.colIp} ${row.name}`}
                        error={bad ? W.ipInvalid : undefined}
                        data-testid={`${testId}-ip-${row.name}`}
                      />
                      {typed !== undefined && (
                        <Button size="sm" variant="ghost" onClick={() => onEdit?.(row.name, null)} data-testid={`${testId}-undo-${row.name}`}>{W.hostUndo}</Button>
                      )}
                    </div>
                  ) : (row.ip || '-')}
                </td>
                <td className={cell}>{usedBy(row.used_by)}</td>
                <td className={`${cell} font-mono break-all`}>{byNode(row.ip_by_node)}</td>
                <td className={`${cell} ${row.problem ? 'text-rose-500' : 'text-emerald-600'}`}>
                  {row.problem ? (W.hostProblem[row.problem] ?? row.problem) : W.hostOk}
                  {row.problem && row.message ? <span className="block text-slate-500 break-all">{row.message}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable && stale && <span className="text-amber-700 dark:text-amber-300" data-testid={`${testId}-edited`}>{W.hostsEdited}</span>}
    </div>
  );
}
