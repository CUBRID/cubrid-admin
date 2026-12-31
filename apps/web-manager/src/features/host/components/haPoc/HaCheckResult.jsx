import React from 'react';
import { ContentLoadingOverlay } from '../../../../components/ds/feedback/ContentLoadingOverlay';
import { DataTable, Group, KV, State } from './haParts';

// POC (HA node add): what a step's check found, as the script gives it (check.json): `errors` [{ code, node, message,
// action }] and `warnings` [{ code, node, message }].
// `causes`: { code: { cause, todo } }, what NCA says of a code; `labels`: the checkResult labels.

const NONE = [];

/**
 * The errors, then the warnings, one per row. What: the cause NCA knows for the code (else the code), the script's
 * message under it. To do: NCA's for the code, else the script's action. `testId`: a row's is `<testId>-error-<n>` or
 * `<testId>-warning-<n>`, on its first cell.
 */
export function HaCheckTable({ errors = NONE, warnings = NONE, causes = {}, labels, testId = 'ha-check' }) {
  const rows = [
    ...errors.map((row, i) => ({ ...row, rowKey: `error-${i}`, variant: 'rose', kind: labels.error })),
    ...warnings.map((row, i) => ({ ...row, rowKey: `warning-${i}`, variant: 'amber', kind: labels.warning })),
  ];
  return (
    <DataTable
      columns={[
        { header: labels.kind, accessor: 'kind', width: '110px', render: (kind, row) => <span data-testid={`${testId}-${row.rowKey}`} data-code={row.code}><State variant={row.variant} label={kind} /></span> },
        { header: labels.target, accessor: 'node', width: '140px', cellClassName: 'font-mono break-all', render: (node) => node || '-' },
        {
          header: labels.content,
          accessor: 'code',
          render: (code, row) => (
            <>
              {causes[code]?.cause ?? code}
              {row.message && <span className="block break-words text-12 text-slate-600 dark:text-slate-400">{row.message}</span>}
            </>
          ),
        },
        { header: labels.todo, accessor: 'action', width: '300px', render: (action, row) => causes[row.code]?.todo || action || '-' },
      ]}
      data={rows}
    />
  );
}

/**
 * The section with a step's check. `state`: `running` (the section is covered; an earlier result stays under it),
 * `done` (passed, or the table), `notRun` (`notRun`: { reason, items: [name, value] pairs }), or none before the
 * first check. An empty result alone does not say passed: only `done` does. `runningLabel`: beside the spinner.
 */
export default function HaCheckResult({ state, errors = NONE, warnings = NONE, notRun, causes, labels, runningLabel, testId = 'ha-check' }) {
  const running = state === 'running';
  const done = state === 'done';
  const found = errors.length + warnings.length > 0;
  const badges = state === 'notRun' ? <State label={labels.notRun} /> : done && (
    <span className="flex items-center gap-2">
      {!found && <State variant="emerald" label={labels.passed} />}
      {errors.length > 0 && <State variant="rose" label={labels.errorCount(errors.length)} />}
      {warnings.length > 0 && <State variant="amber" label={labels.warningCount(warnings.length)} />}
    </span>
  );
  let body = null;
  if ((done || running) && found) {
    body = <HaCheckTable errors={errors} warnings={warnings} causes={causes} labels={labels} testId={testId} />;
  } else if (running) {
    body = <div className="h-20" />; // room for the spinner
  } else if (state === 'notRun' && notRun) {
    body = (
      <>
        <span className="font-semibold text-slate-900 dark:text-slate-100" data-testid={`${testId}-reason`}>{notRun.reason}</span>
        {notRun.items?.length > 0 && <KV rows={notRun.items} labelWidth="90px" />}
      </>
    );
  }
  return (
    <div className="relative" data-testid={testId} data-state={state ?? ''}>
      {body ? <Group title={labels.title} right={badges}>{body}</Group> : (
        // Nothing to show: the title alone, where Group has it, without a box.
        <div className="flex items-center gap-3 px-5 text-14 font-semibold text-slate-700 dark:text-slate-300" data-testid={`${testId}-title`}>{labels.title}{badges}</div>
      )}
      <ContentLoadingOverlay show={running} label={runningLabel} testId={`${testId}-running`} />
    </div>
  );
}
