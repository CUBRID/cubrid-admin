import React from 'react';
import { useCM } from '../../../../constants/useCM';
import { Group, Pick } from './haParts';

/**
 * POC (HA node add job): the run's automatic undo (auto_rollback), off by default, offered
 * when the plan says CMS has it (`info`: plan.auto_rollback {supported, rollback_restarts_group,
 * rollback_effect, not_undone[{code, why}]}). When on: what an undo stops (a second interruption of the
 * group first), and the failures that are not undone by themselves, with CMS's reason.
 */
export default function AutoRollbackOption({ info, checked, onChange, W, disabled = false }) {
  const { rollback } = useCM().haSlavePoc;
  if (!info?.supported) return null;
  const notUndone = Array.isArray(info.not_undone) ? info.not_undone.filter((n) => n?.code) : [];
  return (
    <Group title={rollback} data-testid="ha-auto-rollback">
      <Pick
        label={W.autoRollback}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        data-testid="ha-auto-rollback-check"
      />
      {checked && (
        <div className="flex flex-col gap-1 text-13 text-slate-700 dark:text-slate-200">
          {info.rollback_restarts_group && (
            <span data-testid="ha-auto-rollback-group">{W.autoRollbackGroupNote}</span>
          )}
          {info.rollback_effect && (
            <span data-testid="ha-auto-rollback-effect">{W.autoRollbackEffect}: {info.rollback_effect}</span>
          )}
          {notUndone.length > 0 && (
            <div className="flex flex-col gap-0.5" data-testid="ha-auto-rollback-not-undone">
              <span className="font-medium">{W.autoRollbackNotUndone}</span>
              {notUndone.map((n) => (
                <span key={n.code} data-testid={`ha-auto-rollback-not-undone-${n.code}`}>
                  {W.autoRollbackNotUndoneCode[n.code] ?? n.code}
                  {n.why ? <span className="block break-words">{n.why}</span> : null}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </Group>
  );
}
