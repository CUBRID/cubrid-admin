import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
// ended: the job the wizard's stand-in reports as ended.
const mocks = vi.hoisted(() => ({ status: vi.fn(), ended: null }));
vi.mock('../../hostApi', () => ({ hostApi: { haAddNodesStatus: mocks.status } }));
// The wizard itself is tested on its own; here it only reports a run going live and ending, and names a kept job it is given.
vi.mock('./HaAddNodesWizard', () => ({
  default: ({ hostUid, onRunChange, onStartingRun, resumeUuid, savedJob, buttonRow }) => (
    <div data-testid="wizard" data-button-row={buttonRow?.getAttribute('data-testid') ?? ''}>
      {hostUid}{resumeUuid ? ` resume ${resumeUuid}` : ''}{savedJob ? ` kept ${savedJob.uuid} ${savedJob.job_status}` : ''}
      <button type="button" onClick={() => onRunChange('r1')}>live</button>
      <button type="button" onClick={() => onRunChange(null, { ended: mocks.ended })}>ended</button>
      <button type="button" onClick={() => onRunChange(null, { stillRunning: true })}>unwatched</button>
      <button type="button" onClick={() => onStartingRun(true)}>starting</button>
      <button type="button" onClick={() => onStartingRun(false)}>answered</button>
    </div>
  ),
}));
import haAddNodesReducer, { haRunChanged, openHaAddNodes } from '../../haAddNodesSlice';
import { isAnyModalOpen } from '../../../../infrastructure/hooks/useAnyModalOpen';
import HaAddNodesModal, { HA_RESULT_KEY, HA_RUN_HINT_KEY, RESULT_LOG_KEPT } from './HaAddNodesModal';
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
  localStorage.removeItem(HA_RESULT_KEY);
  mocks.ended = { uuid: 'r1', action: 'run', job_status: 'success', phase: 'done', steps: [], log: '', offset: 0 };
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
const resultBar = (uid = 'h1') => document.querySelector(`[data-testid="ha-add-nodes-result-${uid}"]`);
const keptResults = () => JSON.parse(localStorage.getItem(HA_RESULT_KEY));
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

it('cannot be closed while a run\'s start is on its way', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('starting'));
  expect(closeButton()).toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(modal()).not.toBeNull();
  await click(button('answered'));
  await click(closeButton());
  expect(modal()).toBeNull();
});

it('cannot be closed while its run goes on, and keeps the run in this browser until it ends, beside another host\'s', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ other: 'r5' }));
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  expect(store.getState().haAddNodes.running).toEqual({ hostUid: 'h1', uuid: 'r1' });
  expect(JSON.parse(localStorage.getItem(HA_RUN_HINT_KEY))).toEqual({ other: 'r5', h1: 'r1' });
  expect(closeButton()).toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(modal()).not.toBeNull();

  await click(button('ended'));
  expect(store.getState().haAddNodes.running).toBeNull();
  expect(JSON.parse(localStorage.getItem(HA_RUN_HINT_KEY))).toEqual({ other: 'r5' });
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
  // Still mounted (its polling goes on), not counted as open (the app's polling goes on).
  expect(document.querySelector('[data-testid="wizard"]')).not.toBeNull();
  expect(isAnyModalOpen()).toBe(false);
  const bar = document.querySelector('[data-testid="ha-add-nodes-bar"]');
  expect(bar.textContent).toContain('HA node add running on hamaster.Show');

  await click(button('Show'));
  expect(modal().parentElement.className).not.toBe('hidden');
  expect(document.querySelector('[data-testid="ha-add-nodes-bar"]')).toBeNull();

  await click(button('Minimize'));
  await click(button('ended'));
  expect(modal().parentElement.className).not.toBe('hidden');
  expect(store.getState().haAddNodes.running).toBeNull();
});

it('when the app opens, shows again a run kept in this browser that is still going on', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ h1: 'r7' }));
  mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'running', phase: 'run' });
  await mount();
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r7', Number.MAX_SAFE_INTEGER);
  expect(store.getState().haAddNodes.running).toEqual({ hostUid: 'h1', uuid: 'r7' });
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r7');
  expect(closeButton()).toBeNull();
});

