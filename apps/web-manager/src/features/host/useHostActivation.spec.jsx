import React, { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { login } = vi.hoisted(() => ({ login: { result: null } }));
vi.mock('../database/databaseCoreSlice', () => ({
  resetDatabaseState: (uid) => ({ type: 'test/resetDb', payload: uid }),
  fetchDatabaseStartInfo: (uid) => ({ type: 'test/startInfo', payload: uid }),
}));
vi.mock('../broker/brokerSlice', () => ({
  resetBrokerState: (uid) => ({ type: 'test/resetBroker', payload: uid }),
  fetchBrokerList: (uid) => ({ type: 'test/brokerList', payload: uid }),
}));
vi.mock('../layout/layoutSlice', () => ({ setActiveMainTab: (id) => ({ type: 'test/tab', payload: id }) }));
// The login stand-in runs `login.result(dispatch)`: it may store what a real
// login stores, then resolves or rejects as the real thunk's unwrap would.
vi.mock('./hostSlice', () => ({
  loginToHostWithSideEffects: () => (dispatch) => ({ unwrap: () => login.result(dispatch) }),
  fetchHostEnv: (uid) => ({ type: 'test/env', payload: uid }),
  openEditHostModal: (payload) => ({ type: 'test/edit', payload }),
  setSelectedHost: (uid) => ({ type: 'test/select', payload: uid }),
}));
vi.mock('../server/monitoringSlice', () => ({ fetchHaHeartbeatOnly: (uid) => ({ type: 'test/hb', payload: uid }) }));

import { useHostActivation } from './useHostActivation';

let container;
let root;
let actions;
let activate;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  actions = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

function Probe() {
  const value = useHostActivation();
  useEffect(() => { activate = value; });
  return null;
}

const render = async (host = {}) => {
  const initial = { authorizedHosts: [], selectedHostUid: null, haInfo: {}, ...host };
  const reducer = (state = { host: initial }, a) => {
    actions.push(a);
    if (a.type === 'test/loggedIn') {
      return { host: { ...state.host, authorizedHosts: [a.payload.uid], haInfo: { [a.payload.uid]: a.payload.haInfo } } };
    }
    if (a.type === 'test/select') return { host: { ...state.host, selectedHostUid: a.payload } };
    return state;
  };
  const store = configureStore({ reducer });
  await act(async () => root.render(<Provider store={store}><Probe /></Provider>));
  return store;
};
const of = (type) => actions.filter((a) => a.type === type);

it('opens Edit Host with the password field open when the saved password is turned down', async () => {
  login.result = () => Promise.reject('Incorrect password');
  await render();
  await act(async () => activate('h1'));
  expect(of('test/edit').map((a) => a.payload)).toEqual([{ hostUid: 'h1', passwordRejected: true }]);
});

it('opens Edit Host with the password kept when the login failed for another reason', async () => {
  login.result = () => Promise.reject('The host did not respond.');
  await render();
  await act(async () => activate('h1'));
  expect(of('test/edit').map((a) => a.payload)).toEqual([{ hostUid: 'h1', passwordRejected: false }]);
});

it('reads the HA heartbeat of an HA host right after logging in to it', async () => {
  // Logged out: no HA role known until the login answers.
  login.result = (dispatch) => {
    dispatch({ type: 'test/loggedIn', payload: { uid: 'h1', haInfo: { isHA: true, currentNodeType: 'master' } } });
    return Promise.resolve('h1');
  };
  await render();
  await act(async () => activate('h1'));
  expect(of('test/hb').map((a) => a.payload)).toEqual(['h1']);
});

it('takes a host connected after the caller got it (a batch login) as connected, without logging in again', async () => {
  login.result = () => Promise.reject(new Error('must not log in'));
  const store = await render({ selectedHostUid: 'h0', authorizedHosts: ['h0'] });
  const held = activate;
  await act(async () => store.dispatch({ type: 'test/loggedIn', payload: { uid: 'h1', haInfo: null } }));
  await act(async () => held('h1', { openDashboard: false }));
  expect(of('test/select').map((a) => a.payload)).toEqual(['h1']);
  expect(of('test/edit')).toEqual([]);
  expect(of('test/tab')).toEqual([]);
});

it('clears the host shown when it is called, not the one shown when the caller got it', async () => {
  login.result = () => Promise.reject(new Error('must not log in'));
  const store = await render({ selectedHostUid: 'h0', authorizedHosts: ['h0', 'h1', 'h2'] });
  const held = activate;
  await act(async () => store.dispatch({ type: 'test/select', payload: 'h1' }));
  await act(async () => held('h2', { openDashboard: false }));
  expect(of('test/resetDb').map((a) => a.payload)).toEqual(['h1']);
  expect(of('test/resetBroker').map((a) => a.payload)).toEqual(['h1']);
});

it('after a login, clears the host shown when the login ended', async () => {
  login.result = (dispatch) => {
    dispatch({ type: 'test/select', payload: 'h1' });
    return Promise.resolve('h2');
  };
  await render({ selectedHostUid: 'h0', authorizedHosts: ['h0', 'h1'] });
  await act(async () => activate('h2'));
  expect(of('test/resetDb').map((a) => a.payload)).toEqual(['h1']);
  expect(of('test/resetBroker').map((a) => a.payload)).toEqual(['h1']);
});

it('switches to a connected host while another host is logging in, and selects the logged-in host after it', async () => {
  let finish;
  login.result = () => new Promise((resolve) => { finish = resolve; });
  await render({ selectedHostUid: 'h0', authorizedHosts: ['h0', 'h1'] });
  await act(async () => activate('h2'));
  await act(async () => activate('h1', { openDashboard: false }));
  expect(of('test/select').map((a) => a.payload)).toEqual(['h1']);
  expect(of('test/resetDb').map((a) => a.payload)).toEqual(['h0']);
  await act(async () => finish('h2'));
  expect(of('test/select').map((a) => a.payload)).toEqual(['h1', 'h2']);
  expect(of('test/resetDb').map((a) => a.payload)).toEqual(['h0', 'h1']);
});

it('does not start a second login while one is running', async () => {
  let calls = 0;
  login.result = () => { calls += 1; return new Promise(() => {}); };
  await render({ selectedHostUid: 'h0', authorizedHosts: ['h0'] });
  await act(async () => activate('h2'));
  await act(async () => activate('h3'));
  expect(calls).toBe(1);
});
