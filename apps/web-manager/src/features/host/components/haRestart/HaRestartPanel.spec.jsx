import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ heartbeat: vi.fn(), check: vi.fn(), start: vi.fn(), status: vi.fn(), cancel: vi.fn(), rollback: vi.fn(), jobs: vi.fn(), held: vi.fn(), addJobs: vi.fn() }));
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../../../server/monitoringApi', () => ({ monitoringApi: { getHaHeartbeatList: mocks.heartbeat } }));
vi.mock('../../hostApi', () => ({
  hostApi: {
    haAddNodesCheck: mocks.check, haRestartStart: mocks.start, haRestartStatus: mocks.status,
    haRestartCancel: mocks.cancel, haRestartRollback: mocks.rollback, haRestartJobs: mocks.jobs,
    haHeldJobs: mocks.held, haAddNodesJobs: mocks.addJobs,
  },
}));
import HaRestartPanel from './HaRestartPanel';
import { checkRowsOf } from './planCheckRows';
import { CM_KO } from '../../../../constants/cmLabels.ko';

let container;
let root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.jobs.mockResolvedValue([]);
  mocks.addJobs.mockResolvedValue([]);
  // A CMS without action jobs by default: the list comes from NCA's records.
  mocks.held.mockRejectedValue(new Error('unknown action'));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const fixedStore = () => {
  const fixed = { user: { preferences: { uiLocale: 'en' } }, host: { hosts: [{ uid: 'h1', alias: 'nodeA', address: '10.0.0.1', port: 8001 }] } };
  return configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])) });
};
const render = (props = {}) => act(async () => {
  root.render(<Provider store={fixedStore()}><HaRestartPanel hostUid="h1" {...props} /></Provider>);
});
const click = (el) => act(async () => el.click());
const type = (input, value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const q = (id) => container.querySelector(`[data-testid="${id}"]`);
const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);
const box = (id) => container.querySelector(`input[data-testid="${id}"], [data-testid="${id}"] input`);
const labelled = (label, nth = 0) => document.getElementById([...container.querySelectorAll('label[for]')].filter((l) => l.textContent.trim().startsWith(label))[nth].htmlFor);
// From the logins to the check step.
const next = () => click(q('ha-restart-next'));
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(1100); });
const okCheck = async (_h, body) => ({ result: body.hostKeyFingerprint ? 'ok' : 'hostkey_unknown', hostkey_sha256: `SHA256:${body.host}`, remote_hostname: body.host });
const beat = {
  currentnode: 'nodeA',
  currentnodestate: 'master',
  hanodelist: [{ node: [{ hostname: 'nodeA', state: 'master' }, { hostname: 'nodeB', state: 'slave' }] }],
};
// `field`: the node's inputs among those of the window (the tools for every node come first when there are two nodes or more).
const confirmPeer = async (nth = 0, field = nth) => {
  await type(labelled('OS user', field), 'cubrid');
  await type(labelled('OS password', field), 'pw');
  await click([...container.querySelectorAll('button')].filter((b) => b.textContent === 'Check connection')[nth]);
  // The key offered after the check (a node's own box goes once its key is accepted).
  await click([...container.querySelectorAll('input[type=checkbox]')].find((i) => !i.checked && i.closest('label')?.textContent.includes('server\'s key')));
};
const nodeB = { host: 'nodeB', sshPort: 22, osUser: 'cubrid', osPassword: 'pw', hostKeyFingerprint: 'SHA256:nodeB' };
// CMS's check of each node (node_checks: code ok when nothing was found), the nodes given failing ones.
const nodeChecks = (...rows) => ['nodeA', 'nodeB'].map((node) => rows.find((r) => r.node === node) ?? { node, code: 'ok', message: '', action: '' });
const versionFail = { node: 'nodeB', code: 'version_mismatch', message: 'nodeB runs 11.4.1', action: 'Install the same CUBRID version on every node' };
const portsBlocked = { node: 'nodeB', path: 'ports', reason: 'port_blocked', detail: 'nodeA -> nodeB UDP 59901 (nothing arrived); nodeB -> nodeA TCP 1523 (refused)' };

