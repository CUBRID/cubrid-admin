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
    haAddNodesCheck: mocks.check, haApplyConfigStart: mocks.start, haApplyConfigStatus: mocks.status,
    haApplyConfigCancel: mocks.cancel, haApplyConfigRollback: mocks.rollback, haApplyConfigJobs: mocks.jobs,
    haHeldJobs: mocks.held, haAddNodesJobs: mocks.addJobs,
  },
}));
import HaApplyConfigPanel from './HaApplyConfigPanel';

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

// One save of cubrid_ha.conf (saved, before, after), as the window gives it (saves).
const element = ({ saved = false, before: b = '', after: a = '', saves, ...props } = {}) => (
  <HaApplyConfigPanel hostUid="h1" saves={saves ?? (saved ? [{ file: 'cubrid_ha.conf', before: b, after: a }] : [])} {...props} />
);
const fixedStore = () => {
  const fixed = { user: { preferences: { uiLocale: 'en' } }, host: { hosts: [{ uid: 'h1', alias: 'nodeA', address: '10.0.0.1', port: 8001 }] } };
  return configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])) });
};
let store;
const render = (props) => act(async () => {
  store = fixedStore();
  root.render(<Provider store={store}>{element(props)}</Provider>);
});
const rerender = (props) => act(async () => root.render(<Provider store={store}>{element(props)}</Provider>));
const click = (el) => act(async () => el.click());
const type = (input, value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);
const labelled = (label) => document.getElementById([...container.querySelectorAll('label[for]')].find((l) => l.textContent.trim().startsWith(label)).htmlFor);
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(1100); });
const okCheck = async (_h, body) => ({ result: body.hostKeyFingerprint ? 'ok' : 'hostkey_unknown', hostkey_sha256: `SHA256:${body.host}`, remote_hostname: body.host });
const beat = {
  currentnode: 'nodeA',
  currentnodestate: 'master',
  hanodelist: [{ node: [{ hostname: 'nodeA', state: 'master' }, { hostname: 'nodeB', state: 'slave' }] }],
};
const confirmPeer = async () => {
  await type(labelled('OS user'), 'cubrid');
  await type(labelled('OS password'), 'pw');
  await click(button('Check connection'));
  await click([...container.querySelectorAll('input[type=checkbox]')].find((i) => i.closest('label')?.textContent.includes('server\'s key')));
};
const before = '[common]\nha_mode=on\nha_apply_max_mem_size=300\n';
const after = '[common]\nha_mode=on\nha_apply_max_mem_size=500\n';

