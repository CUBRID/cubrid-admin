import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../hostApi', () => ({ hostApi: { haRestartStatus: mocks.status } }));
// The panel is tested on its own; here it only reports a run going live and ending.
vi.mock('./HaRestartPanel', () => ({
  default: ({ hostUid, onRunChange, resumeUuid }) => (
    <div data-testid="panel">
      {hostUid}{resumeUuid ? ` resume ${resumeUuid}` : ''}
      <button type="button" onClick={() => onRunChange('a1')}>live</button>
      <button type="button" onClick={() => onRunChange(null)}>ended</button>
    </div>
  ),
}));
import haRestartReducer, { openHaRestart } from '../../haRestartSlice';
import { haRunLock, setHaRunLock } from '../../../../infrastructure/haRunLock';
import HaRestartModal, { HA_RESTART_HINT_KEY } from './HaRestartModal';

let container;
let root;
let store;

const mount = async () => {
  await act(async () => root.render(<Provider store={store}><HaRestartModal /></Provider>));
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  localStorage.removeItem(HA_RESTART_HINT_KEY);
  setHaRunLock(null, 'restart');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const fixed = { user: () => ({ preferences: { uiLocale: 'en' } }), host: () => ({ hosts: [{ uid: 'h1', alias: 'nodeA' }], authorizedHosts: ['h1'] }) };
  store = configureStore({ reducer: { ...fixed, haRestart: haRestartReducer } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const modal = () => document.querySelector('[data-testid="ha-restart-modal"]');
const closeButton = () => document.querySelector('[data-testid="ha-restart-modal-close"]');
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const click = (el) => act(async () => el.click());

it('locks changes while its run goes on, keeps the run in this browser, and can be put aside and brought back', async () => {
  await mount();
  await act(async () => store.dispatch(openHaRestart({ hostUid: 'h1' })));
  expect(modal().textContent).toContain('Restart the whole HA group: nodeA');
  expect(document.querySelector('[data-testid="panel"]').textContent).toBe('h1liveended');
  await click(button('live'));
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a1' });
  expect(JSON.parse(localStorage.getItem(HA_RESTART_HINT_KEY))).toEqual({ hostUid: 'h1', uuid: 'a1' });
  expect(closeButton()).toBeNull();
  await click(button('Minimize'));
  expect(document.querySelector('[data-testid="ha-restart-bar"]').textContent).toContain('HA group restart running on nodeA');
  await click(button('Show'));
  expect(document.querySelector('[data-testid="ha-restart-bar"]')).toBeNull();
  await click(button('ended'));
  expect(haRunLock()).toBeNull();
  expect(localStorage.getItem(HA_RESTART_HINT_KEY)).toBeNull();
  await click(closeButton());
  expect(modal()).toBeNull();
});

it('locks and shows again a run kept in this browser that still goes on, and forgets one that ended', async () => {
  localStorage.setItem(HA_RESTART_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'a7' }));
  mocks.status.mockResolvedValue({ uuid: 'a7', job_status: 'running' });
  await mount();
  expect(mocks.status).toHaveBeenCalledWith('h1', 'a7', Number.MAX_SAFE_INTEGER);
  expect(document.querySelector('[data-testid="panel"]').textContent).toContain('resume a7');
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a7' });

  await act(async () => root.unmount());
  setHaRunLock(null, 'restart');
  root = createRoot(container);
  store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }), host: () => ({ hosts: [{ uid: 'h1', alias: 'nodeA' }], authorizedHosts: ['h1'] }), haRestart: haRestartReducer } });
  mocks.status.mockResolvedValue({ uuid: 'a7', job_status: 'success' });
  await mount();
  expect(modal()).toBeNull();
  expect(localStorage.getItem(HA_RESTART_HINT_KEY)).toBeNull();
});

it('keeps the window of the same host as it is when opened again, and starts anew for another host', async () => {
  await mount();
  await act(async () => store.dispatch(openHaRestart({ hostUid: 'h1' })));
  const seq = store.getState().haRestart.session.seq;
  await act(async () => store.dispatch(openHaRestart({ hostUid: 'h1' })));
  expect(store.getState().haRestart.session).toEqual({ hostUid: 'h1', seq });
  await act(async () => store.dispatch(openHaRestart({ hostUid: 'h2' })));
  expect(store.getState().haRestart.session).toEqual({ hostUid: 'h2', seq: seq + 1 });
});

it('locks while another tab runs a restart, offers it in a bar, and releases when that tab forgets it', async () => {
  await mount();
  mocks.status.mockResolvedValue({ uuid: 'a9', job_status: 'running' });
  localStorage.setItem(HA_RESTART_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'a9' }));
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_RESTART_HINT_KEY, newValue: localStorage.getItem(HA_RESTART_HINT_KEY) })));
  // CMS is asked (that tab may close before the run ends); a run going on keeps the lock and is not opened here.
  expect(mocks.status).toHaveBeenCalledTimes(1);
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a9' });
  expect(modal()).toBeNull();
  await click(document.querySelector('[data-testid="ha-restart-pending-check"]'));
  expect(document.querySelector('[data-testid="panel"]').textContent).toContain('resume a9');
  localStorage.removeItem(HA_RESTART_HINT_KEY);
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_RESTART_HINT_KEY, newValue: null })));
  // Watched here now: its own polling says when it ends.
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'a9' });
});