it('checks every node, blocks the run on a failed item but not on a warning, then runs the full restart once agreed', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    const onRunChange = vi.fn();
    await render({ onRunChange });
    // The steps: the logins first, and the check only once every node is logged in to.
    expect(button('Check')).toBeUndefined();
    expect(q('ha-restart-next').disabled).toBe(true);
    await confirmPeer();
    expect(q('ha-restart-next').disabled).toBe(false);

    // A failed check: CMS refuses the plan; the table says where and what to do, and nothing can run.
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'version_mismatch', message: '1 node failed', steps: [], output: '',
      node_checks: nodeChecks(versionFail), preflight_failures: [portsBlocked], plan: { confirm_required: ['confirm_full_restart'] } });
    await next();
    await click(button('Check'));
    expect(mocks.start.mock.calls[0][1]).toEqual({ action: 'plan', existingNodes: [nodeB], autoRollback: false });
    await poll();
    expect(q('ha-restart-plan-failed').textContent).toContain('The check failed: The CUBRID version differs from this host\'s: 1 node failed');
    expect(q('ha-restart-check-nodeB-node').textContent)
      .toBe('nodeBLogin and node checkFailedThe CUBRID version differs from this host\'snodeB runs 11.4.1Install the same CUBRID version on every node');
    expect(q('ha-restart-check-nodeB-node').querySelectorAll('td')[2].className).toContain('text-rose-600');
    // A blocked port: one line per port.
    expect([...q('ha-restart-check-nodeB-preflight').querySelectorAll('td')[3].querySelectorAll('span')].map((x) => x.textContent))
      .toEqual(['ports: ports blocked', 'nodeA -> nodeB UDP 59901 (nothing arrived)', 'nodeB -> nodeA TCP 1523 (refused)']);
    expect(q('ha-restart-check-nodeA-node').textContent).toBe('nodeALogin and node checkOK');
    // The rows of a node stay together, in CMS's order of the nodes.
    expect([...q('ha-restart-checks').querySelectorAll('tbody tr')].map((tr) => tr.firstChild.textContent)).toEqual(['nodeA', 'nodeB', 'nodeB']);
    expect(q('ha-restart-agreements')).toBeNull();
    expect(button('Restart').disabled).toBe(true);

    // Fixed: every node passes; the full stop of the group is still to agree to, in the order of the plan.
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '',
      node_checks: nodeChecks(), preflight_failures: [], plan: { confirm_required: ['confirm_full_restart'] } });
    await click(button('Check again'));
    await poll();
    expect(q('ha-restart-plan-failed')).toBeNull();
    expect(q('ha-restart-check-nodeB-node').textContent).toContain('OK');
    expect(q('ha-restart-stop-order').textContent).toBe('Stop order: nodeB (Slave) → nodeA (Master)');
    expect(q('ha-restart-start-order').textContent).toBe('Start order: nodeA (Master) → nodeB (Slave)');
    expect(q('ha-restart-order').textContent).toContain('nodeA (the old Master) starts first; the other nodes start once it is active.');
    expect(button('Restart').disabled).toBe(true);
    await click(box('ha-restart-full-restart-confirm'));
    expect(button('Restart').disabled).toBe(false);
    // Off at first: on a failure or cancel the run starts again the nodes it stopped.
    expect(box('ha-restart-auto-rollback').checked).toBe(false);
    await click(box('ha-restart-auto-rollback'));

    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done', output: '',
      steps: ['full_stop', 'full_start_master', 'full_wait_master', 'full_start_existing', 'full_rest', 'nodes_seen', 'verify'].map((id, i) => ({ no: i + 1, id, title: `CMS ${id}`, state: 'done' })),
      replication_checks: [{ node: 'nodeB', db_name: 'hadb', replication_verified: true, basis: 'applied_lsa', target_lsa: '9|0', master_eof_lsa: '9|0', copied_append_lsa: '9|0', applied_final_lsa: '9|0', copy_delay_pages: '0', apply_delay_pages: '0', message: '' }] });
    await click(button('Restart'));
    expect(mocks.start.mock.calls[2][1]).toEqual({ action: 'run', existingNodes: [nodeB], autoRollback: true, confirmFullRestart: true });
    // Only the run locks (the check changes nothing), until it ends.
    expect(onRunChange.mock.calls.map((c) => c[0])).toEqual(['r1']);
    // While it goes on: the progress step (steps, log, cancel), no way back to the steps before.
    expect(q('ha-restart-progress').querySelector('h3').textContent).toBe('Progress');
    expect(q('ha-job-steps')).not.toBeNull();
    expect(q('ha-job-log')).not.toBeNull();
    expect(q('ha-job-cancel')).not.toBeNull();
    expect(q('ha-restart-prev')).toBeNull();
    expect(q('ha-restart-view-result')).toBeNull();
    await poll();
    expect(onRunChange).toHaveBeenLastCalledWith(null, undefined);
    // Ended: the result step, without the steps and the log.
    expect(q('ha-restart-progress').querySelector('h3').textContent).toBe('Result');
    expect(q('ha-job-repl-check-nodeB-hadb').textContent).toBe('nodeBhadbVerifiedThe applied position reached the target9|09|09|09|000');
    expect(q('ha-job-steps')).toBeNull();
    expect(q('ha-job-log')).toBeNull();
    expect(q('ha-job-cancel')).toBeNull();
    // Its progress can be looked at again: the full restart's phases, each step under CMS's title (no English titles of ours).
    await click(q('ha-restart-view-progress'));
    expect(q('ha-restart-progress').querySelector('h3').textContent).toBe('Progress');
    expect([...container.querySelectorAll('[data-testid^="ha-job-full-phase-"]')].map((p) => `${p.dataset.testid.replace('ha-job-full-phase-', '')}:${p.dataset.state}`))
      .toEqual(['stop:done', 'masterStart:done', 'waitActive:done', 'restStart:done']);
    expect(q('ha-job-steps').textContent).toContain('CMS nodes_seen');
    expect(q('ha-job-undo')).toBeNull();
    await click(q('ha-restart-view-result'));
    expect(q('ha-restart-progress').querySelector('h3').textContent).toBe('Result');
    expect(mocks.status.mock.calls.at(-1)[1]).toBe('r1');
  } finally {
    vi.useRealTimers();
  }
});

