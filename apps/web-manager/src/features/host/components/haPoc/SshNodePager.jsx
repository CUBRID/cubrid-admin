import React from 'react';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { useCM } from '../../../../constants/useCM';
import { sshNodeMark, sshNodeState } from './haPocShared';

const TAB = 'relative flex h-11 min-w-0 items-center border-b border-r border-slate-200 dark:border-white/10';
const ON = 'bg-white dark:bg-bk-card';
const LINE = <span className="absolute left-0 right-0 top-0 h-[2px] bg-amber-500" />;
const MARK = { ok: 'bg-emerald-500', error: 'bg-rose-500' };

/**
 * Many nodes' logins, one at a time: the nodes as a line of tabs (each marked once its check ended) and the card of
 * the one picked. `nodes`: the ssh nodes (`id`, `ssh.host`); `selected`: the id picked, or 'bulk' for `bulk` (the
 * entry for every node at once, the tab at the right end, kept mounted so what it holds stays);
 * `renderCard(node, index)`: the picked node's card; `itemKey(node, index)`: its key in the test ids (the node's
 * name by default, its number without one); `itemLabel(node, index)`: its text; `right`: at the line's right end
 * (adding a node); `onRemove(node)`: takes a node off, by the X on its tab (none without it). The tabs go on to a
 * next line when one does not hold them. Test ids: the line `${testId}`, each tab `${testId}-item-<key>`
 * (data-state, data-selected), its X `${testId}-remove-<key>`, the entry for all `${testId}-item-bulk`.
 */
export default function SshNodePager({
  nodes, selected, onSelect, onRemove, renderCard, bulk, testId, labels, itemKey, itemLabel, right,
}) {
  const L = useCM().haSlavePoc;
  const text = { bulk: L.sshPagerBulk, confirmed: L.sshStateConfirmed, todo: L.sshStateTodo, failed: L.sshStateFailed, remove: L.removeReplica, ...labels };
  const keyOf = itemKey ?? ((node, index) => node.ssh.host.trim() || String(index + 1));
  const labelOf = itemLabel ?? ((node, index) => node.ssh.host.trim() || String(index + 1));
  const bulkShown = Boolean(bulk) && selected === 'bulk';
  const index = nodes.findIndex((node) => node.id === selected);
  const picked = index >= 0 ? nodes[index] : null;
  const tone = (on) => (on ? 'text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400');
  const icon = (name, on) => <Icon name={name} size="md" className={on ? 'text-amber-500' : 'text-slate-500 dark:text-slate-400'} />;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-stretch overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-white/5" data-testid={testId}>
        <div className="-mb-px grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(176px,1fr))]">
          {nodes.map((node, i) => {
            const key = keyOf(node, i);
            const on = node.id === selected;
            const state = sshNodeState(node);
            const mark = sshNodeMark(node);
            return (
              <div key={key} className={`${TAB} ${on ? ON : ''}`}>
                {on && LINE}
                <button
                  type="button"
                  onClick={() => onSelect(node.id)}
                  aria-pressed={on}
                  data-selected={on ? 'true' : 'false'}
                  data-state={state}
                  data-testid={`${testId}-item-${key}`}
                  className="flex h-full min-w-0 flex-1 items-center gap-2.5 pl-3.5 pr-2 text-left"
                >
                  <span className="relative flex shrink-0 items-center justify-center">
                    {icon('dns', on)}
                    {mark && <span title={text[state]} className={`absolute -right-1 -top-0.5 h-2 w-2 rounded-full border border-white dark:border-bk-card ${MARK[mark]}`} />}
                  </span>
                  <span className={`truncate font-mono text-14 font-semibold ${tone(on)}`}>{labelOf(node, i)}</span>
                </button>
                {onRemove && (
                  <button
                    type="button"
                    onClick={() => onRemove(node)}
                    title={text.remove}
                    aria-label={`${text.remove} ${labelOf(node, i)}`}
                    data-testid={`${testId}-remove-${key}`}
                    className="mr-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-sm hover:bg-slate-200 dark:hover:bg-white/10"
                  >
                    <Icon name="close" size="14px" weight={400} className="text-slate-600 dark:text-slate-400" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {bulk && (
          <button
            type="button"
            onClick={() => onSelect('bulk')}
            aria-pressed={selected === 'bulk'}
            data-selected={selected === 'bulk' ? 'true' : 'false'}
            data-testid={`${testId}-item-bulk`}
            className={`relative flex shrink-0 items-center gap-2 border-l border-slate-200 px-4 dark:border-white/10 ${selected === 'bulk' ? ON : ''}`}
          >
            {selected === 'bulk' && LINE}
            {icon('done_all', selected === 'bulk')}
            <span className={`text-14 font-semibold ${tone(selected === 'bulk')}`}>{text.bulk}</span>
          </button>
        )}
        {right && <span className="flex shrink-0 items-center border-l border-slate-200 px-1.5 dark:border-white/10">{right}</span>}
      </div>
      {bulk && <div className={bulkShown ? '' : 'hidden'}>{bulk}</div>}
      {!bulkShown && picked && renderCard(picked, index)}
    </div>
  );
}