it('plans with the keys the save changed, asks to agree that every node stops, then runs held to its plan and shows the replication check', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    const onRunChange = vi.fn();
    await render({ saved: true, before, after, warnings: ['a warning'], onRunChange });
    expect(container.querySelector('[data-testid="ha-apply-changed-keys"]').textContent).toContain('ha_apply_max_mem_size');
    expect(container.querySelector('[data-testid="ha-apply-save-warnings"]').textContent).toContain('a warning');
    expect(button('Get the plan').disabled).toBe(true);
    await confirmPeer();
    expect(button('Get the plan').disabled).toBe(false);

    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: {
        overall: 'full_restart', master_host: 'nodeB',
        changes: [{ host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_apply_max_mem_size', running_value: '300', file_value: '500', detected_by: 'editor', needed: 'full_restart', reason: 'read when applylogdb starts' }],
        nodes: [{ host: 'nodeA', role: 'slave', needed: 'full_restart', why: ['ha_apply_max_mem_size'] }, { host: 'nodeB', role: 'master', needed: 'full_restart', why: [] }],
        order: [{ host: '', action: 'full_restart' }],
        full_restart: { needed: true, chosen: true, stop_order: ['nodeA', 'nodeB'], start_order: ['nodeB', 'nodeA'], master_active_idle_sec: 60, nodes: [] },
        confirm_required: ['confirm_full_restart'],
        auto_rollback: { supported: true, requested: false, rollback_restarts_group: true, rollback_effect: 'stops every node of the HA group and starts it again', not_undone: [{ code: 'master_start_stalled', why: 'stalled why' }, { code: 'rollback_blocked', why: 'blocked why' }] },
      } });
    await click(button('Get the plan'));
    expect(mocks.start.mock.calls[0][1]).toEqual({
      action: 'plan',
      existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', osPassword: 'pw', hostKeyFingerprint: 'SHA256:nodeB' }],
      changedKeys: [{ host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_apply_max_mem_size' }],
      autoRollback: false,
    });
    await poll();
    expect(container.querySelector('[data-testid="ha-apply-overall"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-apply-change-nodeA-ha_apply_max_mem_size"]').textContent)
      .toBe('nodeAcubrid_ha.confha_apply_max_mem_size300500This saveread when applylogdb starts');
    // Every node stops (nodeA, nodeB), then the old master nodeB starts first; no node restarts one by one.
    expect(container.querySelector('[data-testid="ha-apply-order"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-apply-node-restart-confirm"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-full-restart-stop"]').textContent).toContain('nodeA, nodeB');
    expect(container.querySelector('[data-testid="ha-full-restart-start"]').textContent).toContain('nodeB, nodeA');
    expect(button('Start').disabled).toBe(true);
    await click(container.querySelector('[data-testid="ha-apply-full-restart-confirm"]'));
    expect(button('Start').disabled).toBe(false);
    // The automatic undo, off at first; an undo restarts the group again.
    const auto = container.querySelector('[data-testid="ha-auto-rollback"]');
    expect(auto.querySelector('input').checked).toBe(false);
    await click(auto.querySelector('input'));
    expect(auto.querySelector('[data-testid="ha-auto-rollback-group"]')).not.toBeNull();
    expect(auto.querySelector('[data-testid="ha-auto-rollback-effect"]').textContent).toBe('An undo: stops every node of the HA group and starts it again');

    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done', steps: [], output: '',
      replication_checks: [{ node: 'nodeB', db_name: 'hadb', replication_verified: true, basis: 'applied_lsa', target_lsa: '9|0', master_eof_lsa: '9|0', copied_append_lsa: '9|0', applied_final_lsa: '9|0', copy_delay_pages: '0', apply_delay_pages: '0', message: '' }] });
    await click(button('Start'));
    // Held to the plan shown (CMS refuses it as plan_changed when the nodes to restart differ now).
    expect(mocks.start.mock.calls[1][1]).toMatchObject({ action: 'run', confirmFullRestart: true, autoRollback: true, planUuid: 'p1' });
    expect(mocks.start.mock.calls[1][1]).not.toHaveProperty('confirmNodeRestart');
    expect(mocks.start.mock.calls[1][1]).not.toHaveProperty('restartLater');
    expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('planUuid');
    // Only the run locks (the plan changes nothing), until it ends.
    expect(onRunChange.mock.calls.map((c) => c[0])).toEqual(['r1']);
    await poll();
    expect(onRunChange).toHaveBeenLastCalledWith(null, undefined);
    expect(container.querySelector('[data-testid="ha-apply-progress"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ha-job-repl-check-nodeB-hadb"]').textContent).toBe('nodeBhadbVerifiedThe applied position reached the target9|09|09|09|000');
    expect(mocks.status.mock.calls.at(-1)[1]).toBe('r1');
  } finally {
    vi.useRealTimers();
  }
});

it('runs a plan with nothing to restart only when some value differs from the kept copies', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: false });
    await confirmPeer();
    const none = (changes) => ({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { overall: 'none', changes, nodes: [], order: [], confirm_required: [], full_restart: { needed: false } } });
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue(none([]));
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-apply-nothing"]')).not.toBeNull();
    expect(button('Start').disabled).toBe(true);
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ ...none([{ host: 'nodeB', file: 'cubrid_ha.conf', key: 'ha_apply_max_mem_size', running_value: '500', file_value: '500', detected_by: 'copy', needed: 'none', reason: '' }]), uuid: 'p2' });
    await click(button('Get the plan again'));
    await poll();
    expect(button('Start').disabled).toBe(false);
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done', steps: [], output: '', apply_none: 'yes' });
    await click(button('Start'));
    expect(mocks.start.mock.calls.at(-1)[1]).toMatchObject({ action: 'run', planUuid: 'p2' });
    await poll();
    expect(container.querySelector('[data-testid="ha-job-apply-none"]').textContent).toBe('Nothing needed a restart: only the copies of the applied settings were kept.');
  } finally {
    vi.useRealTimers();
  }
});