it('goes back to the logins from the check, and the check made with the logins before no longer counts', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render();
    await confirmPeer();
    await next();
    // The check step: no logins, no way on before a check passed.
    expect(labelled.bind(null, 'OS user')).toThrow();
    expect(q('ha-restart-next')).toBeNull();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      node_checks: nodeChecks(), preflight_failures: [], plan: { confirm_required: ['confirm_full_restart'] } });
    await click(button('Check'));
    // While the check goes on there is no way back.
    expect(q('ha-restart-prev').disabled).toBe(true);
    await poll();
    expect(q('ha-restart-prev').disabled).toBe(false);
    await click(box('ha-restart-full-restart-confirm'));
    expect(button('Restart').disabled).toBe(false);

    await click(q('ha-restart-prev'));
    // The logins are as they were left (the password too), and the check is asked again.
    expect(labelled('OS password').value).toBe('pw');
    expect(q('ha-restart-next').disabled).toBe(false);
    await next();
    expect(q('ha-restart-checks')).toBeNull();
    expect(q('ha-restart-agreements')).toBeNull();
    expect(button('Check')).not.toBeUndefined();
    expect(button('Restart').disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('goes from the result to the progress when an undo starts, locked again, and back to the result when it ends', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    const onRunChange = vi.fn();
    await render({ onRunChange });
    await confirmPeer();
    await next();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      node_checks: nodeChecks(), preflight_failures: [], plan: { confirm_required: ['confirm_full_restart'] } });
    await click(button('Check'));
    await poll();
    await click(box('ha-restart-full-restart-confirm'));
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'run', job_status: 'fail', phase: 'done', error: 'command_failed', lock_held: true, steps: [], output: 'run log' });
    await click(button('Restart'));
    await poll();
    const title = () => q('ha-restart-progress').querySelector('h3').textContent;
    expect(title()).toBe('Result');
    expect(onRunChange).toHaveBeenLastCalledWith(null, undefined);

    // An undo refused: still the result.
    mocks.rollback.mockResolvedValueOnce({ refused: true, error: 'busy', message: 'another job holds the group' });
    await click(q('ha-job-undo'));
    expect(title()).toBe('Result');

    // An undo started: the progress of the undo, and the run is told going on again.
    mocks.rollback.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'rollback', job_status: 'running', phase: 'rollback', steps: [], output: '' });
    await click(q('ha-job-undo'));
    expect(title()).toBe('Undo progress');
    expect(onRunChange).toHaveBeenLastCalledWith('r1', undefined);
    expect(q('ha-restart-view-result')).toBeNull();
    expect(q('ha-job-undo')).toBeNull();

    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'rollback', job_status: 'rolled_back', phase: 'done', steps: [], output: '' });
    await poll();
    expect(title()).toBe('Result');
    expect(onRunChange).toHaveBeenLastCalledWith(null, undefined);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a run it stopped watching on its progress, not shown as a result', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.jobs.mockResolvedValue([]);
    mocks.status.mockRejectedValue(new Error('no such job: r9'));
    const onRunChange = vi.fn();
    await render({ resumeUuid: 'r9', onRunChange });
    for (let i = 0; i < 4; i += 1) await poll();
    const notice = q('ha-job-poll-failing');
    await click([...notice.querySelectorAll('button')].find((b) => b.textContent === 'Stop watching'));
    await click(q('ha-job-stop-yes'));
    expect(onRunChange).toHaveBeenLastCalledWith(null, { stillRunning: true });
    expect(q('ha-job-not-watched')).not.toBeNull();
    expect(q('ha-restart-progress').querySelector('h3').textContent).toBe('Progress');
    expect(q('ha-restart-view-result')).toBeNull();
    expect(q('ha-job-undo')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('names every step of a restart run in Korean', () => {
  for (const id of ['full_stop', 'full_start_master', 'full_wait_master', 'full_start_existing', 'full_rest', 'nodes_seen', 'verify']) {
    expect(CM_KO.haSlavePoc.stepTitles[id]).toEqual(expect.any(String));
  }
  for (const id of ['node', 'preflight']) expect(CM_KO.haRestart.checkNames[id]).toEqual(expect.any(String));
  // The steps of the window.
  expect([CM_KO.haRestart.loginsTitle, CM_KO.haRestart.stepCheck, CM_KO.haAddSlave.stepProgress, CM_KO.haAddSlave.stepResult])
    .toEqual(['다른 노드 로그인', '확인·동의', '진행', '결과']);
});

it('reads the checks of every node and what was tried and failed, the rows of a node together', () => {
  const rows = checkRowsOf({
    node_checks: [null, 'x', { node: 'n1', code: 'ok' }, { node: 'n2', code: 'auth_failed', message: 'm', action: 'a' }, { node: 'n3' }],
    preflight_failures: [{ node: 'n1', path: '/b', reason: 'no_room', detail: 'd' }],
  });
  expect(rows).toEqual([
    { node: 'n1', check: 'node', result: 'ok', code: 'ok', message: undefined, action: undefined },
    { node: 'n1', check: 'preflight', result: 'fail', reason: 'no_room', path: '/b', detail: 'd' },
    { node: 'n2', check: 'node', result: 'fail', code: 'auth_failed', message: 'm', action: 'a' },
  ]);
  expect(checkRowsOf({})).toEqual([]);
});

it('stops Replica, Slave and Master in that order and starts the old Master first, with the stale locks to agree to', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue({
      // This host's role from its own row (no currentnodestate here).
      currentnode: 'nodeA',
      hanodelist: [{ node: [{ hostname: 'nodeA', state: 'master' }, { hostname: 'nodeB', state: 'slave' }, { hostname: 'nodeC', state: 'replica' }] }],
    });
    mocks.check.mockImplementation(okCheck);
    await render();
    await confirmPeer(0, 1);
    await confirmPeer(1, 2);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      node_checks: [{ node: 'nodeA', code: 'ok' }],
      plan: { confirm_required: ['confirm_full_restart', 'clear_stale_locks'], stale_locks: [{ node: 'nodeA', holder_host: 'nodeZ', uuid: 'x1', job: 'restart', status: 'success' }] } });
    await next();
    await click(button('Check'));
    await poll();
    expect(q('ha-restart-check-nodeA-node')).not.toBeNull();
    expect(q('ha-restart-stop-order').textContent).toBe('Stop order: nodeC (Replica) → nodeB (Slave) → nodeA (Master)');
    expect(q('ha-restart-start-order').textContent).toBe('Start order: nodeA (Master) → nodeB (Slave), nodeC (Replica)');
    expect(q('ha-plan-stale-lock-nodeA').textContent).toContain('HA restart');
    await click(box('ha-restart-full-restart-confirm'));
    expect(button('Restart').disabled).toBe(true);
    await click(box('ha-plan-stale-locks-confirm'));
    expect(button('Restart').disabled).toBe(false);
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', steps: [], output: '' });
    await click(button('Restart'));
    expect(mocks.start.mock.calls.at(-1)[1]).toEqual({
      action: 'run', existingNodes: [nodeB, { ...nodeB, host: 'nodeC', hostKeyFingerprint: 'SHA256:nodeC' }],
      autoRollback: false, confirmFullRestart: true, clearStaleLocks: true,
    });
  } finally {
    vi.useRealTimers();
  }
});

