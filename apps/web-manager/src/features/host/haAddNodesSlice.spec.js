import { expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
vi.mock('./hostApi', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, hostApi: { ...actual.hostApi, disconnectHost: vi.fn(() => Promise.resolve({})), deleteHost: vi.fn(() => Promise.resolve({ host_groups: {} })) } };
});

import { hostActions } from '../../api/apiClient';
import { store } from '../../app/store';
import { disconnectHosts } from './disconnectHosts';
import { hostApi } from './hostApi';
import { deleteHost, forgetHostSession } from './hostSlice';
import reducer, { closeHaAddNodes, haRunChanged, minimizeHaAddNodes, openHaAddNodes } from './haAddNodesSlice';

const start = reducer(undefined, { type: '@@init' });

it('opens a new wizard per opening, and closes it', () => {
  const a = reducer(start, openHaAddNodes('h1'));
  expect(a.session).toEqual({ hostUid: 'h1', seq: 1 });
  const b = reducer(reducer(a, closeHaAddNodes()), openHaAddNodes('h1'));
  expect(b.session).toEqual({ hostUid: 'h1', seq: 2 });
});

it('keeps the window of a run open, and opens it again rather than another host', () => {
  let s = reducer(start, openHaAddNodes('h1'));
  s = reducer(s, haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  expect(s.running).toEqual({ hostUid: 'h1', uuid: 'r1' });
  s = reducer(s, closeHaAddNodes());
  expect(s.session).toEqual({ hostUid: 'h1', seq: 1 });
  s = reducer(s, openHaAddNodes('h2'));
  expect(s.session).toEqual({ hostUid: 'h1', seq: 1 });
  s = reducer(s, haRunChanged(null));
  expect(s.running).toBeNull();
  s = reducer(s, closeHaAddNodes());
  expect(s.session).toBeNull();
});

it('puts only a running window aside, and shows it again when opened or when the run ends', () => {
  let s = reducer(reducer(start, openHaAddNodes('h1')), minimizeHaAddNodes());
  expect(s.minimized).toBe(false);
  s = reducer(s, haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  s = reducer(s, minimizeHaAddNodes());
  expect(s.minimized).toBe(true);
  expect(reducer(s, openHaAddNodes('h2'))).toMatchObject({ minimized: false, session: { hostUid: 'h1', seq: 1 } });
  expect(reducer(s, haRunChanged(null)).minimized).toBe(false);
});

it('drops the window and the run of a host the user disconnects, and only of that host', () => {
  let s = reducer(reducer(start, openHaAddNodes('h1')), haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  s = reducer(s, minimizeHaAddNodes());
  expect(reducer(s, forgetHostSession.pending('req', 'h2'))).toBe(s);
  expect(reducer(s, forgetHostSession.pending('req', 'h1'))).toMatchObject({ session: null, running: null, minimized: false, seq: 1 });
});

it('drops the window and the run of a host that is deleted, and only of that host', () => {
  let s = reducer(reducer(start, openHaAddNodes('h1')), haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  s = reducer(s, minimizeHaAddNodes());
  expect(reducer(s, deleteHost.fulfilled({ hostUid: 'h2', hostGroups: {} }, 'req', 'h2'))).toBe(s);
  expect(reducer(s, deleteHost.fulfilled({ hostUid: 'h1', hostGroups: {} }, 'req', 'h1'))).toMatchObject({ session: null, running: null, minimized: false, seq: 1 });
  // A delete that failed leaves it.
  expect(reducer(s, deleteHost.rejected(null, 'req', 'h1', 'refused'))).toBe(s);
});

it("keeps the window and the run when the host's expired session is revoked to log in again", () => {
  let s = reducer(reducer(start, openHaAddNodes('h1')), haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  s = reducer(s, minimizeHaAddNodes());
  expect(reducer(s, hostActions.revokeHostLogin('h1'))).toBe(s);
});

// The app's own store, the action the expired-session path of apiClient dispatches, and the host menu's Disconnect.
it('in the app, an expired session leaves the wizard as it is and a Disconnect drops only that host\'s', () => {
  store.dispatch(openHaAddNodes('h1'));
  store.dispatch(haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  store.dispatch(minimizeHaAddNodes());
  const wizard = store.getState().haAddNodes;
  expect(wizard).toMatchObject({ session: { hostUid: 'h1' }, running: { hostUid: 'h1', uuid: 'r1' }, minimized: true });

  store.dispatch(hostActions.revokeHostLogin('h1'));
  expect(store.getState().haAddNodes).toBe(wizard);

  disconnectHosts(store.dispatch, ['h2'], null);
  expect(hostApi.disconnectHost).toHaveBeenLastCalledWith('h2');
  expect(store.getState().haAddNodes).toBe(wizard);

  disconnectHosts(store.dispatch, ['h1'], null);
  expect(hostApi.disconnectHost).toHaveBeenLastCalledWith('h1');
  expect(store.getState().haAddNodes).toMatchObject({ session: null, running: null, minimized: false });
});

it('in the app, deleting a host drops only that host\'s wizard', async () => {
  store.dispatch(openHaAddNodes('h1'));
  store.dispatch(haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  store.dispatch(minimizeHaAddNodes());
  const wizard = store.getState().haAddNodes;
  expect(wizard).toMatchObject({ session: { hostUid: 'h1' }, running: { hostUid: 'h1', uuid: 'r1' }, minimized: true });

  await store.dispatch(deleteHost('h2'));
  expect(hostApi.deleteHost).toHaveBeenLastCalledWith('h2');
  expect(store.getState().haAddNodes).toBe(wizard);

  await store.dispatch(deleteHost('h1'));
  expect(hostApi.deleteHost).toHaveBeenLastCalledWith('h1');
  expect(store.getState().haAddNodes).toMatchObject({ session: null, running: null, minimized: false });
});
