import React, { act, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useHaRunHint } from './useHaRunHint';

const KEY = 'test-ha-run';
let container;
let root;
// What the hook last returned.
const seen = { hint: null };
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

function Probe({ fetchStatus, onLive }) {
  const hint = useHaRunHint({ key: KEY, running: null, fetchStatus, onLive });
  useEffect(() => { seen.hint = hint; });
  return null;
}
const store = configureStore({ reducer: () => ({ host: { hosts: [{ uid: 'h1' }, { uid: 'h2' }], authorizedHosts: ['h1', 'h2'] } }) });
const render = (props, strict = false) => act(async () => {
  const probe = <Provider store={store}><Probe {...props} /></Provider>;
  root.render(strict ? <StrictMode>{probe}</StrictMode> : probe);
});

it('asks about the kept run at mounting under StrictMode too, and shows it while it goes on', async () => {
  localStorage.setItem(KEY, JSON.stringify({ h1: 'u1' }));
  const fetchStatus = vi.fn().mockResolvedValue({ job_status: 'running' });
  const onLive = vi.fn();
  await render({ fetchStatus, onLive }, true);
  expect(fetchStatus).toHaveBeenCalledWith('h1', 'u1', Number.MAX_SAFE_INTEGER);
  expect(onLive).toHaveBeenCalledWith({ hostUid: 'h1', uuid: 'u1' });
});

it('asks CMS about a run another tab kept, and drops its run mark when it has ended, without opening it', async () => {
  const fetchStatus = vi.fn().mockResolvedValue({ job_status: 'success' });
  const onLive = vi.fn();
  await render({ fetchStatus, onLive });
  expect(fetchStatus).not.toHaveBeenCalled();

  await act(async () => {
    localStorage.setItem(KEY, JSON.stringify({ h1: 'u2' }));
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
  });
  expect(fetchStatus).toHaveBeenCalledWith('h1', 'u2', Number.MAX_SAFE_INTEGER);
  expect(onLive).not.toHaveBeenCalled();
  expect(seen.hint.pending).toBeNull();
});

it('keeps the run mark of a run another tab kept while CMS says it goes on, without opening it', async () => {
  const fetchStatus = vi.fn().mockResolvedValue({ job_status: 'running' });
  const onLive = vi.fn();
  await render({ fetchStatus, onLive });
  await act(async () => {
    localStorage.setItem(KEY, JSON.stringify({ h1: 'u3' }));
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
  });
  expect(fetchStatus).toHaveBeenCalledTimes(1);
  expect(onLive).not.toHaveBeenCalled();
  expect(seen.hint.pending).toEqual({ hostUid: 'h1', uuid: 'u3' });
});

it('keeps one run per host, and asks about the next host\'s once the first has ended, without opening it', async () => {
  localStorage.setItem(KEY, JSON.stringify({ h1: 'u1', h2: 'u2' }));
  const fetchStatus = vi.fn().mockResolvedValueOnce({ job_status: 'success' }).mockResolvedValue({ job_status: 'running' });
  const onLive = vi.fn();
  await render({ fetchStatus, onLive });
  expect(fetchStatus.mock.calls.map((c) => c.slice(0, 2))).toEqual([['h1', 'u1'], ['h2', 'u2']]);
  expect(onLive).not.toHaveBeenCalled();
  expect(seen.hint.pending).toEqual({ hostUid: 'h2', uuid: 'u2' });
  expect(JSON.parse(localStorage.getItem(KEY))).toEqual({ h2: 'u2' });
});