it('runs with restart_later and no agreement when the user applies later', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: false });
    expect(container.querySelector('[data-testid="ha-apply-changed-keys"]')).toBeNull();
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { overall: 'full_restart', changes: [], nodes: [], order: [], confirm_required: ['confirm_full_restart'],
        auto_rollback: { supported: true, requested: false, rollback_restarts_group: true, rollback_effect: 'stops every node of the HA group and starts it again', not_undone: [{ code: 'master_start_stalled', why: 'stalled why' }, { code: 'rollback_blocked', why: 'blocked why' }] },
        full_restart: { needed: true, chosen: true, reasons: [], stop_order: ['nodeB', 'nodeA'], start_order: ['nodeA', 'nodeB'], rollback_restarts_group: true, nodes: [] } } });
    await click(button('Get the plan'));
    expect(mocks.start.mock.calls[0][1]).toEqual(expect.objectContaining({ changedKeys: [] }));
    await poll();
    const box = container.querySelector('[data-testid="ha-plan-full-restart"]').textContent;
    expect(box).toContain('These changes take effect only when every node');
    expect(box).toContain('nodeA (the old master) starts first; the other nodes start once it is active.');
    expect(container.querySelector('[data-testid="ha-full-restart-now"]')).toBeNull();
    // The node add's line (its first log copy waits for the restart) is not the apply's.
    expect(container.querySelector('[data-testid="ha-full-restart-in-job"]')).toBeNull();
    expect(button('Start').disabled).toBe(true);
    // Applying now with the automatic undo: the group restarts again on an undo, and a stalled old master is not undone.
    await click(container.querySelector('[data-testid="ha-auto-rollback"] input'));
    expect(container.querySelector('[data-testid="ha-auto-rollback-group"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ha-auto-rollback-not-undone-master_start_stalled"]').textContent)
      .toBe('The old master does not become active in the full restart: the run stops therestalled why');
    // Later: the plan is asked again with it; nothing restarts (no order), the restarts are only recorded.
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { overall: 'full_restart', restart_later: true, changes: [], nodes: [], order: [], confirm_required: [],
        full_restart: { needed: true, chosen: false, reasons: [], stop_order: [], start_order: [], nodes: [] } } });
    await click(container.querySelector('[data-testid="ha-apply-later"]'));
    expect(mocks.start.mock.calls[1][1]).toMatchObject({ action: 'plan', restartLater: true });
    await poll();
    expect(container.querySelector('[data-testid="ha-apply-order"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-apply-later-note"]').textContent).toContain('No node restarts now');
    expect(container.querySelector('[data-testid="ha-apply-later-note"]').textContent).toContain('the next plan finds them again');
    // No restart in this run: no undo offered, none sent.
    expect(container.querySelector('[data-testid="ha-auto-rollback"]')).toBeNull();
    expect(button('Start').disabled).toBe(false);
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    await click(button('Start'));
    expect(mocks.start.mock.calls[2][1]).toMatchObject({ action: 'run', restartLater: true, autoRollback: false });
    expect(mocks.start.mock.calls[2][1]).not.toHaveProperty('confirmFullRestart');
    // The restarts left are named as the apply's (not the node add's host name settings).
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done', steps: [], output: '',
      restart_pending: [{ host: 'nodeB', reasons: ['apply_node_restart'], detail: 'changed: ha_apply_max_mem_size' }] });
    await poll();
    const pending = container.querySelector('[data-testid="ha-job-restart-pending"]');
    expect(pending.textContent).toContain('Nodes still to restart');
    expect(pending.textContent).not.toContain('host name');
    expect(container.querySelector('[data-testid="ha-job-restart-pending-nodeB"]').textContent)
      .toContain('Node restart needed for the saved settings (HA, databases, broker, cub_master)');
  } finally {
    vi.useRealTimers();
  }
});

