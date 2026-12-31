import React from 'react';
import { Icon } from '../../../components/ds/foundation/Icon';
import { useCM } from '../../../constants/useCM';

const HA_SAME_LIST_KEYS = ['ha_node_list', 'ha_replica_list'];

/** The title that holds for every changed key: all by a reload, all by a restart, or neither (each line says its own). */
function titleOf(changes, N) {
  const restart = [...changes.group, ...changes.groupOnly, ...changes.node];
  // Not to be changed while the group runs, and no restart named for it either.
  const neither = changes.notWhileRunning.some((key) => !restart.includes(key));
  if (neither || (changes.reload.length > 0 && restart.length > 0)) return N.titleByKey;
  return changes.reload.length > 0 ? N.titleReload : N.titleRestart;
}

/**
 * After a save of HA settings: which changed keys take effect how
 * (nothing is restarted by the save). `changes` from haSaveChanges.
 */
export default function HaSavedNotice({ changes, onClose }) {
  const CM = useCM();
  const N = CM.haSaved;
  if (!changes) return null;
  const list = (keys) => keys.join(', ');
  // The node and replica lists must be the same on every node; the other reloaded keys need not be.
  const sameList = changes.reload.filter((key) => HA_SAME_LIST_KEYS.includes(key));
  const reload = changes.reload.filter((key) => !HA_SAME_LIST_KEYS.includes(key));
  const lines = [
    sameList.length > 0 && { id: 'reload-same-all', text: N.reloadSameAll(list(sameList)) },
    reload.length > 0 && { id: 'reload', text: N.reload(list(reload)) },
    changes.group.length > 0 && { id: 'group', text: N.group(list(changes.group)) },
    changes.groupOnly.length > 0 && { id: 'group-only', text: N.groupOnly(list(changes.groupOnly)) },
    changes.node.length > 0 && { id: 'node', text: N.node(list(changes.node)) },
    changes.notWhileRunning.length > 0 && { id: 'not-while-running', text: N.notWhileRunning(list(changes.notWhileRunning)) },
    changes.syncMode && { id: 'sync-mode', text: N.replicaAsync },
  ].filter(Boolean);
  return (
    <div data-testid="ha-saved-notice" className="shrink-0 flex items-start gap-3 px-4 py-2 border-b border-amber-300/60 bg-amber-50 dark:bg-amber-500/10 text-13 text-amber-900 dark:text-amber-100">
      <Icon name="info" size="sm" className="mt-0.5 shrink-0" />
      <div className="flex-1 flex flex-col gap-0.5">
        <span className="font-semibold" data-testid="ha-saved-title">{titleOf(changes, N)}</span>
        {lines.map((l) => <span key={l.id} data-testid={`ha-saved-${l.id}`}>{l.text}</span>)}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button type="button" data-testid="ha-saved-close-btn" aria-label={CM.close} title={CM.close} className="p-1 text-amber-700 dark:text-amber-200" onClick={onClose}>
          <Icon name="close" size="sm" />
        </button>
      </div>
    </div>
  );
}
