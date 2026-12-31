import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ restart: vi.fn(), heartbeat: vi.fn() }));
vi.mock('../../../database/databaseApi', () => ({ databaseApi: { restartHaNode: mocks.restart } }));
vi.mock('../../../server/monitoringApi', () => ({ monitoringApi: { getHaHeartbeatList: mocks.heartbeat } }));
vi.mock('../../hostSlice', () => ({ refreshHaInfo: (hostUid) => ({ type: 'refreshHaInfo', payload: hostUid }) }));
vi.mock('../../../database/databaseCoreSlice', () => ({ fetchDatabaseStartInfo: (hostUid) => ({ type: 'startInfo', payload: hostUid }) }));
import haRestartReducer, { openHaNodeRestart } from '../../haRestartSlice';
import { CM } from '../../../../constants/cmLabels';
import { CM_KO } from '../../../../constants/cmLabels.ko';
import HaNodeRestartModal from './HaNodeRestartModal';
import { nodeRoleOf } from './nodeRole';

const N = CM.haNodeRestart;
const STEP = 'HA databases (heartbeat)';
const ok = { succeeded: [STEP], failed: [], skipped: [] };
let container;
let root;
let store;

const hb = (role) => ({ currentnode: 'nodeA', currentnodestate: 'x', hanodelist: [{ node: [{ hostname: 'nodeA', state: role }, { hostname: 'nodeB', state: 'slave' }] }] });
const q = (id) => document.querySelector(`[data-testid="${id}"]`);
const click = (el) => act(async () => el.click());
const open = async () => {
  await act(async () => root.render(<Provider store={store}><HaNodeRestartModal /></Provider>));
  await act(async () => store.dispatch(openHaNodeRestart({ hostUid: 'h1' })));
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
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

it('reads the role of the node from its own entry, else the current node state', () => {
  expect(nodeRoleOf(hb('Master'))).toBe('master');
  expect(nodeRoleOf({ currentnode: 'z', currentnodestate: 'slave', hanodelist: [] })).toBe('slave');
  expect(nodeRoleOf({})).toBeNull();
});

it('on a Slave: restarts without asking about a failover and says the role before and after', async () => {
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValue({ role: 'slave', stop: ok, start: ok, roleAfter: 'slave' });
  await open();
  expect(q('ha-node-restart-role').textContent).toBe(N.role('Slave'));
  expect(q('ha-node-restart-failover')).toBeNull();
  await click(q('ha-node-restart-run'));
  expect(mocks.restart).toHaveBeenCalledWith('h1', false);
  expect(q('ha-node-restart-done').textContent).toBe(N.done('Slave', 'Slave'));
});

it.each([['master', N.masterWarn], [null, N.unknownWarn], ['to-be-master', N.otherWarn('to-be-master')]])('role %s: the failover must be agreed before the restart', async (role, warn) => {
  if (role) mocks.heartbeat.mockResolvedValue(hb(role));
  else mocks.heartbeat.mockRejectedValue(new Error('down'));
  mocks.restart.mockResolvedValue({ role: role ?? 'unknown', stop: ok, start: ok, roleAfter: 'slave' });
  await open();
  expect(q('ha-node-restart-failover').textContent).toContain(warn);
  expect(q('ha-node-restart-run').disabled).toBe(true);
  await click(q('ha-node-restart-agree'));
  await click(q('ha-node-restart-run'));
  expect(mocks.restart).toHaveBeenCalledWith('h1', true);
  expect(q('ha-node-restart-done')).not.toBeNull();
  expect(q('ha-node-restart-role').textContent).toBe(N.role('Slave'));
});

it('asks for the agreement when the node became the Master after the window opened', async () => {
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValueOnce({ refused: 'MASTER_NOT_AGREED', role: 'master' });
  await open();
  await click(q('ha-node-restart-run'));
  expect(q('ha-node-restart-failover').textContent).toContain(N.nowMaster);
  expect(q('ha-node-restart-run').disabled).toBe(true);
});

it('says when the start was not sent because HA databases still ran, and shows the step errors', async () => {
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValue({
    role: 'slave', stopNotFinished: 'running', start: null, roleAfter: null,
    stop: { succeeded: [], failed: [{ dbname: STEP, error: 'hadb1 still running' }], skipped: [] },
  });
  await open();
  await click(q('ha-node-restart-run'));
  expect(q('ha-node-restart-stop-not-finished').textContent).toBe(N.stopNotFinished);
  expect(q('ha-node-restart-problems').textContent).toContain(`${N.step.stop}: hadb1 still running`);
  expect(q('ha-node-restart-done')).toBeNull();
});

it('words a failed step in the screen language, not the server sentence', async () => {
  const fixed = { user: () => ({ preferences: { uiLocale: 'ko' } }), host: () => ({ hosts: [{ uid: 'h1', alias: 'nodeA' }], authorizedHosts: ['h1'] }) };
  store = configureStore({ reducer: { ...fixed, haRestart: haRestartReducer } });
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValue({
    role: 'slave', start: null, roleAfter: 'slave',
    stop: { succeeded: [], failed: [{ dbname: STEP, code: 'HA_STILL_RUNNING_AFTER_STOP', type: '/errors/database/ha_still_running_after_stop', error: 'Still running after the HA stop: hadb1', dbnames: ['hadb1'] }], skipped: [] },
  });
  await open();
  await click(q('ha-node-restart-run'));
  expect(q('ha-node-restart-problems').textContent).toContain(`${CM_KO.haNodeRestart.step.stop}: HA 중지 후에도 실행 중: hadb1`);
  expect(q('ha-node-restart-problems').textContent).not.toContain('Still running');
});

it('says when the host is not an HA node', async () => {
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValue({ refused: 'NOT_HA_NODE', role: 'slave' });
  await open();
  await click(q('ha-node-restart-run'));
  expect(q('ha-node-restart-not-ha').textContent).toBe(N.notHaNode);
  expect(q('ha-node-restart-run').disabled).toBe(true);
});

it('says the stop could not be checked, not that the databases still ran, when the running list could not be read', async () => {
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValue({ role: 'slave', stop: ok, start: null, stopNotFinished: 'unknown', roleAfter: null });
  await open();
  await click(q('ha-node-restart-run'));
  expect(q('ha-node-restart-stop-not-finished').textContent).toBe(N.stopNotChecked);
  expect(q('ha-node-restart-done')).toBeNull();
});

it.each([['unknown', N.unknownWarn], ['to-be-slave', N.otherWarn('to-be-slave')]])('refused with the role %s: asks for the agreement without calling the node the Master', async (role, warn) => {
  mocks.heartbeat.mockResolvedValue(hb('slave'));
  mocks.restart.mockResolvedValueOnce({ refused: 'MASTER_NOT_AGREED', role });
  await open();
  await click(q('ha-node-restart-run'));
  expect(q('ha-node-restart-failover').textContent).toContain(warn);
  expect(q('ha-node-restart-failover').textContent).not.toContain(N.nowMaster);
  expect(q('ha-node-restart-run').disabled).toBe(true);
});