it('shows why a change is refused and where to go instead, with nothing to run', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: true, before, after: '[common]\nha_mode=on\nha_node_list=cubrid@nodeA:nodeB:nodeC\n' });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'config_change_refused', steps: [], output: '',
      plan: { overall: 'refused', changes: [{ host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_node_list', needed: 'refuse', reason: 'the node list changes' }], nodes: [], order: [], confirm_required: [] } });
    await click(button('Get the plan'));
    await poll();
    const refused = container.querySelector('[data-testid="ha-apply-refused"]');
    expect(refused.textContent).toContain('nodeA · ha_node_list: the node list changes');
    expect(refused.textContent).toContain('use the node add or removal, or set the group up again');
    expect(container.querySelector('[data-testid="ha-apply-now"]')).toBeNull();
    expect(button('Start').disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('says there is nothing to apply on a host outside HA', async () => {
  mocks.heartbeat.mockResolvedValue({ currentnode: '', hanodelist: [] });
  await render({ saved: false });
  expect(container.querySelector('[data-testid="ha-apply-not-ha"]')).not.toBeNull();
});

it('shows at once a run found going on when the app opened, with its nodes from this host\'s list for an undo', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'running', phase: 'run', step_no: 2, step_count: 5, steps: [], output: '' });
  mocks.jobs.mockResolvedValue([{ uuid: 'r9', newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] }]);
  const onRunChange = vi.fn();
  await render({ resumeUuid: 'r9', onRunChange });
  expect(mocks.status).toHaveBeenCalledWith('h1', 'r9', Number.MAX_SAFE_INTEGER);
  expect(container.querySelector('[data-testid="ha-apply-progress"]').textContent).toContain('Step 2 / 5');
  expect(onRunChange).not.toHaveBeenCalled();

  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'success', phase: 'done', steps: [], output: '' });
  await act(async () => root.unmount());
  root = createRoot(container);
  await render({ resumeUuid: 'r9', onRunChange });
  expect(onRunChange).toHaveBeenCalledWith(null);
});

it('spells out a file changed after cub_master started with its key unknown, the full restart to agree to, and what an undo does', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: false });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: {
        mode: 'apply', local: { host: 'nodeA', state: 'master' }, master_host: 'nodeA', overall: 'full_restart', restart_later: false,
        changes: [
          { host: 'nodeA', file: 'cubrid_ha.conf', key: '*', running_value: '', file_value: '', detected_by: 'start_time', needed: 'full_restart', reason: 'changed after cub_master started' },
          { host: 'nodeA', file: 'databases.txt', key: 'hadb', running_value: '', file_value: '', detected_by: 'editor', needed: 'none', reason: 'read whenever a database is looked up' },
        ],
        nodes: [{ host: 'nodeA', role: 'master', needed: 'full_restart', why: ['*'] }, { host: 'nodeB', role: 'slave', needed: 'none', why: [] }],
        order: [{ host: '', action: 'full_restart' }],
        full_restart: { needed: true, chosen: true, stop_order: ['nodeB', 'nodeA'], start_order: ['nodeA', 'nodeB'], master_active_idle_sec: 60, nodes: [{ host: 'nodeA', broker: true, manager: true, gateway: false, other_databases: [] }] },
        confirm_required: ['confirm_full_restart'],
        env_mismatch: [], env_diffs: [{ host: 'nodeB', key: 'TMPDIR', value: '', local_value: '/tmp' }], ha_param_diffs: [],
        warnings: ['nodeB: TMPDIR differs from this server (there: not set; here: /tmp)', 'paramdump not read on nodeB'],
      } });
    await click(button('Get the plan'));
    await poll();
    const unknown = container.querySelector('[data-testid="ha-apply-change-nodeA-*"]').textContent;
    expect(unknown).toContain('(key not known)');
    expect(unknown).toContain('The file changed after cub_master started, but which key is not known.');
    expect(unknown).toContain('Changed after start');
    // The node restart's parts are off: no need per value or per node, no order of node restarts.
    expect(container.querySelector('[data-testid="ha-apply-change-nodeA-hadb"]').textContent).not.toContain('Nothing');
    expect(container.querySelector('[data-testid="ha-apply-overall"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-apply-node-nodeA"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-apply-order"]')).toBeNull();
    // Every node stops, the old master starts first; one line to agree to.
    expect(container.querySelector('[data-testid="ha-full-restart-stop"]').textContent).toContain('nodeB, nodeA');
    expect(container.querySelector('[data-testid="ha-full-restart-start"]').textContent).toContain('nodeA, nodeB');
    expect(container.querySelector('[data-testid="ha-full-restart-confirm"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-apply-full-restart-confirm"]').closest('label').textContent).toBe('I understand: every node of the HA group stops');
    expect(button('Start').disabled).toBe(true);
    await click(container.querySelector('[data-testid="ha-apply-full-restart-confirm"]'));
    expect(button('Start').disabled).toBe(false);
    expect(container.querySelector('[data-testid="ha-apply-warnings"]').textContent).toBe('paramdump not read on nodeB');
    expect(container.querySelector('[data-testid="ha-apply-env-diffs"]').textContent).toContain('nodeBTMPDIR(not set)/tmp');
    expect(container.querySelector('[data-testid="ha-apply-undo-note"]').textContent).toBe('An undo does not put the settings files back as they were; it only starts the nodes or the group again.');
  } finally {
    vi.useRealTimers();
  }
});