it('shows the stop and start order of the plan, not the roles the window read when it opened', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    // The window read nodeA as the Master; the master changed before the check (the plan has nodeB).
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render();
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', node_checks: nodeChecks(), plan: {
      confirm_required: ['confirm_full_restart'], master_host: 'nodeB',
      full_restart: { stop_order: ['nodeA', 'nodeB'], start_order: ['nodeB', 'nodeA'], nodes: [{ host: 'nodeA', role: 'slave' }, { host: 'nodeB', role: 'master' }] },
    } });
    await next();
    await click(button('Check'));
    await poll();
    expect(q('ha-restart-stop-order').textContent).toBe('Stop order: nodeA (Slave) → nodeB (Master)');
    expect(q('ha-restart-start-order').textContent).toBe('Start order: nodeB (Master) → nodeA (Slave)');
    expect(q('ha-restart-order').textContent).toContain('nodeB (the old Master) starts first');
  } finally {
    vi.useRealTimers();
  }
});

it('takes a lost host\'s group lock over only with its own agreement', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render();
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', node_checks: nodeChecks(), plan: {
      confirm_required: ['confirm_full_restart', 'take_over_lost_owner'], stale_locks: [{ node: 'nodeB', holder_host: 'nodeZ', uuid: 'x1', job: 'add_nodes', status: 'owner_unreachable' }],
    } });
    await next();
    await click(button('Check'));
    await poll();
    expect(q('ha-plan-stale-lock-nodeB').textContent).toContain('Owner host not answering');
    expect(q('ha-plan-stale-locks-confirm')).toBeNull();
    await click(box('ha-restart-full-restart-confirm'));
    expect(button('Restart').disabled).toBe(true);
    await click(box('ha-plan-lost-owner-confirm'));
    expect(button('Restart').disabled).toBe(false);
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', steps: [], output: '' });
    await click(button('Restart'));
    expect(mocks.start.mock.calls.at(-1)[1]).toEqual({ action: 'run', existingNodes: [nodeB], autoRollback: false, confirmFullRestart: true, takeOverLostOwner: true });
  } finally {
    vi.useRealTimers();
  }
});

