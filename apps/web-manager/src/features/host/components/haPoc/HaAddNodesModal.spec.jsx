import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../hostApi', () => ({ hostApi: { haAddNodesStatus: mocks.status } }));
// The wizard itself is tested on its own; here it only reports a run going live and ending.
vi.mock('./HaAddNodesWizard', () => ({
  default: ({ hostUid, onRunChange, resumeUuid }) => (
    <div data-testid="wizard">
      {hostUid}{resumeUuid ? ` resume ${resumeUuid}` : ''}
      <button type="button" onClick={() => onRunChange('r1')}>live</button>
      <button type="button" onClick={() => onRunChange(null)}>ended</button>
      <button type="button" onClick={() => onRunChange(null, { stillRunning: true })}>unwatched</button>
    </div>
  ),
}));
import haAddNodesReducer, { haRunChanged, openHaAddNodes } from '../../haAddNodesSlice';
import { haRunLock } from '../../../../infrastructure/haRunLock';
import { isAnyModalOpen } from '../../../../infrastructure/hooks/useAnyModalOpen';
import HaAddNodesModal, { HA_RUN_HINT_KEY } from './HaAddNodesModal';
import { ToastContext } from '../../../../infrastructure/context/toastContextValue';

let container;
let root;
let store;

const mount = async () => {
  await act(async () => root.render(<Provider store={store}><HaAddNodesModal /></Provider>));
};

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  localStorage.removeItem(HA_RUN_HINT_KEY);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const fixed = { user: () => ({ preferences: { uiLocale: 'en' } }), host: () => ({ hosts: [{ uid: 'h1', alias: 'hamaster' }], authorizedHosts: ['h1'] }) };
  store = configureStore({ reducer: { ...fixed, haAddNodes: haAddNodesReducer } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const modal = () => document.querySelector('[data-testid="ha-add-nodes-modal"]');
const closeButton = () => document.querySelector('[data-testid="ha-add-nodes-modal-close"]');
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const click = (el) => act(async () => el.click());
const pendingBar = () => document.querySelector('[data-testid="ha-add-nodes-pending"]');
const pendingCheck = () => document.querySelector('[data-testid="ha-add-nodes-pending-check"]');
const fixedWith = (authorized) => ({
  user: () => ({ preferences: { uiLocale: 'en' } }),
  host: () => ({ hosts: [{ uid: 'h1', alias: 'hamaster' }], authorizedHosts: authorized() }),
});

it('shows the wizard of the host in a window, which closes while nothing runs', async () => {
  await mount();
  expect(modal()).toBeNull();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  expect(modal().textContent).toContain('Add HA nodes: hamaster');
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1');
  await click(closeButton());
  expect(modal()).toBeNull();
});

it('cannot be closed while its run goes on, and locks changes until it ends', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  expect(store.getState().haAddNodes.running).toEqual({ hostUid: 'h1', uuid: 'r1' });
  expect(JSON.parse(localStorage.getItem(HA_RUN_HINT_KEY))).toEqual({ hostUid: 'h1', uuid: 'r1' });
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r1' });
  expect(closeButton()).toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(modal()).not.toBeNull();

  await click(button('ended'));
  expect(haRunLock()).toBeNull();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
  expect(closeButton()).not.toBeNull();
});

it('is put aside during the run without stopping the wizard, and comes back from the bar or when the run ends', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  expect(button('Minimize')).toBeUndefined();
  await click(button('live'));
  expect(isAnyModalOpen()).toBe(true);

  await click(button('Minimize'));
  const layer = modal().parentElement;
  expect(layer.className).toBe('hidden');
  expect(layer.getAttribute('data-modal-layer')).toBeNull();
  // Still mounted (its polling goes on), not counted as open (the app's polling goes on), still locked.
  expect(document.querySelector('[data-testid="wizard"]')).not.toBeNull();
  expect(isAnyModalOpen()).toBe(false);
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r1' });
  const bar = document.querySelector('[data-testid="ha-add-nodes-bar"]');
  expect(bar.textContent).toContain('HA node add running on hamaster');

  await click(button('Show'));
  expect(modal().parentElement.className).not.toBe('hidden');
  expect(document.querySelector('[data-testid="ha-add-nodes-bar"]')).toBeNull();

  await click(button('Minimize'));
  await click(button('ended'));
  expect(modal().parentElement.className).not.toBe('hidden');
  expect(haRunLock()).toBeNull();
});

it('when the app opens, locks and shows again a run kept in this browser that is still going on', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'r7' }));
  mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'running', phase: 'run' });
  await mount();
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r7', Number.MAX_SAFE_INTEGER);
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r7' });
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r7');
  expect(closeButton()).toBeNull();
});

it('forgets a run kept in this browser that has ended', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'r7' }));
  mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'success', phase: 'done' });
  await mount();
  expect(haRunLock()).toBeNull();
  expect(modal()).toBeNull();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
});