it('lists the nodes whose account or paths differ when the plan refuses them, and names a busy group', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: false });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'node_env_mismatch', message: 'nodeB: $HOME differs', steps: [], output: '',
      plan: { env_mismatch: [{ host: 'nodeB', key: '$HOME', value: '/home/b', local_value: '/home/cubrid' }] } });
    await click(button('Get the plan'));
    await poll();
    const failed = container.querySelector('[data-testid="ha-apply-plan-failed"]').textContent;
    expect(failed).toContain('A node\'s account or paths differ from this host');
    expect(failed).not.toContain('$HOME differs');
    expect(container.querySelector('[data-testid="ha-apply-env-mismatch-nodeB"]').textContent).toBe('nodeB$HOME/home/b/home/cubrid');

    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'fail', phase: 'done', error: 'busy', message: 'another job holds the lock', steps: [], output: '' });
    await click(button('Get the plan again'));
    await poll();
    expect(container.querySelector('[data-testid="ha-apply-plan-failed"] span').textContent).toBe('The plan failed: Another HA job is running on this group: another job holds the lock');
    // Without lock_owner (an older CMS): the box says so, with no job to open.
    expect(container.querySelector('[data-testid="ha-apply-plan-busy-open"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the logins typed when the file is saved again, asks for the plan again, and plans with the keys of both saves', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: true, before, after });
    expect(mocks.heartbeat).toHaveBeenCalledWith('h1', { nodesOnly: true });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan: { overall: 'node_restart', changes: [], nodes: [], order: [], confirm_required: [] } });
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-apply-plan"]')).not.toBeNull();

    const second = { file: 'cubrid_ha.conf', before: after, after: '[common]\nha_mode=on\nha_apply_max_mem_size=500\nha_copy_sync_mode=sync\n' };
    await rerender({ saves: [{ file: 'cubrid_ha.conf', before, after }, second] });
    // The plan no longer matches; the logins stay.
    expect(container.querySelector('[data-testid="ha-apply-plan"]')).toBeNull();
    expect(labelled('OS password').value).toBe('pw');
    expect(container.querySelector('[data-testid="ha-apply-changed-keys"]').textContent).toContain('ha_apply_max_mem_size, ha_copy_sync_mode');
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    await click(button('Get the plan'));
    expect(mocks.start.mock.calls[1][1].changedKeys.map((k) => k.key)).toEqual(['ha_apply_max_mem_size', 'ha_copy_sync_mode']);
  } finally {
    vi.useRealTimers();
  }
});

