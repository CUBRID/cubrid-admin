import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../hostApi', () => ({ hostApi: { haApplyConfigStatus: mocks.status } }));
// The panel is tested on its own; here it only reports a run going live and ending.
vi.mock('./HaApplyConfigPanel', () => ({
  default: ({ hostUid, saves = [], onRunChange, resumeUuid }) => (
    <div data-testid="panel">
      {hostUid} {saves.map((s) => s.file).join(',')}{saves.length ? ` saved ${saves.length}` : ''}{resumeUuid ? ` resume ${resumeUuid}` : ''}
      <button type="button" onClick={() => onRunChange('a1')}>live</button>
      <button type="button" onClick={() => onRunChange(null)}>ended</button>
    </div>
  ),
}));
import haApplyConfigReducer, { openHaApplyConfig } from '../../haApplyConfigSlice';
import { haRunLock, setHaRunLock } from '../../../../infrastructure/haRunLock';
import HaApplyConfigModal, { HA_APPLY_HINT_KEY } from './HaApplyConfigModal';

let container;
let root;
let store;

const mount = async () => {
  await act(async () => root.render(<Provider store={store}><HaApplyConfigModal /></Provider>));
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  localStorage.removeItem(HA_APPLY_HINT_KEY);
  setHaRunLock(null, 'applyConfig');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const fixed = { user: () => ({ preferences: { uiLocale: 'en' } }), host: () => ({ hosts: [{ uid: 'h1', alias: 'nodeA' }], authorizedHosts: ['h1'] }) };
  store = configureStore({ reducer: { ...fixed, haApplyConfig: haApplyConfigReducer } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const modal = () => document.querySelector('[data-testid="ha-apply-config-modal"]');
const closeButton = () => document.querySelector('[data-testid="ha-apply-config-modal-close"]');
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const click = (el) => act(async () => el.click());

it('locks changes while its run goes on, keeps the run in this browser, and can be put aside and brought back', async () => {
  await mount();
  await act(async () => store.dispatch(openHaApplyConfig({ hostUid: 'h1', file: 'cubrid_ha.conf', saved: true })));
  expect(modal().textContent).toContain('Apply HA settings: nodeA');
  expect(document.querySelector('[data-testid="panel"]').textContent).toContain('h1 cubrid_ha.conf saved');
  await click(button('live'));
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a1' });
  expect(JSON.parse(localStorage.getItem(HA_APPLY_HINT_KEY))).toEqual({ hostUid: 'h1', uuid: 'a1' });
  expect(closeButton()).toBeNull();
  await click(button('Minimize'));
  expect(document.querySelector('[data-testid="ha-apply-config-bar"]').textContent).toContain('HA settings apply running on nodeA');
  await click(button('Show'));
  expect(document.querySelector('[data-testid="ha-apply-config-bar"]')).toBeNull();
  await click(button('ended'));
  expect(haRunLock()).toBeNull();
  expect(localStorage.getItem(HA_APPLY_HINT_KEY)).toBeNull();
  await click(closeButton());
  expect(modal()).toBeNull();
});

it('locks and shows again a run kept in this browser that still goes on, and forgets one that ended', async () => {
  localStorage.setItem(HA_APPLY_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'a7' }));
  mocks.status.mockResolvedValue({ uuid: 'a7', job_status: 'running' });
  await mount();
  expect(mocks.status).toHaveBeenCalledWith('h1', 'a7', Number.MAX_SAFE_INTEGER);
  expect(document.querySelector('[data-testid="panel"]').textContent).toContain('resume a7');
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a7' });

  await act(async () => root.unmount());
  setHaRunLock(null, 'applyConfig');
  root = createRoot(container);
  store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }), host: () => ({ hosts: [{ uid: 'h1', alias: 'nodeA' }], authorizedHosts: ['h1'] }), haApplyConfig: haApplyConfigReducer } });
  mocks.status.mockResolvedValue({ uuid: 'a7', job_status: 'success' });
  await mount();
  expect(modal()).toBeNull();
  expect(localStorage.getItem(HA_APPLY_HINT_KEY)).toBeNull();
});

it('takes another save on the host of the open window into it (the panel stays), and starts anew for another host', async () => {
  await mount();
  await act(async () => store.dispatch(openHaApplyConfig({ hostUid: 'h1', file: 'cubrid_ha.conf', saved: true, before: 'a', after: 'b' })));
  const seq = store.getState().haApplyConfig.session.seq;
  await act(async () => store.dispatch(openHaApplyConfig({ hostUid: 'h1', file: 'databases.txt', saved: true, before: 'c', after: 'd' })));
  expect(store.getState().haApplyConfig.session).toMatchObject({ seq, saves: [{ file: 'cubrid_ha.conf' }, { file: 'databases.txt' }] });
  expect(document.querySelector('[data-testid="panel"]').textContent).toContain('cubrid_ha.conf,databases.txt saved 2');
  await act(async () => store.dispatch(openHaApplyConfig({ hostUid: 'h2', file: 'cubrid_ha.conf', saved: true })));
  expect(store.getState().haApplyConfig.session).toMatchObject({ hostUid: 'h2', seq: seq + 1, saves: [{ file: 'cubrid_ha.conf' }] });
});

it('locks while another tab runs an apply, offers it in a bar, and releases when that tab forgets it', async () => {
  await mount();
  localStorage.setItem(HA_APPLY_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'a9' }));
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_APPLY_HINT_KEY, newValue: localStorage.getItem(HA_APPLY_HINT_KEY) })));
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a9' });
  expect(modal()).toBeNull();
  expect(mocks.status).not.toHaveBeenCalled();
  mocks.status.mockResolvedValue({ uuid: 'a9', job_status: 'running' });
  await click(document.querySelector('[data-testid="ha-apply-config-pending-check"]'));
  expect(document.querySelector('[data-testid="panel"]').textContent).toContain('resume a9');
  localStorage.removeItem(HA_APPLY_HINT_KEY);
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_APPLY_HINT_KEY, newValue: null })));
  // Watched here now: its own polling says when it ends.
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a9' });
});
