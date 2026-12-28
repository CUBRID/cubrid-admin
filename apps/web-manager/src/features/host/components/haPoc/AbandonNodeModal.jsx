import React, { useState } from 'react';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';

/**
 * POC (HA node add, HA settings apply): the undo without a node gone for good (abandon_nodes), agreed
 * first: nothing is undone on that node (CMS does not log in to it), and what is known to be left there
 * (`items`: the job's unrestored lines of that node; the full list comes with the result). `master`: the
 * node is the old master, so the undo does not start the group again.
 */
export default function AbandonNodeModal({ node, items = [], master = false, L, onCancel, onConfirm }) {
  const [agreed, setAgreed] = useState(false);
  const rows = (Array.isArray(items) ? items : []).filter((i) => i && i.node === node);
  const go = () => { if (agreed) onConfirm(); };
  return (
    <Modal
      isOpen
      title={L.abandonTitle(node)}
      icon="link_off"
      onClose={onCancel}
      onSubmit={go}
      submitDisabled={!agreed}
      testId="ha-abandon"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel} data-testid="ha-abandon-cancel">{L.relogCancel}</Button>
          <Button onClick={go} disabled={!agreed} data-testid="ha-abandon-go">{L.abandonGo}</Button>
        </div>
      )}
    >
      <div className="flex flex-col gap-3 text-13">
        <span>{L.abandonNote}</span>
        {rows.length > 0 ? (
          <div className="flex flex-col gap-0.5" data-testid="ha-abandon-items">
            <span className="font-medium">{L.abandonLeft}</span>
            {rows.map((i) => (
              <span key={`${i.kind}|${i.path}`} className="font-mono break-all">{i.kind} · {i.path}</span>
            ))}
          </div>
        ) : (
          <span className="text-slate-500" data-testid="ha-abandon-items-later">{L.abandonLeftLater}</span>
        )}
        {master && <span className="text-rose-600 dark:text-rose-300" data-testid="ha-abandon-master">{L.abandonMasterNote}</span>}
        <Checkbox label={L.abandonConfirm} checked={agreed} onChange={(e) => setAgreed(e.target.checked)} data-testid="ha-abandon-confirm" />
      </div>
    </Modal>
  );
}