it('says the host is not in an HA group', async () => {
  mocks.heartbeat.mockResolvedValue({ currentnode: '', hanodelist: [] });
  await render();
  expect(q('ha-restart-not-ha').textContent).toBe('This host is not in an HA group.');
});

it('shows at once a run found going on when the app opened, with its nodes from this host\'s list for an undo', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'running', phase: 'run', step_no: 2, step_count: 7, steps: [], output: '', waiting_for: 'ha_start', waiting_node: 'nodeA', waiting_sec: 120 });
  mocks.jobs.mockResolvedValue([{ uuid: 'r9', newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] }]);
  const onRunChange = vi.fn();
  await render({ resumeUuid: 'r9', onRunChange });
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r9', Number.MAX_SAFE_INTEGER);
  expect(q('ha-restart-progress').textContent).toContain('Step 2 / 7');
  expect(q('ha-restart-progress').textContent).toContain('Waiting for HA to start on nodeA (2 min so far)');
  expect(onRunChange).not.toHaveBeenCalled();

  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'success', phase: 'done', steps: [], output: '' });
  await act(async () => root.unmount());
  root = createRoot(container);
  await render({ resumeUuid: 'r9', onRunChange });
  expect(onRunChange).toHaveBeenCalledWith(null);
});

it('lists the nodes whose account or paths differ when the check refuses them, and names a busy group', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render();
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'node_env_mismatch', message: 'nodeB: $HOME differs', steps: [], output: '',
      plan: { env_mismatch: [{ host: 'nodeB', key: '$HOME', value: '/home/b', local_value: '/home/cubrid' }] } });
    await next();
    await click(button('Check'));
    await poll();
    const failed = q('ha-restart-plan-failed').textContent;
    expect(failed).toContain('A node\'s account or paths differ from this host');
    expect(failed).not.toContain('$HOME differs');
    expect(q('ha-restart-env-mismatch-nodeB').textContent).toBe('nodeB$HOME/home/b/home/cubrid');
    expect(q('ha-restart-checks')).toBeNull();

    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'fail', phase: 'done', error: 'busy', message: 'another job holds the lock', steps: [], output: '' });
    await click(button('Check again'));
    await poll();
    expect(container.querySelector('[data-testid="ha-restart-plan-failed"] span').textContent).toBe('The check failed: Another HA job is running on this group: another job holds the lock');
    // Without lock_owner (an older CMS): the box says so, with no job to open.
    expect(q('ha-restart-plan-busy-open')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('lists this host\'s restart runs left stopped, including a stalled full restart, and opens one to undo', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  const record = { uuid: 'a5', action: 'run', startedAt: '2026-12-11T01:00:00Z', newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] };
  mocks.jobs.mockResolvedValue([record, { ...record, uuid: 'a4' }]);
  mocks.status.mockImplementation(async (_h, uuid) => (uuid === 'a5'
    ? { uuid, action: 'run', job_status: 'fail', error: 'master_start_stalled', phase: 'done', steps: [], output: 'stalled log' }
    : { uuid, job_status: 'success', phase: 'done', steps: [] }));
  await render();
  const row = q('ha-restart-unfinished-a5');
  expect(row.textContent).toContain('nodeB');
  expect(row.textContent).toContain('The old master did not become active');
  expect(q('ha-restart-unfinished-a4')).toBeNull();
  await click([...row.querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  // A stopped run opens on its result; its log is in the progress.
  expect(q('ha-restart-progress').querySelector('h3').textContent).toBe('Result');
  expect(q('ha-restart-progress').textContent).not.toContain('stalled log');
  await click(q('ha-restart-view-progress'));
  expect(q('ha-restart-progress').textContent).toContain('stalled log');
  await click(q('ha-restart-view-result'));
  expect(q('ha-job-stalled').textContent).toContain('the undo starts the group again from the old Master.');
  expect(q('ha-job-stalled-undo')).not.toBeNull();
});

it('shows a resumed restart run CMS no longer has as such, releases it, and leaves such runs out of the list once told', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: r9' });
  const onRunChange = vi.fn();
  await render({ resumeUuid: 'r9', onRunChange });
  expect(q('ha-job-gone')).not.toBeNull();
  expect(onRunChange).toHaveBeenLastCalledWith(null);
  expect(mocks.status).toHaveBeenCalledTimes(1);

  await act(async () => root.unmount());
  root = createRoot(container);
  mocks.status.mockClear();
  const record = { uuid: 'a5', action: 'run', startedAt: 't', newNodes: [], existingNodes: [] };
  mocks.jobs.mockResolvedValue([record, { ...record, uuid: 'a4', gone: 't2' }]);
  mocks.status.mockResolvedValue({ uuid: 'a5', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: a5' });
  await render();
  expect(mocks.status).toHaveBeenCalledTimes(1);
  expect(mocks.status.mock.calls[0][1]).toBe('a5');
  expect(q('ha-restart-unfinished-a5')).toBeNull();
  expect(q('ha-restart-unfinished-gone').textContent).toContain('1 job(s) no longer in CMS');
});

it('shows the job that holds the group when the check is refused as busy', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render();
  await confirmPeer();
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'held', lock_owner: { hostUid: 'h1', uuid: 'n1', job: 'add_nodes', status: 'running' } });
  await next();
  await click(button('Check'));
  expect(q('ha-restart-busy-owner').textContent).toBe('HA node add · nodeA · running');
  expect(q('ha-restart-busy-open')).not.toBeNull();
});

