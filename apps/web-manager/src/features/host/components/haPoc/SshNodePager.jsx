import React from 'react';
import { useCM } from '../../../../constants/useCM';
import { isSshConfirmed } from './haPocShared';

// ha_check_ssh results that are not a failure: done, or the key to confirm (the first round).
const NOT_A_PROBLEM = new Set(['ok', 'hostkey_unknown']);

/** Where a node's login stands: confirmed (key accepted, logged in), failed (the last check), or still to do. */
const sshNodeState = (node) => {
  if (isSshConfirmed(node)) return 'confirmed';
  if (node.check?.error || (node.check?.result && !NOT_A_PROBLEM.has(node.check.result))) return 'failed';
  return 'todo';
};

/**
 * Many nodes' logins, one at a time: the list of nodes (each with where its login stands) and the card of the one
 * picked. `nodes`: the ssh nodes (`id`, `ssh.host`); `selected`: the id picked, or 'bulk' for `bulk` (the entry for
 * every node at once, the list's first item, kept mounted so what it holds stays); `renderCard(node, index)`: the
 * picked node's card; `itemKey(node, index)`: its key in the test ids (the node's name by default, its number
 * without one); `itemLabel(node, index)`: its text in the list; `listFooter`: under the list (adding a node). Test ids: the list `${testId}`, each item
 * `${testId}-item-<key>` (data-state, data-selected), the entry for all `${testId}-item-bulk`.
 */
export default function SshNodePager({
  nodes, selected, onSelect, renderCard, bulk, testId, labels, itemKey, itemLabel, listFooter,
}) {
  const L = useCM().haSlavePoc;
  const text = { bulk: L.sshPagerBulk, confirmed: L.sshStateConfirmed, todo: L.sshStateTodo, failed: L.sshStateFailed, ...labels };
  const keyOf = itemKey ?? ((node, index) => node.ssh.host.trim() || String(index + 1));
  const labelOf = itemLabel ?? ((node, index) => node.ssh.host.trim() || String(index + 1));
  const bulkShown = Boolean(bulk) && selected === 'bulk';
  const index = nodes.findIndex((node) => node.id === selected);
  const picked = index >= 0 ? nodes[index] : null;
  const item = (key, isSelected, onClick, body, state) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      aria-pressed={isSelected}
      data-selected={isSelected ? 'true' : 'false'}
      data-state={state}
      data-testid={`${testId}-item-${key}`}
      className={`flex flex-col items-start gap-0.5 px-3 py-2 rounded border text-left text-13 ${
        isSelected ? 'border-amber-500 bg-amber-50 dark:bg-amber-500/10' : 'border-slate-200 dark:border-white/10 hover:border-amber-400'
      }`}
    >
      {body}
    </button>
  );
  const stateStyle = { confirmed: 'text-emerald-600', failed: 'text-rose-500', todo: 'text-slate-500' };
  return (
    <div className="flex gap-4 items-start">
      <div className="flex flex-col gap-2 w-56 shrink-0" data-testid={testId}>
        {bulk && item('bulk', selected === 'bulk', () => onSelect('bulk'), <span className="font-medium">{text.bulk}</span>)}
        {nodes.map((node, i) => {
          const state = sshNodeState(node);
          return item(
            keyOf(node, i),
            node.id === selected,
            () => onSelect(node.id),
            <>
              <span className="font-mono font-medium break-all">{labelOf(node, i)}</span>
              <span className={stateStyle[state]}>{text[state]}</span>
            </>,
            state,
          );
        })}
        {listFooter}
      </div>
      <div className="flex-1 min-w-0">
        {bulk && <div className={bulkShown ? '' : 'hidden'}>{bulk}</div>}
        {!bulkShown && picked && renderCard(picked, index)}
      </div>
    </div>
  );
}
