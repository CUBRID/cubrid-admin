import React from 'react';
import { Input } from '../../../../components/ds/forms/Input';
import { DataTable, Group, Notice, State } from './haParts';
import { oldRecordRows, oldRecordsInUse, rowsOf } from './haPocShared';

/**
 * POC (HA node add): what an earlier node of a name being added left on the nodes (CMS old_records: node, role,
 * db, host, folder, folder_exists, copied_log_path, row, replication_running). The run removes it before the
 * backup once agreed (confirm_old_records_removal), with the dba password of each database in
 * dba_password_needed; nothing of it is put back by an undo. Without `onPassword` the list is shown only; its
 * tick is with the plan's other agreements (PlanView).
 * `passwords`: { db: password } typed here, held by the wizard only; `onPassword(db, value)`.
 */
export default function OldRecords({ rows: given, L, needed = [], passwords = {}, onPassword, testId = 'ha-old-records' }) {
  const rows = oldRecordRows(given);
  if (rows.length === 0) return null;
  const yesNo = (on) => (on ? L.oldRecordsYes : L.oldRecordsNo);
  const inUse = oldRecordsInUse(rows);
  const dbs = Array.isArray(needed) ? needed.filter((db) => typeof db === 'string' && db) : [];
  const C = L.oldRecordsCols;
  return (
    <Notice title={L.oldRecordsTitle} data-testid={testId}>
      <span>{L.oldRecordsNote}</span>
      <DataTable
        columns={[
          { header: C.node, accessor: 'node', cellClassName: 'font-mono', render: (node, r) => <span data-testid={`${testId}-${node}-${r.db}`}>{node}</span> },
          { header: C.role, accessor: 'role', render: (role) => L.oldRecordsRoles[role] ?? role },
          { header: C.db, accessor: 'db', cellClassName: 'font-mono' },
          { header: C.folder, accessor: 'folder_exists', render: (on, r) => <span title={r.folder}>{yesNo(on === true)}</span> },
          { header: C.row, accessor: 'row', render: (on, r) => <span title={r.copied_log_path}>{yesNo(on === true)}</span> },
          { header: C.running, accessor: 'replication_running', render: (on) => (on ? <State variant="rose" label={yesNo(true)} /> : yesNo(false)) },
        ]}
        data={rows.map((r) => ({ ...r, rowKey: `${r.node}|${r.db}|${r.folder}` }))}
      />
      {inUse && <span className="font-semibold" data-testid={`${testId}-in-use`}>{L.oldRecordsInUse}</span>}
      {onPassword && !inUse && dbs.length > 0 && (
        <div className="flex flex-col gap-2" data-testid={`${testId}-dba`}>
          <span>{L.dbaPasswordsNote}</span>
          {dbs.map((db) => (
            <Input
              key={db}
              label={L.dbaPassword(db)}
              type="password"
              autoComplete="new-password"
              value={passwords[db] ?? ''}
              onChange={(e) => onPassword(db, e.target.value)}
              data-testid={`${testId}-dba-${db}`}
            />
          ))}
        </div>
      )}
    </Notice>
  );
}

/**
 * What the run removed of an earlier node's records (CMS old_records_removed: node, kind folder|row, db, count),
 * and after an undo whether they were put back (old_records_restored "no": they are not).
 */
export function OldRecordsRemoved({ job, L, testId = 'ha-old-records-removed' }) {
  const rows = rowsOf(job?.old_records_removed).filter((r) => r && r.node);
  const C = L.oldRecordsCols;
  const notRestored = job?.old_records_restored === 'no';
  if (rows.length === 0 && !notRestored) return null;
  return (
    <Group title={L.oldRecordsRemovedTitle} data-testid={testId}>
      {rows.length > 0 && (
        <DataTable
          columns={[
            { header: C.node, accessor: 'node', cellClassName: 'font-mono', render: (node, r) => <span data-testid={`${testId}-${node}-${r.kind}${r.db ? `-${r.db}` : ''}`}>{node}</span> },
            { header: C.kind, accessor: 'kind', render: (kind) => L.oldRecordsRemovedKinds[kind] ?? kind },
            { header: C.db, accessor: 'db', cellClassName: 'font-mono', render: (db) => db || '-' },
            { header: C.count, accessor: 'count', render: (n) => L.oldRecordsCount(Number(n) || 0) },
          ]}
          data={rows.map((r) => ({ ...r, rowKey: `${r.node}|${r.kind}|${r.db}` }))}
        />
      )}
      {notRestored && <span className="text-13" data-testid={`${testId}-not-restored`}>{L.oldRecordsNotRestored}</span>}
    </Group>
  );
}