it('shows why CMS refused the check before the node logins, with CMS\'s fix', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render();
  await confirmPeer();
  mocks.start.mockResolvedValueOnce({ refused: true, error: 'script_unsafe', message: 'ha_watch.sh: group-writable (chmod g-w)', error_action: 'Fix the owner' });
  await next();
  await click(button('Check'));
  expect(q('ha-restart-start-refused').textContent)
    .toBe('Cause: This host\'s job script folder permissions are not safeTo do: Fix the ownerDetail: ha_watch.sh: group-writable (chmod g-w)');
  expect(q('ha-restart-start').disabled).toBe(true);
});

it('shows the nodes that could not be logged in to, and nothing started', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render();
  await confirmPeer();
  mocks.start.mockResolvedValueOnce({ login_failed: true, error: 'login_failed', node_checks: [{ node: 'nodeB', code: 'auth_failed', message: 'nodeB: password refused' }] });
  await next();
  await click(button('Check'));
  expect(q('ha-restart-login-failed').textContent).toContain('nodeB');
  expect(q('ha-restart-checks')).toBeNull();
  expect(q('ha-restart-start').disabled).toBe(true);
});

it('keeps the nodes that could not be logged in to on the logins step, until the next check', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render();
  await confirmPeer();
  mocks.start.mockResolvedValueOnce({ login_failed: true, error: 'login_failed', node_checks: [{ node: 'nodeB', code: 'auth_failed', message: 'nodeB: password refused' }] });
  await next();
  await click(button('Check'));
  // Back at the logins, where they are fixed: still told which node.
  await click(q('ha-restart-prev'));
  expect(labelled('OS user')).not.toBeNull();
  expect(q('ha-restart-login-failed').textContent).toContain('nodeB');
  // The next check asks anew.
  await next();
  expect(q('ha-restart-login-failed').textContent).toContain('nodeB');
  mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
  await click(button('Check'));
  expect(q('ha-restart-login-failed')).toBeNull();
});