it('lists this host\'s apply runs left stopped, including a stalled full restart, and opens one to undo', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  const record = { uuid: 'a5', action: 'run', startedAt: '2026-12-11T01:00:00Z', newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] };
  mocks.jobs.mockResolvedValue([record, { ...record, uuid: 'a4' }]);
  mocks.status.mockImplementation(async (_h, uuid) => (uuid === 'a5'
    ? { uuid, action: 'run', job_status: 'fail', error: 'master_start_stalled', phase: 'done', steps: [], output: 'stalled log' }
    : { uuid, job_status: 'success', phase: 'done', steps: [] }));
  await render({});
  const row = container.querySelector('[data-testid="ha-apply-unfinished-a5"]');
  expect(row.textContent).toContain('nodeB');
  expect(row.textContent).toContain('The old master did not become active');
  expect(container.querySelector('[data-testid="ha-apply-unfinished-a4"]')).toBeNull();
  await click([...row.querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  expect(container.querySelector('[data-testid="ha-apply-progress"]').textContent).toContain('stalled log');
  expect(container.querySelector('[data-testid="ha-job-stalled-undo"]')).not.toBeNull();
});

it('shows a resumed apply run CMS no longer has as such, releases it, and leaves such runs out of the list once told', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: r9' });
  const onRunChange = vi.fn();
  await render({ resumeUuid: 'r9', onRunChange });
  expect(container.querySelector('[data-testid="ha-job-gone"]')).not.toBeNull();
  expect(onRunChange).toHaveBeenLastCalledWith(null);
  expect(mocks.status).toHaveBeenCalledTimes(1);

  await act(async () => root.unmount());
  root = createRoot(container);
  mocks.status.mockClear();
  const record = { uuid: 'a5', action: 'run', startedAt: 't', newNodes: [], existingNodes: [] };
  mocks.jobs.mockResolvedValue([record, { ...record, uuid: 'a4', gone: 't2' }]);
  mocks.status.mockResolvedValue({ uuid: 'a5', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: a5' });
  await render({});
  expect(mocks.status).toHaveBeenCalledTimes(1);
  expect(mocks.status.mock.calls[0][1]).toBe('a5');
  expect(container.querySelector('[data-testid="ha-apply-unfinished-a5"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-apply-unfinished-gone"]').textContent).toContain('1 job(s) no longer in CMS');
});

it('shows the job that holds the group when the plan is refused as busy', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render({ saved: true, before, after });
  await confirmPeer();
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'held', lock_owner: { hostUid: 'h1', uuid: 'n1', task: 'ha_add_nodes', status: 'running' } });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-apply-busy-owner"]').textContent).toBe('HA node add · nodeA · running');
  expect(container.querySelector('[data-testid="ha-apply-busy-open"]')).not.toBeNull();
});

it('shows why CMS refused the plan before the node logins, with CMS\'s fix', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render({ saved: true, before, after });
  await confirmPeer();
  mocks.start.mockResolvedValueOnce({ refused: true, error: 'script_unsafe', message: 'ha_watch.sh: group-writable (chmod g-w)', error_action: 'Fix the owner' });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-apply-start-refused"]').textContent)
    .toBe('Cause: This host\'s job script folder permissions are not safeTo do: Fix the ownerDetail: ha_watch.sh: group-writable (chmod g-w)');
  expect(container.querySelector('[data-testid="ha-apply-start"]').disabled).toBe(true);
});

