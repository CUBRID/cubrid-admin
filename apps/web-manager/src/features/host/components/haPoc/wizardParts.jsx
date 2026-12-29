import React from 'react';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { Spinner } from '../../../../components/ds/foundation/Spinner';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { Tooltip } from '../../../../components/ds/feedback/Tooltip';

// The parts only the HA add-nodes wizard's own steps use (the ones its plan and job views share are in haParts).

const LABEL = 'text-13 font-medium text-slate-700 dark:text-slate-300';

/** While something is checked: what is under it (the parent, `relative`) is blurred and cannot be pressed. */
export const Cover = ({ show, label, testId }) => (show ? (
  <div
    role="status"
    aria-live="polite"
    data-testid={testId}
    className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-lg bg-white/60 dark:bg-black/50 backdrop-blur-[2px]"
  >
    <Spinner size="56px" className="text-amber-500" />
    <span className="text-14 font-semibold text-slate-700 dark:text-slate-300">{label}</span>
  </div>
) : null);

/** An input's label with what it is for behind an information icon (shown on hover). */
export const TipLabel = ({ label, tip, testId }) => (
  <span className="inline-flex items-center gap-1">
    {label}
    <Tooltip position="top" delay={0} content={<span className="block w-[330px] whitespace-normal py-0.5 leading-relaxed">{tip}</span>}>
      <span className="flex cursor-help" data-testid={testId}><Icon name="info" size="16px" className="text-slate-500 dark:text-slate-400" /></span>
    </Tooltip>
  </span>
);

/** A value that is only read, laid out as an input is: its name above it. */
export const ReadField = ({ label, children }) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <Typography variant="label" className={LABEL}>{label}</Typography>
    <span className="truncate text-14 text-slate-900 dark:text-slate-100">{children}</span>
  </div>
);

/** A control that is not an input, level with the inputs of its row: its name above it. */
export const ControlField = ({ label, children }) => (
  <div className="flex flex-col gap-1.5">
    <Typography variant="label" className={LABEL}>{label}</Typography>
    <div className="flex h-10 items-center">{children}</div>
  </div>
);

const DOT = { ok: 'bg-emerald-500', error: 'bg-rose-500', todo: 'bg-slate-400' };
/** Where a node stands, as a dot before its name or count. */
export const Dot = ({ tone }) => <span className={`mr-1.5 inline-block h-2 w-2 rounded-full align-middle ${DOT[tone]}`} />;

/**
 * What was entered so far, under the step line: `items` [{ key, label, value, on }], one cell each; a step not
 * reached yet has no value (-); `on`: the step shown now.
 */
export const SummaryStrip = ({ items }) => (
  <div
    className="grid shrink-0 grid-cols-[1fr_1fr_1.7fr_1.1fr] divide-x divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:divide-white/10 dark:border-white/10 dark:bg-white/5"
    data-testid="ha-wizard-summary"
  >
    {items.map(({ key, label, value, on }) => (
      <div key={key} className={`relative flex min-w-0 flex-col gap-0.5 px-4 py-2 ${on ? 'bg-white dark:bg-bk-card' : ''}`} data-testid={`ha-wizard-summary-${key}`}>
        {on && <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-amber-500" />}
        <span className="text-12 font-medium text-slate-600 dark:text-slate-400">{label}</span>
        <span className={`truncate text-14 ${value ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>{value ?? '-'}</span>
      </div>
    ))}
  </div>
);
