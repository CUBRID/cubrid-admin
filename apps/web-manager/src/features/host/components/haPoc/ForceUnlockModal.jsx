import React, { useState } from 'react';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';

/**
 * POC (HA node add, HA settings apply): the HA lock of a stopped job let go by force (CMS force_unlock), agreed
 * first: HA is started by hand after it; nothing of the job is undone; only this host's lock lines go.
 */
export default function ForceUnlockModal({ L, lines = [], onCancel, onConfirm }) {
  const [agreed, setAgreed] = useState(false);
  // lines: the other nodes keeping the job's lock line (null while they are asked), removed after the job's host.
  const ready = agreed && lines !== null;
  const go = () => { if (ready) onConfirm(); };
  return (
    <Modal
      isOpen
      title={L.forceUnlockTitle}
      icon="lock_open"
      onClose={onCancel}
      onSubmit={go}
      submitDisabled={!ready}
      testId="ha-force-unlock"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel} data-testid="ha-force-unlock-cancel">{L.relogCancel}</Button>
          <Button onClick={go} disabled={!ready} data-testid="ha-force-unlock-go">{L.forceUnlockGo}</Button>
        </div>
      )}
    >
      <div className="flex flex-col gap-3 text-13">
        <span className="text-rose-600 dark:text-rose-300" data-testid="ha-force-unlock-note">{L.forceUnlockNote}</span>
        <span data-testid="ha-force-unlock-others">{L.forceUnlockOthers}</span>
        <span>{L.forceUnlockScope}</span>
        {Array.isArray(lines) && lines.length > 0 && (
          <div className="flex flex-col gap-1" data-testid="ha-force-unlock-lines">
            <span>{L.forceUnlockLinesTitle}</span>
            <span className="font-mono">{lines.map((l) => l.node).join(', ')}</span>
          </div>
        )}
        <Checkbox label={L.forceUnlockConfirm} checked={agreed} onChange={(e) => setAgreed(e.target.checked)} data-testid="ha-force-unlock-confirm" />
      </div>
    </Modal>
  );
}