it('lists the jobs CMS says hold the HA lock, an apply here and a node add in its own window', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  const record = { uuid: 'a5', action: 'run', startedAt: '2026-12-11T01:00:00Z', newNodes: [], existingNodes: [{ host: 'nodeB', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nodeB' }] };
  mocks.jobs.mockResolvedValue([record]);
  mocks.addJobs.mockResolvedValue([{ uuid: 'n1', action: 'run', startedAt: '2026-12-11T00:00:00Z', newNodes: [{ role: 'slave', host: 'ns1' }], existingNodes: [] }]);
  mocks.held.mockResolvedValue({ jobs: [
    { uuid: 'a5', task: 'ha_apply_config', job_status: 'interrupted', started_at: 1765414800 },
    { uuid: 'n1', task: 'ha_add_nodes', job_status: 'rollback_blocked', started_at: 1765414000 },
  ], group_lock: {}, lock: '' });
  await render({});
  const row = (uuid) => container.querySelector(`[data-testid="ha-apply-unfinished-${uuid}"]`);
  expect(row('a5').textContent).toContain('nodeB');
  expect(row('n1').textContent).toContain('HA node add');
  expect(row('n1').textContent).toContain('ns1');
  expect(row('n1').querySelector('button')).not.toBeNull();
  expect(container.querySelector('[data-testid="ha-apply-group-lock"]')).toBeNull();
  mocks.status.mockResolvedValue({ uuid: 'a5', action: 'run', job_status: 'interrupted', phase: 'done', steps: [], output: 'log a5' });
  await click([...row('a5').querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  expect(container.querySelector('[data-testid="ha-apply-progress"]').textContent).toContain('log a5');
  expect(container.querySelector('[data-testid="ha-job-undo"]')).not.toBeNull();
});

it('shows CMS\'s failure to list its held jobs (jobs folder unreadable) instead of an empty list', async () => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.held.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: 'cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied' } } }));
  await render({});
  expect(container.querySelector('[data-testid="ha-apply-held-error"]').textContent)
    .toBe('Cannot read CMS\'s list of HA jobs: cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied');
  mocks.held.mockResolvedValue({ jobs: [], lock: '' });
  await act(async () => root.unmount());
  root = createRoot(container);
  await render({});
  expect(container.querySelector('[data-testid="ha-apply-held-error"]')).toBeNull();
});

it('lists this host\'s apply runs whose lock was forced off in the last day, and opens their result', async () => {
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
  await render({});
  const row = (uuid) => container.querySelector(`[data-testid="ha-apply-recent-ended-${uuid}"]`);
  expect(container.querySelector('[data-testid="ha-apply-recent-ended"]').textContent).toContain('Recently ended HA settings apply jobs');
  expect(row('a7').textContent).toContain('nodeB');
  expect(row('a8')).toBeNull();
  await click([...row('a7').querySelectorAll('button')].find((b) => b.textContent === 'See the result'));
  expect(container.querySelector('[data-testid="ha-apply-progress"]').textContent).toContain('log a7');
  expect(container.querySelector('[data-testid="ha-job-force-unlocked"]').textContent).toContain('was: rollback_blocked');
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
});

it('takes the old group locks over only when agreed, now or later, and shows the job of a busy plan', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: true, before, after });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p0', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p0', job_status: 'fail', phase: 'done', steps: [], output: '', error: 'busy', message: 'held',
      lock_owner: { host: 'nodeB', uuid: 'o1', task: 'ha_add_nodes', status: 'running', hostUid: 'h1' } });
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-apply-plan-busy-owner"]').textContent).toBe('HA node add · nodeA · running');

    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    const plan = (later) => ({ overall: 'full_restart', restart_later: later, changes: [], nodes: [], order: later ? [] : [{ host: '', action: 'full_restart' }],
      confirm_required: later ? ['clear_stale_locks'] : ['confirm_full_restart', 'clear_stale_locks'], stale_locks: [{ node: 'nodeB', holder_host: 'nodeZ', uuid: 'x1', task: 'ha_apply_config', status: 'success' }] });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan: plan(false) });
    await click(button('Get the plan again'));
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-stale-lock-nodeB"]')).not.toBeNull();
    expect(button('Start').disabled).toBe(true);
    // Later still needs the old locks agreed.
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '', plan: plan(true) });
    await click(container.querySelector('[data-testid="ha-apply-later"]'));
    await poll();
    expect(button('Start').disabled).toBe(true);
    await click(container.querySelector('[data-testid="ha-plan-stale-locks"] input[type="checkbox"]'));
    expect(button('Start').disabled).toBe(false);
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    await click(button('Start'));
    expect(mocks.start.mock.calls.at(-1)[1]).toMatchObject({ action: 'run', restartLater: true, clearStaleLocks: true });
    expect(mocks.start.mock.calls.at(-1)[1]).not.toHaveProperty('takeOverLostOwner');
  } finally {
    vi.useRealTimers();
  }
});

