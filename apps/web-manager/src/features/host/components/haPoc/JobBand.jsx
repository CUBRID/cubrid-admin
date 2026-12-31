import React, { Fragment, useState } from 'react';
import { ProgressBar } from '../../../../components/ds/feedback/ProgressBar';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { Spinner } from '../../../../components/ds/foundation/Spinner';
import { stateVariant } from './haPocShared';

const LOOK = {
  amber: { box: 'border-amber-200 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-500/10', icon: 'warning', ink: 'text-amber-600 dark:text-amber-400', bar: 'primary' },
  emerald: { box: 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10', icon: 'check_circle', ink: 'text-emerald-600 dark:text-emerald-400', bar: 'success' },
  rose: { box: 'border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10', icon: 'error', ink: 'text-rose-600 dark:text-rose-400', bar: 'danger' },
  slate: { box: 'border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5', icon: 'info', ink: 'text-slate-600 dark:text-slate-400', bar: null },
};
const INK = 'text-slate-900 dark:text-slate-100';
const SOFT = 'text-slate-700 dark:text-slate-300';

/**
 * The step a job's bar is drawn to, of `at.count`: `at.no`, but never less of the bar than it showed for this job before
 * (steps added while it runs would take it back).
 */
function useBarStep(uuid, at) {
  const [held, setHeld] = useState(null);
  if (!at) return 0;
  const no = Number(at.no);
  const count = Number(at.count);
  const step = held?.uuid === uuid ? Math.max(no, Math.ceil((held.step * count) / held.count)) : no;
  if (held?.uuid !== uuid || held.step !== step || held.count !== count) setHeld({ uuid, step, count });
  return step;
}

/**
 * Where a job is, at the top of its progress and of its result: its state in a word (`live`: with a spinner), what
 * goes with it (`says`), the step it is on or stopped at (`at`: no, count), then `rows` ([name, value] pairs), its
 * databases and nodes (`covers`) and what is said of it in a line each (`children`). `action`: on the right (its cancel).
 */
export function JobBand({ job, live, L, W, says, at, action, rows = [], covers = false, children }) {
  const barStep = useBarStep(job.uuid, at);
  const variant = stateVariant(job.job_status);
  const look = LOOK[variant];
  const word = live && job.phase === 'rollback' ? L.jobState.undoing : L.jobState[job.job_status] ?? job.job_status;
  const roles = { master: W?.roleMaster, slave: W?.roleSlave, replica: W?.roleReplica };
  const dbs = covers && Array.isArray(job.db_names) ? job.db_names : [];
  const nodes = covers && Array.isArray(job.nodes) ? job.nodes : [];
  const shownRows = rows.filter(Boolean);
  return (
    <div className={`flex shrink-0 flex-col gap-2.5 rounded-xl border px-5 py-3 ${look.box}`} data-testid="ha-job-status" data-status={job.job_status ?? ''} data-phase={job.phase ?? ''}>
      <div className="flex items-center gap-4">
        {live ? <Spinner size="32px" className="shrink-0 text-amber-600 dark:text-amber-500" /> : <Icon name={look.icon} size="32px" className={`shrink-0 ${look.ink}`} />}
        <div className="flex min-w-0 flex-col">
          <span className={`text-16 font-bold ${INK}`} data-testid="ha-job-state">{word}</span>
          {says && <div className="text-14 break-words text-slate-800 dark:text-slate-200">{says}</div>}
        </div>
        <span className="ml-auto flex shrink-0 items-center gap-4">
          {at && <span className={`text-14 font-semibold whitespace-nowrap ${INK}`} data-testid="ha-job-step-of">{L.stepOf(at.no, at.count)}</span>}
          {action}
        </span>
      </div>
      {at && look.bar && <ProgressBar value={barStep} max={Number(at.count)} variant={look.bar} />}
      {shownRows.length > 0 && (
        <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-14">
          {shownRows.map(([name, value]) => (
            <Fragment key={name}>
              <span className={`font-medium ${SOFT}`}>{name}</span>
              <span className={`break-words ${INK}`}>{value}</span>
            </Fragment>
          ))}
        </div>
      )}
      {(dbs.length > 0 || nodes.length > 0) && (
        <div className={`flex flex-wrap items-center gap-x-6 gap-y-1 text-13 ${SOFT}`} data-testid="ha-job-covers">
          {dbs.length > 0 && <span>{L.databases} <span className={`font-mono font-semibold ${INK}`}>{dbs.join(', ')}</span></span>}
          {nodes.map((n) => (
            <span key={n.host} className="whitespace-nowrap">
              <span className={`font-mono font-semibold ${INK}`}>{n.host}</span> ({roles[n.role] ?? n.role}{n.new ? `, ${L.newNode}` : ''})
            </span>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}

const MARK = 'flex h-7 w-7 items-center justify-center rounded-full';

/** The full restart's phases in their order (fullRestartPhases): done, the one it is on, those still to come. */
export function PhaseLine({ phases, names }) {
  const mark = (state, no) => {
    if (state === 'done') return <span className={`${MARK} bg-emerald-600 text-white`}><Icon name="check" size="18px" weight={500} /></span>;
    if (state === 'running') return <Spinner size="28px" className="text-amber-600 dark:text-amber-500" />;
    if (state === 'failed') return <span className={`${MARK} bg-rose-600 text-white`}><Icon name="close" size="18px" weight={500} /></span>;
    return <span className={`${MARK} border-2 border-slate-300 dark:border-white/20 text-13 font-semibold text-slate-600 dark:text-slate-400`}>{no}</span>;
  };
  const ink = { done: 'text-slate-800 dark:text-slate-200', running: `font-bold ${INK}`, failed: 'font-bold text-rose-700 dark:text-rose-300' };
  return (
    <div className="flex items-center px-2" data-testid="ha-job-full-restart">
      {phases.map((p, i) => (
        <Fragment key={p.phase}>
          <span className="flex items-center gap-2.5 whitespace-nowrap" data-testid={`ha-job-full-phase-${p.phase}`} data-state={p.state}>
            {mark(p.state, i + 1)}
            <span className={`text-14 ${ink[p.state] ?? 'text-slate-600 dark:text-slate-400'}`}>{names[p.phase]}</span>
          </span>
          {i < phases.length - 1 && <span className={`mx-4 h-[2px] min-w-4 flex-1 ${p.state === 'done' ? 'bg-emerald-600' : 'bg-slate-200 dark:bg-white/15'}`} />}
        </Fragment>
      ))}
    </div>
  );
}