it('lists the jobs CMS says hold the HA lock, a restart here and a node add in its own window', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  const record = { uuid: 'a5', action: 'run', startedAt: '2026-12-11T01:00:00Z', newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] };
  mocks.jobs.mockResolvedValue([record]);
  mocks.addJobs.mockResolvedValue([{ uuid: 'n1', action: 'run', startedAt: '2026-12-11T00:00:00Z', newNodes: [{ role: 'slave', host: 'ns1' }], existingNodes: [] }]);
  mocks.held.mockResolvedValue({ jobs: [
    { uuid: 'a5', job: 'restart', job_status: 'interrupted', started_at: 1765414800 },
    { uuid: 'n1', job: 'add_nodes', job_status: 'rollback_blocked', started_at: 1765414000 },
  ], group_lock: {}, lock: '' });
  await render();
  const row = (uuid) => q(`ha-restart-unfinished-${uuid}`);
  expect(row('a5').textContent).toContain('nodeB');
  expect(row('a5').textContent).toContain('HA restart');
  expect(row('n1').textContent).toContain('HA node add');
  expect(row('n1').textContent).toContain('ns1');
  // The node add opens in its own window (this user's host h1 holds it).
  expect(row('n1').querySelector('button').disabled).toBe(false);
  expect(q('ha-restart-group-lock')).toBeNull();
  mocks.status.mockResolvedValue({ uuid: 'a5', action: 'run', job_status: 'interrupted', phase: 'done', steps: [], output: 'log a5' });
  await click([...row('a5').querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  expect(mocks.status).toHaveBeenCalledWith('h1', 'a5', 0);
  expect(q('ha-job-undo')).not.toBeNull();
  await click(q('ha-restart-view-progress'));
  expect(q('ha-restart-progress').textContent).toContain('log a5');
  expect(q('ha-job-undo')).toBeNull();
});