it('drops a kept run CMS no longer has, releases the lock, and tells it once', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'r8' }));
  mocks.status.mockResolvedValue({ uuid: 'r8', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: r8' });
  const toast = { warning: vi.fn() };
  await act(async () => root.render(<ToastContext.Provider value={toast}><Provider store={store}><HaAddNodesModal /></Provider></ToastContext.Provider>));
  expect(haRunLock()).toBeNull();
  expect(pendingBar()).toBeNull();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
  expect(mocks.status).toHaveBeenCalledTimes(1);
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(toast.warning.mock.calls[0][0]).toContain('hamaster');
  // Rendered again (a new toast object): not told again, nor asked.
  await act(async () => root.render(<ToastContext.Provider value={{ warning: toast.warning }}><Provider store={store}><HaAddNodesModal /></Provider></ToastContext.Provider>));
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(mocks.status).toHaveBeenCalledTimes(1);
});

it('picks the run up again with a new wizard when it mounts again while the run goes on (back from another page)', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  await act(async () => root.unmount());
  // Away from the dashboard: the lock stays with the run.
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r1' });
  root = createRoot(container);
  await mount();
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r1');
  expect(store.getState().haAddNodes.session.seq).toBe(2);
  expect(closeButton()).toBeNull();
  // Ended (told directly here): the run kept in the browser is looked at once and found ended.
  mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done' });
  await act(async () => store.dispatch(haRunChanged(null)));
  expect(haRunLock()).toBeNull();
});

it('keeps the lock on stop watching, with a bar that looks again: shown while CMS still runs it, released once it ended', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  await click(button('unwatched'));
  // Not watched, the window can close, but the run is kept and still locks.
  expect(store.getState().haAddNodes.running).toBeNull();
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r1' });
  expect(closeButton()).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(HA_RUN_HINT_KEY))).toEqual({ hostUid: 'h1', uuid: 'r1' });
  expect(mocks.status).not.toHaveBeenCalled();
  expect(pendingBar().textContent).toContain('An HA job on hamaster may still be running');

  mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run' });
  await click(pendingCheck());
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r1', Number.MAX_SAFE_INTEGER);
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r1');
  expect(pendingBar()).toBeNull();

  await click(button('unwatched'));
  mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done' });
  await click(pendingCheck());
  expect(haRunLock()).toBeNull();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
  expect(pendingBar()).toBeNull();
});

it('when the app opens, locks a kept run before its host is connected, and keeps the lock while its state cannot be read', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'r7' }));
    let authorized = [];
    store = configureStore({ reducer: { ...fixedWith(() => authorized), haAddNodes: haAddNodesReducer } });
    await mount();
    // Not connected yet: locked, nothing asked.
    expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r7' });
    expect(mocks.status).not.toHaveBeenCalled();

    mocks.status.mockRejectedValue(new Error('no answer'));
    authorized = ['h1'];
    await act(async () => store.dispatch({ type: 'host/changed' }));
    expect(mocks.status).toHaveBeenCalledTimes(1);
    expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r7' });
    // Asked again after a while, a few times, then only on request.
    for (const ms of [5000, 15000, 30000]) await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    expect(mocks.status).toHaveBeenCalledTimes(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(mocks.status).toHaveBeenCalledTimes(4);
    expect(pendingBar().textContent).toContain('Its state could not be read from CMS.');
    expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r7' });

    mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'running', phase: 'run' });
    await click(pendingCheck());
    expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r7');
  } finally {
    vi.useRealTimers();
  }
});

it('locks while another tab runs one, without opening it here, and releases when that tab forgets it', async () => {
  await mount();
  expect(haRunLock()).toBeNull();
  mocks.status.mockResolvedValue({ job_status: 'running' });
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ hostUid: 'h1', uuid: 'r3' }));
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_RUN_HINT_KEY, newValue: localStorage.getItem(HA_RUN_HINT_KEY) })));
  // CMS is asked (that tab may close before the run ends); a run going on keeps the lock and is not opened here.
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r3', Number.MAX_SAFE_INTEGER);
  expect(haRunLock()).toEqual({ hostUid: 'h1', uuid: 'r3' });
  expect(modal()).toBeNull();
  expect(pendingBar()).not.toBeNull();

  localStorage.removeItem(HA_RUN_HINT_KEY);
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_RUN_HINT_KEY, newValue: null })));
  expect(haRunLock()).toBeNull();
  expect(pendingBar()).toBeNull();
});

it('leaves alone a run kept for a host this user does not have', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ hostUid: 'other', uuid: 'r5' }));
  await mount();
  expect(haRunLock()).toBeNull();
  expect(mocks.status).not.toHaveBeenCalled();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).not.toBeNull();
});
