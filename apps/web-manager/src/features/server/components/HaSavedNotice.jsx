import React from 'react';
import { Icon } from '../../../components/ds/foundation/Icon';
import { useCM } from '../../../constants/useCM';

/**
 * After a save of HA settings: which changed keys take effect how, and the
 * restarts to choose from (nothing is restarted by the save). `changes` from
 * haSaveChanges.
 */
export default function HaSavedNotice({ changes, /* onGroupRestart, */ onNodeRestart, onClose }) {
  const CM = useCM();
  const N = CM.haSaved;
  if (!changes) return null;
  const list = (keys) => keys.join(', ');
  const lines = [
    changes.group.length > 0 && { id: 'group', text: N.group(list(changes.group)) },
    changes.groupOnly.length > 0 && { id: 'group-only', text: N.groupOnly(list(changes.groupOnly)) },
    changes.node.length > 0 && { id: 'node', text: N.node(list(changes.node)) },
    changes.notWhileRunning.length > 0 && { id: 'not-while-running', text: N.notWhileRunning(list(changes.notWhileRunning)) },
    changes.syncMode && { id: 'sync-mode', text: N.replicaAsync },
  ].filter(Boolean);
  const button = 'h-7 px-3 rounded-md border text-12 font-medium border-amber-400/60 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/10';
  return (
    <div data-testid="ha-saved-notice" className="shrink-0 flex items-start gap-3 px-4 py-2 border-b border-amber-300/60 bg-amber-50 dark:bg-amber-500/10 text-13 text-amber-900 dark:text-amber-100">
      <Icon name="info" size="sm" className="mt-0.5 shrink-0" />
      <div className="flex-1 flex flex-col gap-0.5">
        <span className="font-semibold">{N.title}</span>
        {lines.map((l) => <span key={l.id} data-testid={`ha-saved-${l.id}`}>{l.text}</span>)}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {/* Disabled for this release: the HA group restart is not offered. */}
        {/* <button type="button" data-testid="ha-saved-group-restart-btn" className={button} onClick={onGroupRestart}>{CM.haRestart.groupButton}</button> */}
        {onNodeRestart && <button type="button" data-testid="ha-saved-node-restart-btn" className={button} onClick={onNodeRestart}>{N.nodeButton}</button>}
        <button type="button" data-testid="ha-saved-close-btn" aria-label={CM.close} title={CM.close} className="p-1 text-amber-700 dark:text-amber-200" onClick={onClose}>
          <Icon name="close" size="sm" />
        </button>
      </div>
    </div>
  );
}