it('forgets a run kept in this browser that has ended', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ h1: 'r7' }));
  mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'success', phase: 'done' });
  await mount();
  expect(pendingBar()).toBeNull();
  expect(modal()).toBeNull();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
  // Its end is kept as it was read (no log), and told.
  expect(keptResults()).toEqual({ h1: { uuid: 'r7', job_status: 'success', phase: 'done', log: '' } });
  expect(resultBar().textContent).toContain('Last HA job on hamaster: success');
});

it('keeps a job as it ended, the last one per host, and tells it by a bar that shows it again until it is cleared', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  mocks.ended = { uuid: 'r1', action: 'run', job_status: 'fail', phase: 'done', error: 'ssh_failed', steps: [{ no: 1, state: 'failed' }], log: `${'a'.repeat(RESULT_LOG_KEPT)}the end`, offset: RESULT_LOG_KEPT + 7, output: 'the end' };
  await click(button('ended'));
  // Its window still shows it: no bar yet.
  expect(resultBar()).toBeNull();
  // Kept: CMS's state and the end of its log, nothing else.
  const kept = keptResults().h1;
  expect(kept).toMatchObject({ uuid: 'r1', job_status: 'fail', error: 'ssh_failed', steps: [{ no: 1, state: 'failed' }] });
  expect(kept.log).toHaveLength(RESULT_LOG_KEPT);
  expect(kept.log.endsWith('the end')).toBe(true);
  expect(kept).not.toHaveProperty('output');
  await click(closeButton());
  expect(resultBar().textContent).toContain('Last HA job on hamaster: fail');

  // Shown again from what was kept, in a window that closes; nothing is asked of CMS.
  await click(document.querySelector('[data-testid="ha-add-nodes-result-h1-show"]'));
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 kept r1 fail');
  expect(resultBar()).toBeNull();
  expect(mocks.status).not.toHaveBeenCalled();
  await click(closeButton());

  // The next end takes its place; one CMS no longer has does not, nor does a plan.
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  expect(keptResults().h1.uuid).toBe('r1');
  mocks.ended = { uuid: 'r2', action: 'rollback', job_status: 'rolled_back', phase: 'done', steps: [], log: '' };
  await click(button('ended'));
  await click(button('live'));
  mocks.ended = { uuid: 'r3', job_status: 'gone', phase: 'done', error: 'no_such_job' };
  await click(button('ended'));
  await click(button('live'));
  mocks.ended = { uuid: 'p1', action: 'plan', job_status: 'success', phase: 'done' };
  await click(button('ended'));
  await click(closeButton());
  expect(resultBar().textContent).toContain('Last HA job on hamaster: rolled_back');

  // Cleared by the user: only what this browser kept.
  await click(document.querySelector('[data-testid="ha-add-nodes-result-h1-clear"]'));
  expect(resultBar()).toBeNull();
  expect(keptResults()).toEqual({});
});

it('drops a kept run CMS no longer has, and tells it once', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ h1: 'r8' }));
  mocks.status.mockResolvedValue({ uuid: 'r8', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: r8' });
  const toast = { warning: vi.fn() };
  await act(async () => root.render(<ToastContext.Provider value={toast}><Provider store={store}><HaAddNodesModal /></Provider></ToastContext.Provider>));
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
  // Away from the dashboard: the store still has the run.
  expect(store.getState().haAddNodes.running).toEqual({ hostUid: 'h1', uuid: 'r1' });
  root = createRoot(container);
  await mount();
  expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r1');
  expect(store.getState().haAddNodes.session.seq).toBe(2);
  expect(closeButton()).toBeNull();
  // Ended (told directly here): the run kept in the browser is looked at once and found ended.
  mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done' });
  await act(async () => store.dispatch(haRunChanged(null)));
  expect(pendingBar()).toBeNull();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
});

