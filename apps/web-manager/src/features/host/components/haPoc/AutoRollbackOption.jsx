import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';

/**
 * POC (HA node add, HA settings apply): the run's automatic undo (auto_rollback), off by default, offered
 * when the plan says CMS has it (`info`: plan.auto_rollback {supported, rollback_restarts_group,
 * rollback_effect, not_undone[{code, why}]}). When on: what an undo stops (a second interruption of the
 * group first), and the failures that are not undone by themselves, with CMS's reason.
 */
export default function AutoRollbackOption({ info, checked, onChange, W, disabled = false }) {
  if (!info?.supported) return null;
  const notUndone = Array.isArray(info.not_undone) ? info.not_undone.filter((n) => n?.code) : [];
  return (
    <div className="flex flex-col gap-1 text-13" data-testid="ha-auto-rollback">
      <Checkbox
        label={W.autoRollback}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        data-testid="ha-auto-rollback-check"
      />
      {checked && (
        <div className="flex flex-col gap-1 pl-6">
          {info.rollback_restarts_group && (
            <span className="text-amber-700 dark:text-amber-300" data-testid="ha-auto-rollback-group">{W.autoRollbackGroupNote}</span>
          )}
          {info.rollback_effect && (
            <span data-testid="ha-auto-rollback-effect">{W.autoRollbackEffect}: <span className="text-slate-500">{info.rollback_effect}</span></span>
          )}
          {notUndone.length > 0 && (
            <div className="flex flex-col gap-0.5" data-testid="ha-auto-rollback-not-undone">
              <span className="font-medium">{W.autoRollbackNotUndone}</span>
              {notUndone.map((n) => (
                <span key={n.code} data-testid={`ha-auto-rollback-not-undone-${n.code}`}>
                  {W.autoRollbackNotUndoneCode[n.code] ?? n.code}
                  {n.why ? <span className="block text-slate-500 break-words">{n.why}</span> : null}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
