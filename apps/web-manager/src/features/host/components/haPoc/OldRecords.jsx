import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Input } from '../../../../components/ds/forms/Input';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { oldRecordRows, oldRecordsInUse, rowsOf } from './haPocShared';

const cell = 'py-1 pr-6 align-top';

/**
 * POC (HA node add): what an earlier node of a name being added left on the nodes (CMS old_records: node, role,
 * db, host, folder, folder_exists, copied_log_path, row, replication_running). The run removes it before the
 * backup once agreed (confirm_old_records_removal), with the dba password of each database in
 * dba_password_needed; nothing of it is put back by an undo. Without `onAgree` the list is shown only.
 * `passwords`: { db: password } typed here, held by the wizard only; `onPassword(db, value)`.
 */
export default function OldRecords({ rows: given, L, needed = [], passwords = {}, onPassword, agreed = false, onAgree, testId = 'ha-old-records' }) {
  const rows = oldRecordRows(given);
  if (rows.length === 0) return null;
  const yesNo = (on) => (on ? L.oldRecordsYes : L.oldRecordsNo);
  const inUse = oldRecordsInUse(rows);
  const dbs = Array.isArray(needed) ? needed.filter((db) => typeof db === 'string' && db) : [];
  return (
    <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-13" data-testid={testId}>
      <Typography variant="h4">{L.oldRecordsTitle}</Typography>
      <span className="text-amber-700 dark:text-amber-300">{L.oldRecordsNote}</span>
      <table className="w-fit border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            {['node', 'role', 'db', 'folder', 'row', 'running'].map((k) => <th key={k} className={`${cell} font-medium`}>{L.oldRecordsCols[k]}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.node}|${r.db}|${r.folder}`} className="border-t border-amber-200 dark:border-white/10" data-testid={`${testId}-${r.node}-${r.db}`}>
              <td className={`${cell} font-mono`}>{r.node}</td>
              <td className={cell}>{L.oldRecordsRoles[r.role] ?? r.role}</td>
              <td className={`${cell} font-mono`}>{r.db}</td>
              <td className={cell} title={r.folder}>{yesNo(r.folder_exists === true)}</td>
              <td className={cell} title={r.copied_log_path}>{yesNo(r.row === true)}</td>
              <td className={r.replication_running ? `${cell} text-rose-600 dark:text-rose-300` : cell}>{yesNo(r.replication_running === true)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {inUse && <span className="text-rose-600 dark:text-rose-300" data-testid={`${testId}-in-use`}>{L.oldRecordsInUse}</span>}
      {onAgree && !inUse && (
        <>
          {dbs.length > 0 && (
            <div className="flex flex-col gap-2 pt-1" data-testid={`${testId}-dba`}>
              <span className="text-slate-500">{L.dbaPasswordsNote}</span>
              {dbs.map((db) => (
                <Input
                  key={db}
                  label={L.dbaPassword(db)}
                  type="password"
                  autoComplete="new-password"
                  value={passwords[db] ?? ''}
                  onChange={(e) => onPassword?.(db, e.target.value)}
                  data-testid={`${testId}-dba-${db}`}
                />
              ))}
            </div>
          )}
          <Checkbox label={L.oldRecordsConfirm} checked={agreed} onChange={(e) => onAgree(e.target.checked)} data-testid={`${testId}-confirm`} />
        </>
      )}
    </div>
  );
}

/**
 * What the run removed of an earlier node's records (CMS old_records_removed: node, kind folder|row, db, count),
 * and after an undo whether they were put back (old_records_restored "no": they are not).
 */
export function OldRecordsRemoved({ job, L, testId = 'ha-old-records-removed' }) {
  const rows = rowsOf(job?.old_records_removed).filter((r) => r && r.node);
  const notRestored = job?.old_records_restored === 'no';
  if (rows.length === 0 && !notRestored) return null;
  return (
    <div className="flex flex-col gap-1 text-13" data-testid={testId}>
      {rows.length > 0 && <Typography variant="h4">{L.oldRecordsRemovedTitle}</Typography>}
      {rows.map((r) => (
        <span key={`${r.node}|${r.kind}|${r.db}`} data-testid={`${testId}-${r.node}-${r.kind}${r.db ? `-${r.db}` : ''}`}>
          <b className="font-mono">{r.node}</b> · {L.oldRecordsRemovedKinds[r.kind] ?? r.kind}{r.db ? <span className="font-mono"> · {r.db}</span> : null}: {L.oldRecordsCount(Number(r.count) || 0)}
        </span>
      ))}
      {notRestored && <span className="text-amber-700 dark:text-amber-300" data-testid={`${testId}-not-restored`}>{L.oldRecordsNotRestored}</span>}
    </div>
  );
}