it('keeps the run on stop watching, with a bar that looks again: shown while CMS still runs it, dropped once it ended', async () => {
  await mount();
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await click(button('live'));
  await click(button('unwatched'));
  // Not watched, the window can close, but the run is kept.
  expect(store.getState().haAddNodes.running).toBeNull();
  expect(closeButton()).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(HA_RUN_HINT_KEY))).toEqual({ h1: 'r1' });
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
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).toBeNull();
  expect(pendingBar()).toBeNull();
});

it('when the app opens, tells of a kept run before its host is connected, and keeps it while its state cannot be read', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ h1: 'r7' }));
    let authorized = [];
    store = configureStore({ reducer: { ...fixedWith(() => authorized), haAddNodes: haAddNodesReducer } });
    await mount();
    // Not connected yet: told by the bar, nothing asked.
    expect(pendingBar().textContent).toContain('An HA job on hamaster may still be running.');
    expect(mocks.status).not.toHaveBeenCalled();

    mocks.status.mockRejectedValue(new Error('no answer'));
    authorized = ['h1'];
    await act(async () => store.dispatch({ type: 'host/changed' }));
    expect(mocks.status).toHaveBeenCalledTimes(1);
    expect(pendingBar()).not.toBeNull();
    // Asked again after a while, a few times, then only on request.
    for (const ms of [5000, 15000, 30000]) await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    expect(mocks.status).toHaveBeenCalledTimes(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(mocks.status).toHaveBeenCalledTimes(4);
    expect(pendingBar().textContent).toContain('Its state could not be read from CMS.');
    expect(JSON.parse(localStorage.getItem(HA_RUN_HINT_KEY))).toEqual({ h1: 'r7' });

    mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'running', phase: 'run' });
    await click(pendingCheck());
    expect(document.querySelector('[data-testid="wizard"]').textContent).toContain('h1 resume r7');
  } finally {
    vi.useRealTimers();
  }
});

it('tells of a run another tab runs, without opening it here, until that tab forgets it', async () => {
  localStorage.setItem(HA_RESULT_KEY, JSON.stringify({ h1: { uuid: 'r0', job_status: 'success', log: '' } }));
  await mount();
  expect(pendingBar()).toBeNull();
  expect(resultBar()).not.toBeNull();
  mocks.status.mockResolvedValue({ job_status: 'running' });
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ h1: 'r3' }));
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_RUN_HINT_KEY, newValue: localStorage.getItem(HA_RUN_HINT_KEY) })));
  // CMS is asked (that tab may close before the run ends); a run going on stays kept and is not opened here.
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r3', Number.MAX_SAFE_INTEGER);
  expect(modal()).toBeNull();
  expect(pendingBar()).not.toBeNull();
  // A run that may go on comes before the last end.
  expect(resultBar()).toBeNull();

  localStorage.removeItem(HA_RUN_HINT_KEY);
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: HA_RUN_HINT_KEY, newValue: null })));
  expect(pendingBar()).toBeNull();
  expect(resultBar()).not.toBeNull();
});

it('leaves alone a run, and an end, kept for a host this user does not have', async () => {
  localStorage.setItem(HA_RUN_HINT_KEY, JSON.stringify({ other: 'r5' }));
  localStorage.setItem(HA_RESULT_KEY, JSON.stringify({ other: { uuid: 'r4', job_status: 'success', log: '' } }));
  await mount();
  expect(pendingBar()).toBeNull();
  expect(resultBar('other')).toBeNull();
  expect(mocks.status).not.toHaveBeenCalled();
  expect(localStorage.getItem(HA_RUN_HINT_KEY)).not.toBeNull();
});

it('gives the wizard the window\'s bottom row to put its buttons in', async () => {
  await act(async () => store.dispatch(openHaAddNodes('h1')));
  await mount();
  const rowEl = document.querySelector('[data-testid="ha-add-nodes-buttons"]');
  expect(modal().contains(rowEl)).toBe(true);
  expect(document.querySelector('[data-testid="wizard"]').contains(rowEl)).toBe(false);
  expect(document.querySelector('[data-testid="wizard"]').getAttribute('data-button-row')).toBe('ha-add-nodes-buttons');
});
