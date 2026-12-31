import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SshNodePager from './SshNodePager';
import HaSubViewTabs from './HaSubViewTabs';
import { CM } from '../../../../constants/cmLabels';

let container;
let root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
const L = CM.haSlavePoc;
const q = (id) => container.querySelector(`[data-testid="${id}"]`);
const node = (id, host, more = {}) => ({ id, ssh: { host, sshPort: '22', osUser: 'cubrid', osPassword: 'pw' }, check: null, accepted: false, ...more });

it('lists the nodes with where each login stands, shows the picked one\'s card, and keeps the entry for all mounted', async () => {
  const nodes = [
    node(1, 'haslave', { accepted: true, check: { result: 'ok', hostkey_sha256: 'SHA256:x' } }),
    node(2, 'harep', { check: { result: 'auth_failed' } }),
    node(3, ''),
  ];
  const onSelect = vi.fn();
  const render = (selected) => act(async () => root.render(
    <Provider store={store}>
      <SshNodePager
        nodes={nodes}
        selected={selected}
        onSelect={onSelect}
        testId="ha-peers"
        bulk={<input data-testid="bulk-input" />}
        renderCard={(n, index) => <div data-testid="card">{n.ssh.host}|{index}</div>}
      />
    </Provider>,
  ));
  await render('bulk');
  expect(q('ha-peers-item-bulk').getAttribute('data-selected')).toBe('true');
  expect(q('ha-peers-item-bulk').textContent).toContain(L.sshPagerBulk);
  expect(q('card')).toBeNull();
  expect(q('ha-peers-item-haslave').getAttribute('data-state')).toBe('confirmed');
  expect(q('ha-peers-item-harep').getAttribute('data-state')).toBe('failed');
  // Without a name, its number.
  expect(q('ha-peers-item-3').getAttribute('data-state')).toBe('todo');
  await act(async () => q('ha-peers-item-harep').click());
  expect(onSelect).toHaveBeenCalledWith(2);
  await render(2);
  expect(q('card').textContent).toBe('harep|1');
  expect(q('ha-peers-item-harep').getAttribute('aria-pressed')).toBe('true');
  // The entry for all stays (what it holds is kept), hidden.
  expect(q('bulk-input').closest('.hidden')).not.toBeNull();
  // No way to take a node off is given: no remove button.
  expect(container.querySelector('[data-testid^="ha-peers-remove-"]')).toBeNull();
});

it('takes a node off the list by the button beside its item, without picking it', async () => {
  const nodes = [node(1, 'haslave'), node(2, '')];
  const onSelect = vi.fn();
  const onRemove = vi.fn();
  await act(async () => root.render(
    <Provider store={store}>
      <SshNodePager nodes={nodes} selected={1} onSelect={onSelect} onRemove={onRemove} testId="ha-new-nodes" renderCard={() => null} />
    </Provider>,
  ));
  expect(q('ha-new-nodes-remove-haslave').getAttribute('aria-label')).toBe(`${L.removeReplica} haslave`);
  // Beside the item, not inside it.
  expect(q('ha-new-nodes-item-2').contains(q('ha-new-nodes-remove-2'))).toBe(false);
  await act(async () => q('ha-new-nodes-remove-2').click());
  expect(onRemove).toHaveBeenCalledWith(nodes[1]);
  expect(onSelect).not.toHaveBeenCalled();
});

it('shows one part at a time with a button per part, the shown one pressed', async () => {
  const onView = vi.fn();
  await act(async () => root.render(
    <Provider store={store}>
      <HaSubViewTabs view="log" onView={onView} views={['steps', 'log']} labels={{ steps: L.jobViewSteps, log: L.jobViewLog }} />
    </Provider>,
  ));
  expect(q('ha-job-views')).not.toBeNull();
  expect(q('ha-job-view-steps').textContent).toBe(L.jobViewSteps);
  expect(q('ha-job-view-log').getAttribute('aria-pressed')).toBe('true');
  expect(q('ha-job-view-steps').getAttribute('data-active')).toBe('false');
  await act(async () => q('ha-job-view-steps').click());
  expect(onView).toHaveBeenCalledWith('steps');
});
