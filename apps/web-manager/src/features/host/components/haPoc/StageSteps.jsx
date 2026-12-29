import React from 'react';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { Spinner } from '../../../../components/ds/foundation/Spinner';
import { isFullRestartStep, isPromoteStep, stateVariant, stepTitle } from './haPocShared';

// The script's stages (S1..S21) in their groups, as the design's step table
// has them; the promotion (S4..S8) is there only for a single server. R3 (after
// the checks, before the backup) removes what an earlier node of the same name left.
const GROUP_OF_STAGE = {
  S1: 'precheck', S2: 'precheck', S3: 'precheck',
  R3: 'oldRecords',
  S4: 'promote', S5: 'promote', S6: 'promote', S7: 'promote', S8: 'promote',
  S9: 'backup', S10: 'backup',
  S11: 'newConfig',
  S12: 'restore', S13: 'restore', S14: 'restore',
  S15: 'newStart', S16: 'newStart',
  S17: 'existing', S18: 'existing',
  S19: 'verify', S20: 'verify', S21: 'verify',
};

// The full restart (S18 full_*: stop every node, start from the old master, with the new nodes' first log copy from
// the restarted master inside it) is a group of its own.
const groupOf = (step) => (isFullRestartStep(step) ? 'fullRestart' : GROUP_OF_STAGE[step.stage] ?? (isPromoteStep(step) ? 'promote' : ''));

// A job's step by its state: its mark and its row.
const ICON = {
  emerald: ['check_circle', 'text-emerald-600 dark:text-emerald-400'],
  amber: ['warning', 'text-amber-600 dark:text-amber-400'],
  rose: ['error', 'text-rose-600 dark:text-rose-400'],
};
const markOf = (state) => {
  if (state === 'running') return <Spinner size="20px" className="text-amber-600 dark:text-amber-500" />;
  const [icon, ink] = ICON[stateVariant(state)] ?? [state === 'rolled_back' ? 'undo' : 'radio_button_unchecked', 'text-slate-500 dark:text-slate-400'];
  return <Icon name={icon} size="20px" className={ink} />;
};
const AT = 'font-semibold text-slate-900 dark:text-slate-100';
const rowOf = (state) => {
  if (state === 'running') return `${AT} bg-amber-50 dark:bg-amber-500/10 shadow-[inset_3px_0_0_0_#f59e0b]`;
  if (stateVariant(state) === 'rose') return `${AT} bg-rose-50 dark:bg-rose-500/10 shadow-[inset_3px_0_0_0_#f43f5e]`;
  return state === 'done' ? 'text-slate-800 dark:text-slate-200' : 'text-slate-600 dark:text-slate-400';
};

/**
 * Steps (the plan's or a job's) under their group names, each with its stage,
 * node and database; with `states` (their names, by CMS's state), each step's state and detail too.
 * `promoting`: a single server's promotion is shown; on an HA host its steps
 * are left out. `groups`: the group names.
 */
export default function StageSteps({ steps, groups, titles, promoting, states = null, testId }) {
  const shown = (steps ?? []).filter((step) => promoting || groupOf(step) !== 'promote');
  const blocks = [];
  for (const step of shown) {
    const group = groupOf(step);
    const last = blocks[blocks.length - 1];
    if (last && last.group === group) last.steps.push(step);
    else blocks.push({ group, steps: [step] });
  }
  const cols = states ? 'grid-cols-[24px_36px_44px_minmax(0,1fr)_130px_110px_100px]' : 'grid-cols-[36px_44px_minmax(0,1fr)_120px_110px]';
  return (
    <div className="flex flex-col text-14 text-slate-800 dark:text-slate-200" data-testid={testId}>
      {blocks.map((block) => (
        <div key={`${block.group}-${block.steps[0].no}`} data-testid={`ha-stage-group-${block.group || 'other'}`}>
          {block.group && (
            <div className="border-b border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-[#2a2a2a] px-3 py-1.5 text-13 font-bold text-slate-700 dark:text-slate-300 sticky top-0 z-10">{groups[block.group]}</div>
          )}
          <ol>
            {block.steps.map((step) => (
              <li key={step.no} className={`grid ${cols} items-center gap-x-2 border-b border-slate-100 dark:border-white/5 px-3 ${states ? `py-2 ${rowOf(step.state)}` : 'py-1.5'}`} data-no={step.no} data-state={step.state ?? ''} data-testid={testId ? `${testId}-${step.no}` : undefined}>
                {states && <span className="flex">{markOf(step.state)}</span>}
                <span>{step.no}</span>
                <span>{step.stage || ''}</span>
                <span>{stepTitle(step, titles)}</span>
                <span className="font-mono break-all">{step.node || ''}</span>
                <span className="font-mono break-all">{step.db || ''}</span>
                {states && <span className="text-13">{states[step.state] ?? step.state}</span>}
                {states && step.detail && <span className="col-span-4 col-start-4 text-13 font-normal break-all">{step.detail}</span>}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}