it('takes a lost host\'s group lock over only with its own agreement, later too', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: true, before, after });
    await confirmPeer();
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan: {
      overall: 'node_restart', restart_later: true, changes: [], nodes: [], order: [],
      confirm_required: ['take_over_lost_owner'], stale_locks: [{ node: 'nodeB', holder_host: 'nodeZ', uuid: 'x1', task: 'ha_add_nodes', status: 'owner_unreachable' }],
    } });
    await click(button('Get the plan'));
    await poll();
    // Later: asked again with it.
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    await click(container.querySelector('[data-testid="ha-apply-later"]'));
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-stale-lock-nodeB"]').textContent).toContain('Owner host not answering');
    expect(container.querySelector('[data-testid="ha-plan-stale-locks-confirm"]')).toBeNull();
    expect(button('Start').disabled).toBe(true);
    const box = container.querySelector('[data-testid="ha-plan-lost-owner-confirm"] input, input[data-testid="ha-plan-lost-owner-confirm"]');
    await click(box);
    expect(button('Start').disabled).toBe(false);
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    await click(button('Start'));
    expect(mocks.start.mock.calls.at(-1)[1]).toMatchObject({ action: 'run', restartLater: true, takeOverLostOwner: true });
    expect(mocks.start.mock.calls.at(-1)[1]).not.toHaveProperty('clearStaleLocks');
  } finally {
    vi.useRealTimers();
  }
});

it('asks to get the plan again when its answer came late, without looking for it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(beat);
    mocks.check.mockImplementation(okCheck);
    await render({ saved: true, before, after });
    await confirmPeer();
    mocks.held.mockClear();
    mocks.start.mockRejectedValueOnce(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }));
    await click(button('Get the plan'));
    expect(container.textContent).toContain('No answer in time: get the plan again');
    expect(container.querySelector('[data-testid="ha-apply-start-late"]')).toBeNull();
    expect(mocks.held).not.toHaveBeenCalled();
    expect(button('Get the plan').disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('looks for an apply run whose start answer came late in CMS\'s list of HA jobs, not a node add job', async () => {
  const { lateStartedJob } = await import('../haPoc/haPocShared');
  const held = { jobs: [{ uuid: 'n1', task: 'ha_add_nodes', action: 'run', job_status: 'running' }, { uuid: 'a9', task: 'ha_apply_config', action: 'run', job_status: 'running' }] };
  expect(lateStartedJob(held, 'ha_apply_config', 'run').uuid).toBe('a9');
  expect(lateStartedJob(held, 'ha_add_nodes', 'run').uuid).toBe('n1');
  expect(lateStartedJob({ jobs: [{ uuid: 'a8', task: 'ha_apply_config', action: 'run', job_status: 'interrupted' }] }, 'ha_apply_config', 'run')).toBeUndefined();
});

it('says the HA jobs list failure with CMS\'s text alone, and NCA\'s records failing', async () => {
  mocks.heartbeat.mockReturnValue(new Promise(() => {}));
  const note = 'cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied';
  mocks.held.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: `CMS 작업이 실패했습니다. (${note})`, data: { cmsNote: note } } } }));
  mocks.jobs.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: 'storage unreadable' } } }));
  await render({ saved: true, before, after });
  expect(container.querySelector('[data-testid="ha-apply-held-error"]').textContent).toBe(`Cannot read CMS's list of HA jobs: ${note}`);
  expect(container.querySelector('[data-testid="ha-apply-records-error"]').textContent).toBe('Cannot read the job records NCA keeps for this host: storage unreadable');
});