it('shows CMS\'s failure to list its held jobs (jobs folder unreadable) instead of an empty list', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.held.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: 'cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied' } } }));
  await render();
  expect(q('ha-restart-held-error').textContent)
    .toBe('Cannot read CMS\'s list of HA jobs: cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied');
  mocks.held.mockResolvedValue({ jobs: [], lock: '' });
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(q('ha-restart-held-error')).toBeNull();
});

it('lists this host\'s restart runs whose lock was forced off in the last day, and opens their result', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  const now = Date.now();
  const rec = (uuid) => ({ uuid, action: 'run', startedAt: new Date(now - 3600000).toISOString(), newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] });
  mocks.jobs.mockResolvedValue([rec('a7'), rec('a8')]);
  mocks.held.mockResolvedValue({ jobs: [], lock: '' });
  const states = {
    a7: { uuid: 'a7', action: 'run', job_status: 'force_unlocked', force_unlocked_from: 'rollback_blocked', force_unlocked_at: Math.floor(now / 1000) - 60, phase: 'done', steps: [], output: 'log a7' },
    a8: { uuid: 'a8', action: 'run', job_status: 'success', phase: 'done', steps: [], output: '' },
  };
  mocks.status.mockImplementation(async (_h, uuid) => states[uuid]);
  await render();
  const row = (uuid) => q(`ha-restart-recent-ended-${uuid}`);
  expect(q('ha-restart-recent-ended').textContent).toContain('Recently ended HA group restarts');
  expect(row('a7').textContent).toContain('nodeB');
  expect(row('a8')).toBeNull();
  await click([...row('a7').querySelectorAll('button')].find((b) => b.textContent === 'See the result'));
  expect(q('ha-job-force-unlocked').textContent).toContain('was: rollback_blocked');
  expect(q('ha-job-undo')).toBeNull();
  await click(q('ha-restart-view-progress'));
  expect(q('ha-restart-progress').textContent).toContain('log a7');
});

it('asks to check again when the check\'s answer came late, without looking for it', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render();
  await confirmPeer();
  mocks.held.mockClear();
  mocks.start.mockRejectedValueOnce(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }));
  await next();
  await click(button('Check'));
  expect(container.textContent).toContain('No answer in time: check again');
  expect(q('ha-restart-start-late')).toBeNull();
  expect(mocks.held).not.toHaveBeenCalled();
  expect(button('Check').disabled).toBe(false);
});

it('finds a run whose start answer came late in CMS\'s list of HA jobs (a restart run, not a node add) and shows it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    const onRunChange = vi.fn();
    await render({ onRunChange });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', node_checks: nodeChecks(), plan: { confirm_required: ['confirm_full_restart'] } });
    await next();
    await click(button('Check'));
    await poll();
    await click(box('ha-restart-full-restart-confirm'));
    mocks.held.mockResolvedValue({ jobs: [
      { uuid: 'n1', job: 'add_nodes', action: 'run', job_status: 'running' },
      { uuid: 'r7', job: 'restart', action: 'run', job_status: 'running' },
    ] });
    mocks.status.mockResolvedValue({ uuid: 'r7', job_status: 'running', steps: [], output: '' });
    mocks.start.mockRejectedValueOnce(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }));
    await click(button('Restart'));
    expect(q('ha-restart-progress')).not.toBeNull();
    expect(onRunChange.mock.calls.map((c) => c[0])).toEqual(['r7']);
  } finally {
    vi.useRealTimers();
  }
});

it('says the HA jobs list failure with CMS\'s text alone, and NCA\'s records failing', async () => {
  mocks.heartbeat.mockReturnValue(new Promise(() => {}));
  const note = 'cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied';
  mocks.held.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: `CMS 작업이 실패했습니다. (${note})`, data: { cmsNote: note } } } }));
  mocks.jobs.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: 'storage unreadable' } } }));
  await render();
  expect(q('ha-restart-held-error').textContent).toBe(`Cannot read CMS's list of HA jobs: ${note}`);
  expect(q('ha-restart-records-error').textContent).toBe('Cannot read the job records NCA keeps for this host: storage unreadable');
});
