import React from 'react';
import { CaDialogField, CaDialogFieldGrid, CaDialogGroup } from '../../../../components/ds/layout/CaDialogLayout';
import { Table } from '../../../../components/ds/layout/Table';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { InfoBanner } from '../../../../components/ds/foundation/InfoBanner';
import { StatusBadge } from '../../../../components/ds/foundation/StatusBadge';
import { useCM } from '../../../../constants/useCM';

// The parts the HA add-nodes wizard's screens are built from: the app's shared components, put together one way.
// How a section looks is decided in Group alone, how dark the text is in TONE alone.

// A step darker than the shared components' own colours, so that text is at least 4.5:1 on its background. In the
// dark theme the shared colours stay.
const TONE = {
  badge: {
    emerald: 'text-emerald-700! dark:text-emerald-400!',
    amber: 'text-amber-700! dark:text-amber-400!',
    rose: 'text-rose-700! dark:text-rose-400!',
    slate: 'text-slate-600! dark:text-slate-400!',
  },
  header: 'text-slate-600! dark:text-slate-400! normal-case!',
  text: 'text-slate-700 dark:text-slate-200',
};

/**
 * A section of a screen: a border with its title on it, as tall as the one beside it in a grid row. `right`: beside
 * the title (a State). The rest goes on its box (data-testid).
 */
export const Group = ({ title, right, children, ...props }) => (
  <div className="flex min-w-0 flex-col" {...props}>
    <CaDialogGroup title={right ? <span className="flex items-center gap-3">{title}{right}</span> : title} className={`min-w-0 grow ${children ? '' : 'pb-1!'}`}>
      {children && <div className={`flex flex-col gap-3 pt-1 text-14 ${TONE.text}`}>{children}</div>}
    </CaDialogGroup>
  </div>
);

/** Names and their values. `rows`: [name, value] pairs; an empty one (false, null) is left out. */
export const KV = ({ rows, labelWidth = '170px' }) => (
  <CaDialogFieldGrid labelWidth={labelWidth} className="gap-y-1.5! items-baseline!">
    {rows.filter(Boolean).map(([label, value]) => (
      <CaDialogField key={label} label={label}>
        <div className="min-w-0 break-words text-14 text-slate-900 dark:text-slate-100">{value}</div>
      </CaDialogField>
    ))}
  </CaDialogFieldGrid>
);

/** The shared table in a border, as long as its rows (the window scrolls, not the table), its text selectable, its headers as written. A row's key is its `rowKey`. */
export const DataTable = ({ columns, data }) => (
  <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-bk-card">
    <Table
      columns={columns.map((c) => ({ ...c, className: `${TONE.header} ${c.className ?? ''}` }))}
      data={data}
      sortable={false}
      selectable
      bordered
    />
  </div>
);

/** Names and their values as a table, for beside another table. `rows`: [name, value] pairs; an empty one is left out. */
export const Pairs = ({ rows, width = '45%' }) => {
  const { colItem, colValue } = useCM().haAddSlave;
  return (
    <DataTable
      columns={[{ header: colItem, accessor: 'k', width }, { header: colValue, accessor: 'v', cellClassName: 'break-words' }]}
      data={rows.filter(Boolean).map(([k, v]) => ({ rowKey: k, k, v }))}
    />
  );
};

/** A state as a badge, its text as written. `variant`: emerald, amber, rose or slate. */
export const State = ({ variant = 'slate', label, pulse = false }) => (
  <StatusBadge variant={variant} label={label} pulse={pulse} className={`whitespace-nowrap [&>span]:normal-case! ${TONE.badge[variant] ?? ''}`} />
);

/** Something to look at, to agree to, or that failed. `variant`: warning or danger. The rest goes on its box (data-testid). */
export const Notice = ({ variant = 'warning', title, children, ...props }) => (
  <div {...props}>
    <InfoBanner variant={variant} title={title} fill>
      <div className={`flex flex-col gap-2 ${TONE.text}`}>{children}</div>
    </InfoBanner>
  </div>
);

// The shared checkbox's label fills the box, so that all of it can be pressed.
const PICK = [
  'w-full! rounded-lg border border-slate-300 dark:border-white/20 bg-slate-50 dark:bg-white/5',
  '[&>label]:min-h-[52px] [&>label]:gap-3 [&>label]:px-4 [&>label]:py-2.5',
  '[&>label_span]:font-semibold! [&>label_span]:text-slate-900! dark:[&>label_span]:text-slate-100!',
].join(' ');

/** Something to tick (an agreement, a choice): a box of its own. The rest goes on its checkbox (checked, onChange, disabled, data-testid). */
export const Pick = ({ label, ...props }) => <Checkbox label={label} className={PICK} {...props} />;
