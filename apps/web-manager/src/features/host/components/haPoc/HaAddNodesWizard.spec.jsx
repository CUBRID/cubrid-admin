import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ heartbeat: vi.fn(), check: vi.fn(), start: vi.fn(), status: vi.fn(), jobs: vi.fn(), rollback: vi.fn(), held: vi.fn() }));
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../../../server/monitoringApi', () => ({ monitoringApi: { getHaHeartbeatList: mocks.heartbeat } }));
vi.mock('../../hostApi', () => ({
  hostApi: { haAddNodesCheck: mocks.check, haAddNodesStart: mocks.start, haAddNodesStatus: mocks.status, haAddNodesJobs: mocks.jobs, haAddNodesRollback: mocks.rollback, haHeldJobs: mocks.held },
}));
import HaAddNodesWizard from './HaAddNodesWizard';

let container;
let root;
// The window's callback: the live run's uuid, or null; and a run to show at once.
let onRunChange;
let onStartingRun;
let resumeUuid;
// The host's last ended job as the browser kept it, to show as its result.
let savedJob;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.jobs.mockResolvedValue([]);
  // A CMS without action jobs by default: the list comes from NCA's records.
  mocks.held.mockRejectedValue(new Error('unknown action'));
  onRunChange = vi.fn();
  onStartingRun = vi.fn();
  resumeUuid = undefined;
  savedJob = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const render = (database) => act(async () => {
  const fixed = {
    user: { preferences: { uiLocale: 'en' } },
    host: { hosts: [{ uid: 'h1', alias: 'hamaster', address: '127.0.0.1', port: 8001 }] },
    database,
  };
  const store = configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])) });
  root.render(<Provider store={store}><HaAddNodesWizard hostUid="h1" onRunChange={onRunChange} onStartingRun={onStartingRun} resumeUuid={resumeUuid} savedJob={savedJob} /></Provider>);
});

const text = () => container.textContent;
const nextButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Next');
const row = (name) => container.querySelector(`[data-testid="ha-target-db-${name}"]`);
const click = (el) => act(async () => el.click());
const tid = (id) => container.querySelector(`[data-testid="${id}"]`);
// The screen shown (its key: target, new-nodes, existing, options, request, plan, agree, progress, undo-progress, result, jobs).
const current = () => tid('ha-wizard-steps').getAttribute('data-current');
// Each existing node's key confirmed on its own card (picked in the list one at a time).
const confirmPeers = async () => {
  const items = [...container.querySelectorAll('[data-testid^="ha-peers-item-"]')].filter((b) => b.getAttribute('data-testid') !== 'ha-peers-item-bulk');
  for (const item of items) {
    await click(item);
    await click(container.querySelector('[data-testid^="ha-peer-"][data-testid$="-accept-key"]'));
  }
};
const heartbeat = (role) => ({
  currentnode: 'hamaster',
  currentnodestate: role,
  hanodelist: [{ node: [{ hostname: 'hamaster', state: role }, { hostname: 'hasl1', state: 'slave' }, { hostname: 'hareplica', state: 'replica' }] }],
  hadbinfolist: [{ server: [{ dbmode: [{ dbname: 'hadb', server_mode: 'active' }] }] }],
});

it('lists every database of ha_db_list on an HA master, with its running and HA state', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  await render({
    haDbNamesByHost: { h1: ['hadb', 'hadb2'] },
    databasesByHost: { h1: [{ dbname: 'hadb' }, { dbname: 'hadb2' }, { dbname: 'other' }] },
    activeDatabasesByHost: { h1: ['hadb'] },
  });
  expect(mocks.heartbeat).toHaveBeenCalledWith('h1');
  expect(text()).toContain('Mode: HA');
  expect(container.querySelector('[data-testid="ha-target-node-hamaster"]').textContent).toBe('hamaster (this host)Master');
  expect(container.querySelector('[data-testid="ha-target-node-hasl1"]').textContent).toBe('hasl1Slave');
  expect(container.querySelector('[data-testid="ha-target-node-hareplica"]').textContent).toBe('hareplicaReplica');
  expect(row('hadb').textContent).toBe('hadbrunningactive');
  expect(row('hadb2').textContent).toBe('hadb2stopped-');
  expect(row('other')).toBeNull();
  expect(nextButton().disabled).toBe(false);
});

const standbyHeartbeat = (self, role, nodes) => ({
  currentnode: self,
  currentnodestate: role,
  hanodelist: [{ node: nodes }],
});
const one = { haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } };

it('goes on from a replica host, naming it the backup source and the master the first log source', async () => {
  mocks.heartbeat.mockResolvedValue(standbyHeartbeat('hareplica', 'replica', [
    { hostname: 'hamaster', state: 'master' }, { hostname: 'hasl1', state: 'slave' }, { hostname: 'hareplica', state: 'replica' },
  ]));
  await render(one);
  expect(container.querySelector('[data-testid="ha-backup-source"]').textContent)
    .toBe('Backup source: this node (hareplica); the first log comes from the master (hamaster)');
  expect(nextButton().disabled).toBe(false);
});

it('goes on from a slave host, naming it the backup source', async () => {
  mocks.heartbeat.mockResolvedValue(standbyHeartbeat('hasl1', 'slave', [
    { hostname: 'hamaster', state: 'master' }, { hostname: 'hasl1', state: 'slave' }, { hostname: 'hareplica', state: 'replica' },
  ]));
  await render(one);
  expect(container.querySelector('[data-testid="ha-backup-source"]').textContent)
    .toBe('Backup source: this node (hasl1); the first log comes from the master (hamaster)');
  expect(container.querySelector('[data-testid="ha-target-node-hasl1"]').textContent).toBe('hasl1 (this host)Slave');
  expect(nextButton().disabled).toBe(false);
});

it('keeps Next off on a slave host when no master is listed', async () => {
  mocks.heartbeat.mockResolvedValue(standbyHeartbeat('hasl1', 'slave', [
    { hostname: 'hamaster', state: 'unknown' }, { hostname: 'hasl1', state: 'slave' },
  ]));
  await render(one);
  expect(text()).toContain('No master in the HA node list.');
  expect(container.querySelector('[data-testid="ha-backup-source"]')).toBeNull();
  expect(nextButton().disabled).toBe(true);
});

it('on a single server, shows what restarts for the pick and asks again when the pick changes', async () => {
  await render({
    haDbNamesByHost: { h1: [] },
    databasesByHost: { h1: [{ dbname: 'db1' }, { dbname: 'db2' }, { dbname: 'down' }] },
    activeDatabasesByHost: { h1: ['db1', 'db2'] },
  });
  expect(mocks.heartbeat).not.toHaveBeenCalled();
  expect(text()).toContain('Mode: Single (not HA)');
  const box = (name) => row(name).querySelector('input[type=checkbox]');
  const consent = (label) => [...container.querySelectorAll('input[type=checkbox]')].find((i) => i.closest('label')?.textContent.includes(label));
  const plan = () => container.querySelector('[data-testid="ha-convert-plan"]').textContent;
  expect(box('down').disabled).toBe(false);
  expect(nextButton().disabled).toBe(true);

  await click(box('db1'));
  expect(plan()).toContain('Single DB → promote to HA master');
  expect(plan()).toContain('Into HA: db1');
  expect(plan()).toContain('Restart (every running database): db1, db2');
  expect(plan()).toContain('Of those, back as single databases: db2');
  expect(plan()).toContain('Stay single: db2, down');
  await click(consent('promote to HA master'));
  expect(nextButton().disabled).toBe(true);
  await click(consent('not picked restart too'));
  expect(nextButton().disabled).toBe(false);

  await click(box('down'));
  expect(plan()).toContain('Into HA: db1, down');
  expect(consent('promote to HA master').checked).toBe(false);
  expect(nextButton().disabled).toBe(true);
});

it('on a single server, needs one agreement only when every running database is picked', async () => {
  await render({
    haDbNamesByHost: { h1: [] },
    databasesByHost: { h1: [{ dbname: 'db1' }, { dbname: 'db2' }] },
    activeDatabasesByHost: { h1: ['db1'] },
  });
  await click(row('db1').querySelector('input[type=checkbox]'));
  expect(container.querySelector('[data-testid="ha-convert-plan"]').textContent).not.toContain('back as single');
  const consents = [...container.querySelectorAll('[data-testid="ha-convert-plan"] input[type=checkbox]')];
  expect(consents).toHaveLength(1);
  await click(consents[0]);
  expect(nextButton().disabled).toBe(false);
});

it('waits for the host start info before choosing the mode', async () => {
  await render({ haDbNamesByHost: {}, databasesByHost: {}, activeDatabasesByHost: {} });
  expect(text()).toContain('Reading the HA nodes');
  expect(text()).not.toContain('Mode:');
  expect(nextButton().disabled).toBe(true);
});

const type = (input, value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

it('adds several new nodes, each with its role, and fills the existing nodes from the HA settings, fixed', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(async (_h, body) => ({ result: body.hostKeyFingerprint ? 'ok' : 'hostkey_unknown', hostkey_type: 'ecdsa', hostkey_sha256: 'SHA256:k', remote_hostname: body.host }));
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());

  const row = (n) => container.querySelector(`[data-testid="ha-new-node-${n}"]`);
  const fill = async (n, host) => {
    const r = row(n);
    const input = (label) => {
      const el = [...r.querySelectorAll('label[for]')].find((l) => l.textContent.trim().startsWith(label));
      return document.getElementById(el.htmlFor);
    };
    await type(input('Host (node name)'), host);
    await type(input('OS user'), 'cubrid');
    await type(input('OS password'), 'pw');
    await click([...r.querySelectorAll('button')].find((b) => b.textContent === 'Check connection'));
    await click([...r.querySelectorAll('input[type=checkbox]')].find((i) => i.closest('label')?.textContent.includes('server\'s key')));
  };
  await fill(1, 'ns1');
  expect(nextButton().disabled).toBe(false);
  await click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Add a row'));
  await click([...row(2).querySelectorAll('button')].find((b) => b.textContent === 'Replica'));
  expect(nextButton().disabled).toBe(true);
  await fill(2, 'ns1');
  expect(text()).toContain('The same host is in twice.');
  expect(nextButton().disabled).toBe(true);
  await fill(2, 'hareplica');
  expect(text()).toContain('That node name is already in this HA group.');
  await fill(2, 'nr1');
  expect(nextButton().disabled).toBe(false);
  await click(nextButton());

  expect(text()).toContain('Needed to register the new nodes on every existing node');
  // The existing nodes from the HA settings, each card with its host fixed; every node at once first.
  expect(tid('ha-peers-item-bulk').getAttribute('data-selected')).toBe('true');
  expect(tid('ha-peers-item-hasl1').getAttribute('data-state')).toBe('todo');
  await click(tid('ha-peers-item-hasl1'));
  expect([tid('ha-peer-hasl1-host').value, tid('ha-peer-hasl1-host').disabled]).toEqual(['hasl1', true]);
  expect(text()).toContain('Existing slave');
  await click(tid('ha-peers-item-hareplica'));
  expect([tid('ha-peer-hareplica-host').value, tid('ha-peer-hareplica-host').disabled]).toEqual(['hareplica', true]);
  expect(text()).toContain('Existing replica');
  expect(nextButton().disabled).toBe(true);
});

it('says a new node\'s name that is not its uname -n under the list, also while another node is shown', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(async (_h, body) => ({ result: body.hostKeyFingerprint ? 'ok' : 'hostkey_unknown', hostkey_sha256: 'SHA256:k', remote_hostname: body.host === 'ns1' ? 'ns1.lan' : body.host }));
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(tid('ha-new-node-add'));
  expect(tid('ha-new-nodes-item-2').getAttribute('data-selected')).toBe('true');
  await confirmNewNode(2, 'nr1');
  expect(tid('ha-new-node-1')).toBeNull();
  expect(tid('ha-new-node-1-name-mismatch').textContent).toBe("ns1: That server's uname -n is ns1.lan. Enter ns1.lan as the host.");
  expect(nextButton().disabled).toBe(true);
});

it('takes a row added by mistake off the list, from a node\'s card and from the entry for all, so Next works again', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(async (_h, body) => ({ result: body.hostKeyFingerprint ? 'ok' : 'hostkey_unknown', hostkey_sha256: 'SHA256:k', remote_hostname: body.host }));
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  // One row: it stays, with no button to take it off.
  expect(tid('ha-new-nodes-remove-1')).toBeNull();
  await confirmNewNode(1, 'ns1');
  expect(nextButton().disabled).toBe(false);
  // An empty row added: Next is held back until it is taken off.
  await click(tid('ha-new-node-add'));
  expect(nextButton().disabled).toBe(true);
  await click(tid('ha-new-nodes-remove-2'));
  expect(tid('ha-new-nodes-item-2')).toBeNull();
  expect(tid('ha-new-nodes-item-1').getAttribute('data-state')).toBe('confirmed');
  expect(nextButton().disabled).toBe(false);
  // The same while the entry for all is shown (no node's card there).
  await click(tid('ha-new-node-add'));
  await click(tid('ha-new-nodes-item-bulk'));
  expect(tid('ha-bulk-new')).not.toBeNull();
  expect(tid('ha-new-node-2')).toBeNull();
  await click(tid('ha-new-nodes-remove-2'));
  expect(tid('ha-new-nodes-item-2')).toBeNull();
  expect(tid('ha-new-node-1-ssh-host').value).toBe('ns1');
  expect(nextButton().disabled).toBe(false);
});

const okCheck = async (_h, body) => ({ result: body.hostKeyFingerprint ? 'ok' : 'hostkey_unknown', hostkey_sha256: `SHA256:${body.host}`, remote_hostname: body.host });
const labelled = (scope, label) => document.getElementById([...scope.querySelectorAll('label[for]')].find((l) => l.textContent.trim().startsWith(label)).htmlFor);
const confirmNewNode = async (n, host) => {
  const r = container.querySelector(`[data-testid="ha-new-node-${n}"]`);
  await type(labelled(r, 'Host (node name)'), host);
  await type(labelled(r, 'OS user'), 'cubrid');
  await type(labelled(r, 'OS password'), 'pw');
  await click([...r.querySelectorAll('button')].find((b) => b.textContent === 'Check connection'));
  await click([...r.querySelectorAll('input[type=checkbox]')].find((i) => i.closest('label')?.textContent.includes('server\'s key')));
};

it('goes through an empty existing nodes step when the master has no slave and no replica', async () => {
  mocks.heartbeat.mockResolvedValue({ currentnode: 'hamaster', currentnodestate: 'master', hanodelist: [{ node: [{ hostname: 'hamaster', state: 'master' }] }] });
  mocks.check.mockImplementation(okCheck);
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(nextButton());
  expect(text()).toContain('No node other than this host. Just go Next.');
  expect(container.querySelector('[data-testid="ha-bulk-existing"]')).toBeNull();
  expect(nextButton().disabled).toBe(false);
});

it('with ten existing nodes, puts one account into all and checks them all, each key still confirmed on its own', async () => {
  const names = Array.from({ length: 10 }, (_, i) => `node${i + 1}`);
  mocks.heartbeat.mockResolvedValue({
    currentnode: 'hamaster',
    currentnodestate: 'master',
    hanodelist: [{ node: [{ hostname: 'hamaster', state: 'master' }, ...names.map((n, i) => ({ hostname: n, state: i < 6 ? 'slave' : 'replica' }))] }],
  });
  mocks.check.mockImplementation(okCheck);
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  expect(container.querySelectorAll('[data-testid^="ha-target-node-"]')).toHaveLength(11);
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(nextButton());

  const bulk = container.querySelector('[data-testid="ha-bulk-existing"]');
  expect(bulk.textContent).toContain('Confirmed 0 / 10');
  await type(labelled(bulk, 'OS user'), 'cubrid');
  await type(labelled(bulk, 'OS password'), 'pw');
  await click([...bulk.querySelectorAll('button')].find((b) => b.textContent === 'Put into all'));
  mocks.check.mockClear();
  await click([...bulk.querySelectorAll('button')].find((b) => b.textContent === 'Check all'));
  // The first round only: no password, no key.
  expect(mocks.check).toHaveBeenCalledTimes(10);
  expect(mocks.check.mock.calls.every(([, b]) => !b.osPassword && !b.hostKeyFingerprint)).toBe(true);
  expect(nextButton().disabled).toBe(true);

  // Each key on its own node's card.
  expect(container.querySelectorAll('[data-testid^="ha-peers-item-"][data-state="todo"]')).toHaveLength(10);
  await confirmPeers();
  expect(container.querySelectorAll('[data-testid^="ha-peers-item-"][data-state="confirmed"]')).toHaveLength(10);
  expect(bulk.textContent).toContain('Confirmed 10 / 10');
  expect(nextButton().disabled).toBe(false);
});

const toSummary = async (database, beat = heartbeat('master')) => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await render(database);
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(nextButton());
  // hasl1, hareplica
  const bulk = container.querySelector('[data-testid="ha-bulk-existing"]');
  await type(labelled(bulk, 'OS user'), 'cubrid');
  await type(labelled(bulk, 'OS password'), 'pw');
  await click([...bulk.querySelectorAll('button')].find((b) => b.textContent === 'Put into all'));
  await click([...bulk.querySelectorAll('button')].find((b) => b.textContent === 'Check all'));
  await confirmPeers();
  await click(nextButton());
  await click(nextButton());
};
// The plan read (its screen comes once it is ready), then the agreements and the start.
const toAgree = () => click(tid('ha-wizard-next'));
const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(1100); });
const haDb = { haDbNamesByHost: { h1: ['hadb', 'hadb2'] }, databasesByHost: { h1: [{ dbname: 'hadb' }, { dbname: 'hadb2' }] }, activeDatabasesByHost: { h1: ['hadb', 'hadb2'] }, loggedInDatabases: ['h1:hadb'] };

it('gets a plan, asks for the confirmations it needs, then runs with them and shows the progress', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    expect(current()).toBe('request');
    expect(text()).toContain('Get the plan');
    expect(nextButton().disabled).toBe(true);
    expect(button('Start')).toBeUndefined();

    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running', step_no: 2, step_count: 3, steps: [], output: '' });
    await click(button('Get the plan'));
    const planReq = mocks.start.mock.calls[0][1];
    expect(planReq).toMatchObject({ action: 'plan', checkDbNames: ['hadb', 'hadb2'], newNodes: [{ role: 'slave', host: 'ns1' }] });
    expect(planReq.existingNodes.map((n) => n.host)).toEqual(['hasl1', 'hareplica']);
    expect(planReq).not.toHaveProperty('confirmNewNodeDbRestart');
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-running"]').textContent).toContain('Step 2 / 3');

    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: {
        local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb', 'hadb2'],
        nodes: [], convert: null, confirm_required: ['confirm_new_node_db_restart'],
        new_node_databases: [{ host: 'ns1', running: ['old'], staying_single: ['old'] }],
        node_paths: [], changes: [], warnings: ['Tables without a primary key: hadb2 not checked (not logged in)'],
        steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '' }],
      },
    });
    await poll();
    // The plan is read part by part; its warnings with the checks.
    expect(current()).toBe('plan');
    expect(tid('ha-plan').getAttribute('data-section')).toBe('overview');
    await click(tid('ha-plan-view-checks'));
    expect(text()).toContain('hadb2 not checked');
    await toAgree();
    expect(current()).toBe('agree');
    expect(button('Start').disabled).toBe(true);
    expect(tid('ha-wizard-start-blocked').getAttribute('data-reasons')).toBe('agree');
    await click(tid('ha-plan-confirm-confirm_new_node_db_restart'));
    expect(button('Start').disabled).toBe(false);
    expect(tid('ha-wizard-start-blocked')).toBeNull();

    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run', step_no: 1, step_count: 1, steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'running' }], output: 'go\n' });
    await click(button('Start'));
    const runReq = mocks.start.mock.calls[1][1];
    expect(runReq).toMatchObject({ action: 'run', confirmNewNodeDbRestart: true });
    expect(runReq).not.toHaveProperty('confirmMasterRestart');
    expect(runReq).not.toHaveProperty('checkDbNames');
    await poll();
    expect(current()).toBe('progress');
    expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this serverrunning');
    // The plan is not told as a run; the run is, until it ends, then with the job as it ended.
    expect(onRunChange.mock.calls.map((c) => c[0])).toEqual(['r1']);
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done', steps: [], output: '' });
    await poll();
    expect(onRunChange).toHaveBeenLastCalledWith(null, { ended: expect.objectContaining({ uuid: 'r1', job_status: 'success' }) });
  } finally {
    vi.useRealTimers();
  }
});

it('shows a run as its progress while it goes on, then as its result, its progress looked at again, and an undo as its own progress', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const title = current;
  const q = tid;
  try {
    await toSummary(haDb);
    expect(title()).toBe('request');
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb', 'hadb2'], nodes: [], convert: null, confirm_required: [], node_paths: [], changes: [], warnings: [], steps: [] },
    });
    await click(button('Get the plan'));
    await poll();
    await toAgree();

    const step = { no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '' };
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'run', job_status: 'running', phase: 'run', step_no: 1, step_count: 1, steps: [{ ...step, state: 'running' }], output: 'go\n' });
    await click(button('Start'));
    await poll();
    // Progress: the steps (the log beside them) and Cancel; no undo, and no way back to the steps before.
    expect(title()).toBe('progress');
    expect(q('ha-job-steps')).not.toBeNull();
    expect(q('ha-job-log')).toBeNull();
    await click(q('ha-job-view-log'));
    expect(q('ha-job-log').textContent).toContain('go');
    expect(q('ha-job-cancel').disabled).toBe(false);
    expect(q('ha-job-undo')).toBeNull();
    expect(button('Previous')).toBeUndefined();
    expect(q('ha-wizard-view-progress')).toBeNull();

    // It stops mid-way: the result, with the undo, without the steps and the log.
    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'run', job_status: 'interrupted', phase: 'done', steps: [{ ...step, state: 'failed' }], output: 'go\nboom\n' });
    await poll();
    expect(title()).toBe('result');
    expect(q('ha-job-status').getAttribute('data-status')).toBe('interrupted');
    expect(q('ha-job-steps')).toBeNull();
    expect(q('ha-job-log')).toBeNull();
    expect(q('ha-job-cancel')).toBeNull();
    expect(q('ha-job-undo')).not.toBeNull();

    // Its progress looked at again: the steps and the whole log, Cancel off; then back to the result.
    await click(q('ha-wizard-view-progress'));
    expect(title()).toBe('progress');
    expect(q('ha-job-log').textContent).toContain('boom');
    expect(q('ha-job-cancel').disabled).toBe(true);
    expect(q('ha-job-undo')).toBeNull();
    await click(q('ha-wizard-view-result'));
    expect(title()).toBe('result');

    // The undo goes on as a progress of its own, and ends on the result again.
    mocks.rollback.mockResolvedValue({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'rollback', job_status: 'running', phase: 'rollback', steps: [{ ...step, title: 'Undo', state: 'running' }], output: 'go\nboom\nundo\n' });
    await click(q('ha-job-undo'));
    expect(title()).toBe('undo-progress');
    expect(q('ha-wizard-step-undo-progress')).not.toBeNull();
    expect(q('ha-job-cancel').disabled).toBe(false);
    await poll();
    expect(q('ha-job-log').textContent).toContain('undo');
    mocks.status.mockResolvedValue({ uuid: 'r1', action: 'rollback', job_status: 'rolled_back', phase: 'done', steps: [{ ...step, title: 'Undo', state: 'done' }], output: 'go\nboom\nundo\n' });
    await poll();
    expect(title()).toBe('result');
    expect(q('ha-job-steps')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('shows on which node and path the plan failed', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'fail', phase: 'done', error: 'precheck_failed', message: 'ns1 cannot write: /data/x (/data/x is not writable)', output: '',
      steps: [
        { no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'done' },
        { no: 6, stage: 'S3', id: 'preflight', title: 'Try a transfer and the folders the restore writes', node: 'ns1', db: '', state: 'failed', detail: 'ns1 cannot write: /data/x (/data/x is not writable)' },
      ],
    });
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-failed"] span').textContent).toBe('The plan failed: precheck_failed');
    expect(container.querySelector('[data-testid="ha-plan-failed-ns1"]').textContent)
      .toBe('ns1 · Try a transfer and the folders the restore writes/data/x/data/x is not writable');
    expect(current()).toBe('request');
    expect(nextButton().disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('lists the records an earlier node of the same name left when the plan refuses them while its replication runs', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'fail', phase: 'done', error: 'old_records_in_use', message: 'replication of an earlier node with the same name still runs', output: '', steps: [],
      old_records: [
        { node: 'hamaster', role: 'master', db: 'hadb', host: 'ns1', folder: '/c/hadb_ns1', folder_exists: true, copied_log_path: '/c/hadb_ns1', row: true, replication_running: true },
        { node: 'hasl1', role: 'slave', db: 'hadb', host: 'ns1', folder: '/c/hadb_ns1', folder_exists: false, copied_log_path: '/c/hadb_ns1', row: true, replication_running: false },
      ],
    });
    await click(button('Get the plan'));
    await poll();
    const table = container.querySelector('[data-testid="ha-plan-old-records"]');
    expect(table.querySelector('[data-testid="ha-plan-old-records-hamaster-hadb"]').textContent).toBe('hamasterMasterhadbYesYesYes');
    expect(table.querySelector('[data-testid="ha-plan-old-records-hasl1-hadb"]').textContent).toBe('hasl1SlavehadbNoYesNo');
    expect(table.querySelector('[data-testid="ha-plan-old-records-in-use"]')).not.toBeNull();
    // Only listed here: nothing to agree to or type.
    expect(table.querySelector('input')).toBeNull();
    expect(current()).toBe('request');
    expect(nextButton().disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('asks to agree to remove an earlier node\'s records and for each dba password, sends them with the run only, then drops them', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    const plan = {
      local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null, changes: [],
      steps: [{ no: 4, stage: 'R3', id: 'old_records_check', title: 'Earlier node: check', node: '', db: '' }, { no: 5, stage: 'R3', id: 'old_records_remove', title: 'Earlier node: remove', node: 'hamaster', db: '' }],
      confirm_required: ['confirm_old_records_removal'],
      old_records: [{ node: 'hamaster', role: 'master', db: 'hadb', host: 'ns1', folder: '/c/hadb_ns1', folder_exists: true, copied_log_path: '/c/hadb_ns1', row: true, replication_running: false }],
      dba_password_needed: ['hadb'],
    };
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await click(button('Get the plan'));
    await poll();
    await click(tid('ha-plan-view-steps'));
    expect(tid('ha-plan-steps').textContent).toContain('Earlier node of the same name: clean up');
    await toAgree();
    const box = container.querySelector('[data-testid="ha-plan-old-records"]');
    expect(box.querySelector('[data-testid="ha-plan-old-records-in-use"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-plan-confirm"]')).toBeNull();
    expect(button('Start').disabled).toBe(true);
    await type(box.querySelector('input[data-testid="ha-plan-old-records-dba-hadb"]'), 'dbapw');
    await click(box.querySelector('[data-testid="ha-plan-old-records-confirm"]').closest('label') ?? box.querySelector('[data-testid="ha-plan-old-records-confirm"]'));
    expect(button('Start').disabled).toBe(false);
    expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('dbaPasswords');
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run', steps: [], output: '' });
    await click(button('Start'));
    expect(mocks.start.mock.calls[1][1]).toMatchObject({ action: 'run', confirmOldRecordsRemoval: true, dbaPasswords: [{ db: 'hadb', password: 'dbapw' }] });
    // Not in any browser storage.
    expect(JSON.stringify({ ...localStorage })).not.toContain('dbapw');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('dbapw');
  } finally {
    vi.useRealTimers();
  }
});

it('lists the failed plan checks by node, path and reason when CMS gives them', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'fail', phase: 'done', error: 'precheck_failed', message: 'ns1 cannot write: ...', output: '',
      steps: [{ no: 6, stage: 'S3', id: 'preflight', title: 'Try the folders', node: 'ns1', db: '', state: 'failed', detail: 'ns1 cannot write: ...' }],
      preflight_failures: [
        { node: 'ns1', path: '/d/hadb', reason: 'not_writable', detail: '/d is not writable' },
        { node: 'ns1', path: '/d/ha_add_nodes_backup', reason: 'no_room', detail: '10 bytes free, about 99 needed' },
        { node: 'ns1', path: 'ports', reason: 'port_blocked', detail: 'hamaster -> ns1 UDP 59901 (nothing arrived); ns1 -> hamaster TCP 1523 (refused)' },
      ],
      sa_utilities: 'ns1: hadb (pid 42: loaddb -S hadb)',
    });
    await click(button('Get the plan'));
    await poll();
    // The cause (the utilities that refused it) and the paths and ports, one part at a time.
    expect([...tid('ha-plan-failed-views').querySelectorAll('button')].map((b) => b.getAttribute('data-testid'))).toEqual(['ha-plan-failed-view-cause', 'ha-plan-failed-view-paths']);
    expect(tid('ha-plan-preflight')).toBeNull();
    await click(tid('ha-plan-failed-view-paths'));
    const rows = [...container.querySelectorAll('[data-testid="ha-plan-preflight-ns1"]')].map((r) => r.textContent);
    expect(rows).toEqual([
      'ns1/d/hadbnot writable/d is not writable',
      'ns1/d/ha_add_nodes_backupnot enough room10 bytes free, about 99 needed',
      'ns1portsports blockedhamaster -> ns1 UDP 59901 (nothing arrived)ns1 -> hamaster TCP 1523 (refused)',
    ]);
    // The blocked ports one per line.
    const ports = container.querySelectorAll('[data-testid="ha-plan-preflight-ns1"]')[2].querySelectorAll('td')[3].querySelectorAll('span');
    expect([...ports].map((x) => x.textContent)).toEqual(['hamaster -> ns1 UDP 59901 (nothing arrived)', 'ns1 -> hamaster TCP 1523 (refused)']);
    // The stand-alone utilities that refused it, one per line.
    await click(tid('ha-plan-failed-view-cause'));
    expect([...container.querySelectorAll('[data-testid="ha-plan-sa-utilities"] span')].map((x) => x.textContent))
      .toEqual(['Utilities running in stand-alone mode', 'ns1: hadb (pid 42: loaddb -S hadb)']);
    expect(container.querySelector('[data-testid="ha-plan-failed-ns1"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('says per node why the plan could not reach it over ssh', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', action: 'plan', job_status: 'fail', phase: 'done', error: 'name_unresolved', message: 'ns1: no such host', output: '',
      steps: [{ no: 2, stage: 'S2', id: 'node_check', title: 'Check a new node', node: 'ns1', db: '', state: 'failed', detail: 'getent hosts ns1: not found' }],
    });
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-failed-ns1"]').textContent)
      .toBe('ns1 · Cause: The node name does not resolveTo do: Add the node name to this host\'s /etc/hosts or DNSDetail: getent hosts ns1: not found');
  } finally {
    vi.useRealTimers();
  }
});

it('lists CMS\'s per-node connection results with its own action line', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'fail', phase: 'done', error: 'port_refused', message: 'ns1: port 22 refused', output: '', steps: [],
      node_checks: [
        { node: 'hasl1', code: 'ok' },
        { node: 'ns1', code: 'port_refused', message: 'ns1: port 22 refused', action: 'Start sshd on ns1' },
      ],
    });
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-node-check-hasl1"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-plan-node-check-ns1"]').textContent)
      .toBe('ns1 · Cause: The ssh port refused the connectionTo do: Start sshd on ns1Detail: ns1: port 22 refused');
  } finally {
    vi.useRealTimers();
  }
});

it('names the databases not logged in, whose tables without a primary key cannot be checked', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  await render(haDb);
  expect(container.querySelector('[data-testid="ha-pk-login-hint"]').textContent).toContain('log in first: hadb2');
});

it('finds a run left unfinished on this host and undoes it, asking the passwords of the nodes with undo left', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  const record = {
    uuid: '6b07c56dd9e8893feb27ae8d', action: 'run', startedAt: '2026-11-26T05:00:00Z',
    newNodes: [{ role: 'slave', host: 'haxs1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:s' }, { role: 'replica', host: 'haxr1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:r' }],
    existingNodes: [{ host: 'hasl1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:e' }],
  };
  mocks.jobs.mockResolvedValue([record]);
  mocks.status.mockResolvedValue({
    uuid: record.uuid, action: 'run', job_status: 'interrupted', phase: 'done', steps: [], output: 'log so far',
    unrestored: [{ node: 'haxs1', kind: 'config', path: '/c' }, { node: 'hasl1', kind: 'config', path: '/c' }, { node: 'haxs1', kind: 'dir', path: '/d' }],
  });
  mocks.rollback.mockResolvedValue({ uuid: record.uuid, job_status: 'running' });
  await render(haDb);
  const banner = container.querySelector(`[data-testid="ha-unfinished-${record.uuid}"]`);
  expect(banner.textContent).toContain('haxs1, haxr1');
  expect(banner.textContent).toContain('interrupted');
  await click([...banner.querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  // An ended run opens on its result; its log is in the progress, looked at again from there.
  expect(container.querySelector('[data-testid="ha-job-log"]')).toBeNull();
  await click(button('See the progress again'));
  await click(tid('ha-job-view-log'));
  expect(text()).toContain('log so far');
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
  await click(button('Back to the result'));

  await click(button('Undo'));
  const dialog = document.querySelector('[data-testid="ha-relog-modal"]');
  const labelsShown = [...dialog.querySelectorAll('label')].map((l) => l.textContent.trim());
  expect(labelsShown).toEqual(['haxs1 OS password', 'hasl1 OS password']);
  expect(dialog.textContent).toContain('holds no password');
  for (const input of dialog.querySelectorAll('input[type=password]')) await type(input, `pw-${input.id}`);
  await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Undo'));
  const [, uuid, nodes] = mocks.rollback.mock.calls[0];
  expect(uuid).toBe(record.uuid);
  expect(nodes.newNodes.map((n) => [n.host, Boolean(n.osPassword)])).toEqual([['haxs1', true]]);
  expect(nodes.existingNodes.map((n) => [n.host, Boolean(n.osPassword)])).toEqual([['hasl1', true]]);
});

it('lists a full restart whose old master did not become active, and reaches its undo after the second interruption is agreed', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  const record = { uuid: 'st1', action: 'run', startedAt: '2026-12-11T01:00:00Z', newNodes: [{ role: 'slave', host: 'ns1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:s' }], existingNodes: [{ host: 'hasl1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:e' }] };
  mocks.jobs.mockResolvedValue([record]);
  mocks.status.mockResolvedValue({ uuid: 'st1', action: 'run', job_status: 'fail', error: 'master_start_stalled', phase: 'done', steps: [], output: '' });
  await render(haDb);
  const banner = container.querySelector('[data-testid="ha-unfinished-st1"]');
  expect(banner.textContent).toContain('The old master did not become active');
  await click([...banner.querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  const stalled = container.querySelector('[data-testid="ha-job-stalled"]');
  expect(stalled.querySelector('[data-testid="ha-job-stalled-undo"]').disabled).toBe(true);
  await click(stalled.querySelector('input[type="checkbox"]'));
  expect(stalled.querySelector('[data-testid="ha-job-stalled-undo"]').disabled).toBe(false);
});

it('shows the job that runs on the host when the start is refused as busy, with a way to open it', async () => {
  await toSummary(haDb);
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'busy: job o1 is running', lock_owner: { host: 'cmshost', hostUid: 'h1', uuid: 'o1', task: 'ha_task', job: 'add_nodes', action: 'run', status: 'running' } });
  await click(button('Get the plan'));
  const box = container.querySelector('[data-testid="ha-busy"]');
  expect(box.querySelector('[data-testid="ha-busy-owner"]').textContent).toBe('HA node add (run) · hamaster · running');
  expect(box.querySelector('[data-testid="ha-busy-open"]').textContent).toBe('Open that job');
  // A plan, or a job CMS does not say the action of: not opened as a run.
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', lock_owner: { host: 'cmshost', hostUid: 'h1', uuid: 'o4', task: 'ha_task', job: 'add_nodes', action: 'plan', status: 'running' } });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-busy-owner"]').textContent).toBe('HA node add (plan) · hamaster · running');
  expect(container.querySelector('[data-testid="ha-busy-open"]')).toBeNull();
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', lock_owner: { host: 'cmshost', hostUid: 'h1', uuid: 'o5', task: 'ha_task', job: 'add_nodes', status: 'running' } });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-busy-open"]')).toBeNull();
  // A job only starting, its kind not known yet: told by its task, with no button.
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', lock_owner: { host: 'cmshost', hostUid: 'h1', uuid: 'o2', task: 'ha_task', job: '', status: 'starting' } });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-busy-owner"]').textContent).toBe('ha_task · hamaster · starting');
  expect(container.querySelector('[data-testid="ha-busy-open"]')).toBeNull();
  // Its kind known but still starting: no button either (nothing to open yet).
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', lock_owner: { host: 'cmshost', hostUid: 'h1', uuid: 'o3', task: 'ha_task', job: 'add_nodes', status: 'starting' } });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-busy-owner"]').textContent).toBe('HA node add · hamaster · starting');
  expect(container.querySelector('[data-testid="ha-busy-open"]')).toBeNull();
  // CMS not naming the job: told, with no button.
  mocks.start.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'busy: another job is starting' });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-busy-open"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-busy"]').textContent).toContain('Wait until it ends');
  // Gone with the request it answered, on the way back.
  await click(button('Previous'));
  await click(nextButton());
  expect(container.querySelector('[data-testid="ha-busy"]')).toBeNull();
});

it('lists the jobs CMS says run on the host with NCA\'s record, and the runs of this NCA that ended with what they changed left', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  const record = { uuid: 'j1', action: 'run', startedAt: '2026-12-11T01:00:00Z', newNodes: [{ role: 'slave', host: 'ns1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:s' }], existingNodes: [] };
  // 'old' ended well an hour ago. 'f1' failed ten days ago with what it changed left: CMS lists only the jobs that
  // run, so only this NCA's record finds it, however long ago.
  mocks.jobs.mockResolvedValue([
    record,
    { ...record, uuid: 'old', startedAt: new Date(Date.now() - 3600 * 1000).toISOString() },
    { ...record, uuid: 'f1', startedAt: new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString() },
    { ...record, uuid: 'f2', startedAt: new Date(Date.now() - 11 * 24 * 3600 * 1000).toISOString() },
    { ...record, uuid: 'f3', startedAt: new Date(Date.now() - 12 * 24 * 3600 * 1000).toISOString() },
  ]);
  const changes = [{ node: 'ns1', kind: 'file', path: '/c/cubrid_ha.conf' }, { node: 'hamaster', kind: 'file', path: '/c/cubrid_ha.conf' }, { node: 'ns1', kind: 'folder', path: '/d/hadb' }];
  const ended = {
    f1: { action: 'run', job_status: 'fail', error: 'ssh_failed', undone: 'no', changes, group_down: true },
    // An undo that left one node's file, and one that put everything back but found HA not running.
    f2: { action: 'rollback', job_status: 'rollback_failed', undone: 'partly', changes, unrestored: [{ node: 'hamaster', kind: 'file', path: '/c/cubrid_ha.conf' }] },
    f3: { action: 'run', job_status: 'rollback_failed', undone: 'partly', changes, unrestored: [] },
  };
  // One whose state cannot be read ('old'): counted, not listed.
  mocks.status.mockImplementation(async (_host, uuid) => {
    if (uuid === 'old') throw new Error('no answer');
    return { uuid, ...ended[uuid] };
  });
  mocks.held.mockResolvedValue({
    jobs: [
      { uuid: 'j1', task: 'ha_task', job: 'add_nodes', action: 'run', job_status: 'running', started_at: 1765414800 },
      { uuid: 'j9', task: 'ha_task', job: 'add_nodes', action: 'run', job_status: 'running', started_at: 1765414000 },
      { uuid: 'a1', task: 'ha_task', job: 'other_job', action: 'run', job_status: 'running', started_at: 1765414000 },
      { uuid: 'p7', task: 'ha_task', job: 'add_nodes', action: 'plan', job_status: 'running', started_at: 1765414000 },
    ],
    lock: '',
  });
  await render(haDb);
  // A plan is not a run: not listed.
  expect(container.querySelector('[data-testid="ha-unfinished-p7"]')).toBeNull();
  // The held jobs are not asked one by one; this NCA's other runs are.
  expect(mocks.status.mock.calls.map((c) => c[1])).toEqual(['old', 'f1', 'f2', 'f3']);
  const row = (uuid) => container.querySelector(`[data-testid="ha-unfinished-${uuid}"]`);
  expect(row('j1').textContent).toContain('ns1');
  expect(row('f1').textContent).toContain('HA group stopped');
  expect(row('old')).toBeNull();
  expect(tid('ha-unfinished-unread').textContent).toBe('The state of 1 job(s) could not be read from CMS.');
  expect(tid('ha-unfinished-j1-left')).toBeNull();
  expect(tid('ha-unfinished-f1-left').textContent).toBe('Changes left on: ns1, hamaster');
  expect(tid('ha-unfinished-f1-open')).not.toBeNull();
  expect(tid('ha-unfinished-f2-left').textContent).toBe('Changes left on: hamaster');
  expect(row('f3').textContent).toContain('rollback_failed');
  expect(tid('ha-unfinished-f3-left')).toBeNull();
  // Not started from this NCA: listed, its undo not offered from here.
  expect(row('j9').textContent).toContain('(not started from this NCA)');
  // A kind of job this screen does not know: named as CMS names it, and not opened from here.
  expect(row('a1').textContent).toContain('other_job');
  expect(tid('ha-unfinished-a1-open')).toBeNull();
  expect(tid('ha-unfinished-j9-open')).not.toBeNull();

  mocks.status.mockResolvedValue({ uuid: 'j9', action: 'run', job_status: 'interrupted', phase: 'done', steps: [], output: '' });
  await click([...row('j9').querySelectorAll('button')].find((b) => b.textContent === 'Open'));
  expect(container.querySelector('[data-testid="ha-no-record"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
});

it('keeps the target from going on until the unfinished jobs are read, then shows them first', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.jobs.mockResolvedValue([]);
  let answer;
  mocks.held.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await render(haDb);
  expect(current()).toBe('target');
  expect(tid('ha-wizard-steps').getAttribute('data-jobs-read')).toBe('false');
  expect(tid('ha-jobs-reading')).not.toBeNull();
  expect(tid('ha-wizard-next').disabled).toBe(true);
  await act(async () => answer({ jobs: [{ uuid: 'j1', task: 'ha_task', job: 'add_nodes', action: 'run', job_status: 'running', started_at: 1765414000 }], lock: 'running j1' }));
  expect(tid('ha-wizard-steps').getAttribute('data-jobs-read')).toBe('true');
  expect(current()).toBe('jobs');
});

it('shows the jobs to go on with on a screen of their own before the target, and goes back to it from the target', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.jobs.mockResolvedValue([]);
  mocks.held.mockResolvedValue({ jobs: [{ uuid: 'j1', task: 'ha_task', job: 'add_nodes', action: 'run', job_status: 'running', started_at: 1765414000 }], lock: 'running j1' });
  await render(haDb);
  expect(current()).toBe('jobs');
  expect(tid('ha-wizard-steps').getAttribute('data-jobs-read')).toBe('true');
  expect(tid('ha-wizard-step-jobs')).not.toBeNull();
  expect(tid('ha-unfinished-j1')).not.toBeNull();
  expect(tid('ha-wizard-prev').disabled).toBe(true);
  // The step bar names it first.
  expect(tid('ha-wizard-steps').getAttribute('data-index')).toBe('0');
  await click(tid('ha-wizard-next'));
  expect(current()).toBe('target');
  expect(tid('ha-wizard-steps').getAttribute('data-index')).toBe('1');
  expect(tid('ha-unfinished-j1')).toBeNull();
  await click(tid('ha-wizard-prev'));
  expect(current()).toBe('jobs');
});

it('says on the target, without a screen of jobs, that CMS could not list its held jobs', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.held.mockRejectedValue(new Error('cannot read the jobs folder'));
  await render(haDb);
  expect(current()).toBe('target');
  expect(tid('ha-held-error')).not.toBeNull();
  expect(tid('ha-wizard-prev').disabled).toBe(true);
});

it('reads the plan once it comes, keeps it going back to the request, and asks it again from the agreements', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
    const plan = { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null, confirm_required: [], node_paths: [], changes: [], warnings: [], steps: [] };
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await click(tid('ha-wizard-get-plan'));
    await poll();
    expect(current()).toBe('plan');
    // No node paths in this plan: no part for them.
    expect(tid('ha-plan-view-paths')).toBeNull();
    await click(tid('ha-wizard-prev'));
    expect(current()).toBe('request');
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('ready');
    expect(tid('ha-wizard-next').disabled).toBe(false);
    await click(tid('ha-wizard-next'));
    await toAgree();
    expect(current()).toBe('agree');
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'running', steps: [], output: '' });
    await click(tid('ha-wizard-plan-again'));
    expect(current()).toBe('request');
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('running');
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await poll();
    expect(current()).toBe('plan');
    // Leaving the request backwards drops the plan (its inputs may change).
    await click(tid('ha-wizard-prev'));
    await click(tid('ha-wizard-prev'));
    expect(current()).toBe('options');
    await click(tid('ha-wizard-next'));
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
  } finally {
    vi.useRealTimers();
  }
});

it('lists this NCA\'s runs undone with warnings in the last day, and opens their result', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  const now = Date.now();
  const rec = (uuid, hoursAgo) => ({ uuid, action: 'run', startedAt: new Date(now - hoursAgo * 3600000).toISOString(), newNodes: [{ role: 'slave', host: `n-${uuid}`, sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:s' }], existingNodes: [] });
  mocks.jobs.mockResolvedValue([rec('w1', 2), rec('ok1', 1), rec('stale', 40), rec('h1j', 1)]);
  mocks.held.mockResolvedValue({ jobs: [], lock: '' });
  const sec = (hoursAgo) => Math.floor((now - hoursAgo * 3600000) / 1000);
  const states = {
    w1: { uuid: 'w1', job_status: 'rolled_back', rollback_result: 'rolled_back_with_warnings', rollback_warnings: 'n1: HA does not run', ended_at: sec(1), steps: [], output: '' },
    ok1: { uuid: 'ok1', job_status: 'success', ended_at: sec(1), steps: [], output: '' },
    // Ended more than a day ago: not listed.
    stale: { uuid: 'stale', job_status: 'rolled_back', rollback_result: 'rolled_back_with_warnings', ended_at: sec(30), steps: [], output: '' },
    h1j: { uuid: 'h1j', action: 'run', job_status: 'interrupted', rollback_not_started: 'busy', message: 'x; the rollback did not start (busy: another job runs on this server)', steps: [], output: '' },
  };
  mocks.status.mockImplementation(async (_h, uuid) => states[uuid]);
  await render(haDb);
  const row = (uuid) => container.querySelector(`[data-testid="ha-recent-ended-${uuid}"]`);
  expect(container.querySelector('[data-testid="ha-recent-ended"]').textContent).toContain('Recently ended node add jobs');
  expect(row('w1').textContent).toContain('rolled_back · Every change was undone, with warnings to check');
  expect(row('ok1')).toBeNull();
  expect(row('stale')).toBeNull();
  // A killed job whose rollback did not start: said so in the unfinished list.
  expect(container.querySelector('[data-testid="ha-unfinished-h1j-not-started"]').textContent)
    .toBe('The rollback did not start (Another HA job is running on this host)');
  await click([...row('w1').querySelectorAll('button')].find((b) => b.textContent === 'See the result'));
  expect(tid('ha-job-status').getAttribute('data-status')).toBe('rolled_back');
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
});

it('lists a run just undone with warnings when CMS lists no job, while the HA nodes are still being read', async () => {
  // The heartbeat list never answers: the target step keeps "Reading the HA nodes...".
  mocks.heartbeat.mockReturnValue(new Promise(() => {}));
  const now = Date.now();
  mocks.jobs.mockResolvedValue([{ uuid: 'f2', action: 'run', startedAt: new Date(now - 600000).toISOString(), newNodes: [{ role: 'slave', host: 'haxn', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:s' }], existingNodes: [] }]);
  mocks.held.mockResolvedValue({ jobs: [], lock: '' });
  mocks.status.mockResolvedValue({ uuid: 'f2', job_status: 'rolled_back', rollback_result: 'rolled_back_with_warnings', rollback_warnings: 'n1: HA does not run', ended_at: Math.floor(now / 1000) - 60, steps: [], output: '' });
  await render(haDb);
  expect(current()).toBe('jobs');
  expect(container.querySelector('[data-testid="ha-unfinished"]')).toBeNull();
  const row = container.querySelector('[data-testid="ha-recent-ended-f2"]');
  expect(row.textContent).toContain('rolled_back');
  await click([...row.querySelectorAll('button')].find((b) => b.textContent === 'See the result'));
  expect(tid('ha-job-status').getAttribute('data-status')).toBe('rolled_back');
});

it('shows CMS\'s failure to list its held jobs (jobs folder unreadable) instead of an empty list', async () => {
  mocks.heartbeat.mockReturnValue(new Promise(() => {}));
  mocks.held.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: 'cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied' } } }));
  await render(haDb);
  expect(container.querySelector('[data-testid="ha-held-error"]').textContent)
    .toBe('Cannot read CMS\'s list of HA jobs: cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied');
});

it('says the list failure with CMS\'s text alone (no general failure sentence before it), and NCA\'s records failing too', async () => {
  mocks.heartbeat.mockReturnValue(new Promise(() => {}));
  const note = 'cannot read /home/cubrid/CUBRID/tmp/ha_add_nodes: Permission denied';
  mocks.held.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: `CMS 작업이 실패했습니다. (${note})`, data: { cmsNote: note } } } }));
  mocks.jobs.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { data: { message: 'storage unreadable' } } }));
  await render(haDb);
  expect(container.querySelector('[data-testid="ha-held-error"]').textContent).toBe(`Cannot read CMS's list of HA jobs: ${note}`);
  expect(container.querySelector('[data-testid="ha-records-error"]').textContent).toBe('Cannot read the job records NCA keeps for this host: storage unreadable');
});

it('shows no list failure when CMS lists its held jobs', async () => {
  mocks.heartbeat.mockReturnValue(new Promise(() => {}));
  mocks.held.mockResolvedValue({ jobs: [], lock: '' });
  await render(haDb);
  expect(container.querySelector('[data-testid="ha-held-error"]')).toBeNull();
});

it('says another job runs on the host when the plan ends busy', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', steps: [], output: '', error: 'busy', message: 'another job runs on this server: running o1' });
    await click(button('Get the plan'));
    await poll();
    expect(container.querySelector('[data-testid="ha-plan-busy"]').textContent).toBe('Another HA job is running on this hostanother job runs on this server: running o1Wait until it ends.');
    expect(container.querySelector('[data-testid="ha-plan-busy-open"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('shows no unfinished runs when every one ended', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.jobs.mockResolvedValue([{ uuid: 'u1', action: 'run', startedAt: 't', newNodes: [], existingNodes: [] }]);
  mocks.status.mockResolvedValue({ uuid: 'u1', job_status: 'success', phase: 'done', steps: [] });
  await render(haDb);
  expect(container.querySelector('[data-testid="ha-unfinished"]')).toBeNull();
});

it('shows per node why CMS could not log in, when the plan does not start', async () => {
  await toSummary(haDb);
  mocks.start.mockResolvedValueOnce({
    login_failed: true, error: 'hostkey_mismatch', message: 'hareplica: host key differs', error_action: 'Check why the key changed',
    node_checks: [{ node: 'hareplica', code: 'hostkey_mismatch', message: 'hareplica: host key differs', action: 'Check why the key changed' }, { node: 'ns1', code: 'ok' }],
  });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-login-failed"] span').textContent).toBe('Could not log in to every node: nothing started');
  expect(container.querySelector('[data-testid="ha-login-failed-hareplica"]').textContent)
    .toBe('hareplica · Cause: The host key differs from the one confirmedTo do: Check why the key changedDetail: hareplica: host key differs');
  expect(container.querySelector('[data-testid="ha-login-failed-ns1"]')).toBeNull();
  expect(mocks.status).not.toHaveBeenCalled();
  expect(current()).toBe('request');
  expect(nextButton().disabled).toBe(true);
});

it('shows why CMS refused the plan before the node logins, with CMS\'s fix', async () => {
  await toSummary(haDb);
  mocks.start.mockResolvedValueOnce({ refused: true, error: 'job_dir_unwritable', message: 'cannot open /cubrid/tmp/ha_add_nodes/lock: No space left on device', error_action: 'Check the free space' });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-start-refused"]').textContent)
    .toBe('Cause: CMS cannot write the job folder on this hostTo do: Check the free spaceDetail: cannot open /cubrid/tmp/ha_add_nodes/lock: No space left on device');
  expect(mocks.status).not.toHaveBeenCalled();
  expect(current()).toBe('request');
  expect(nextButton().disabled).toBe(true);
  // The next try starts clean.
  mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running', phase: 'plan', steps: [] });
  await click(button('Get the plan'));
  expect(container.querySelector('[data-testid="ha-start-refused"]')).toBeNull();
});

const haOne = { haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } };
const liveStatus = { uuid: 'r9', job_status: 'running', phase: 'run', steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'running' }], output: '' };
const remount = async () => {
  await act(async () => root.unmount());
  root = createRoot(container);
};

it('shows at once a run found going on when the app opened, by its own state, and releases one that ended', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.status.mockResolvedValue(liveStatus);
  resumeUuid = 'r9';
  // Not among this host's latest runs (or the list unreadable): its own state still decides.
  mocks.jobs.mockRejectedValue(new Error('jobs down'));
  await render(haOne);
  expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this server');
  expect(onRunChange).not.toHaveBeenCalled();

  await remount();
  mocks.jobs.mockResolvedValue([]);
  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'failure', phase: 'done', error: 'not_started', steps: [], output: '' });
  await render(haOne);
  expect(onRunChange).toHaveBeenLastCalledWith(null, { ended: expect.objectContaining({ uuid: 'r9', job_status: 'failure', error: 'not_started' }) });
  expect(container.querySelector('[data-testid="ha-job-steps"]')).toBeNull();

  // A plan going on is not a run: let go, not shown.
  await remount();
  mocks.status.mockResolvedValue({ ...liveStatus, action: 'plan' });
  await render(haOne);
  expect(onRunChange).toHaveBeenLastCalledWith(null, { ended: expect.objectContaining({ uuid: 'r9', action: 'plan' }) });
  expect(container.querySelector('[data-testid="ha-job-steps"]')).toBeNull();
});

it('keeps a resumed run whose state cannot be read, says so after a few tries, and can stop watching it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(heartbeat('master'));
    mocks.jobs.mockResolvedValue([]);
    mocks.status.mockRejectedValue(new Error('no such job: r9'));
    resumeUuid = 'r9';
    await render(haOne);
    expect(onRunChange).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="ha-job-poll-failing"]')).toBeNull();
    for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    const notice = container.querySelector('[data-testid="ha-job-poll-failing"]');
    expect(notice.textContent).toContain("The job's state could not be read 5 times in a row: no such job: r9");
    await click([...notice.querySelectorAll('button')].find((b) => b.textContent === 'Stop watching'));
    // Asked first: it may still run; kept watching when the user says so.
    expect(notice.querySelector('[data-testid="ha-job-stop-confirm"]').textContent).toContain('The job may still be running. Stop watching it here?');
    expect(onRunChange).not.toHaveBeenCalled();
    await click([...notice.querySelectorAll('button')].find((b) => b.textContent === 'Keep watching'));
    expect(notice.querySelector('[data-testid="ha-job-stop-confirm"]')).toBeNull();
    await click([...notice.querySelectorAll('button')].find((b) => b.textContent === 'Stop watching'));
    await click(notice.querySelector('[data-testid="ha-job-stop-yes"]'));
    // Told as no longer watched (it may still run in CMS), not as ended.
    expect(onRunChange).toHaveBeenLastCalledWith(null, { stillRunning: true });
    expect(container.querySelector('[data-testid="ha-job-not-watched"]')).not.toBeNull();
    // Not ended: it stays on its progress, not shown as a result.
    expect(current()).toBe('progress');
    expect(container.querySelector('[data-testid="ha-wizard-view-result"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-job-poll-failing"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('stops asking about a run CMS no longer has, says so once, and releases it without an undo', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.heartbeat.mockResolvedValue(heartbeat('master'));
    mocks.jobs.mockResolvedValue([]);
    mocks.status.mockResolvedValue(liveStatus);
    resumeUuid = 'r9';
    await render(haOne);
    expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this server');
    mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: r9' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(container.querySelectorAll('[data-testid="ha-job-gone"]')).toHaveLength(1);
    // Ended, not only unwatched: the window forgets it.
    expect(onRunChange).toHaveBeenLastCalledWith(null, { ended: expect.objectContaining({ uuid: 'r9', job_status: 'gone' }) });
    // The steps seen so far stay, in the progress; no undo, and no more asking.
    expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
    await act(async () => container.querySelector('[data-testid="ha-wizard-view-progress"]').click());
    expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this server');
    expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
    const asked = mocks.status.mock.calls.length;
    for (let i = 0; i < 3; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(mocks.status.mock.calls.length).toBe(asked);
  } finally {
    vi.useRealTimers();
  }
});

it('shows a run found when the app opened that CMS no longer has as such, and releases it', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.jobs.mockResolvedValue([]);
  mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: r9' });
  resumeUuid = 'r9';
  await render(haOne);
  expect(container.querySelector('[data-testid="ha-job-gone"]').textContent).toBe('CMS has no such job (deleted, or another CMS now). Its status is no longer asked; its run mark and record were cleared.');
  expect(onRunChange).toHaveBeenLastCalledWith(null);
  expect(mocks.status).toHaveBeenCalledTimes(1);
});

it('leaves out of the list the runs CMS no longer has, asks no more about those marked so, and says it once', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.jobs.mockResolvedValue([
    { uuid: 'u1', action: 'run', startedAt: 't', newNodes: [], existingNodes: [] },
    { uuid: 'u2', action: 'run', startedAt: 't', newNodes: [], existingNodes: [], gone: 't2' },
  ]);
  mocks.status.mockResolvedValue({ uuid: 'u1', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: u1' });
  await render(haDb);
  expect(mocks.status).toHaveBeenCalledTimes(1);
  expect(mocks.status.mock.calls[0][1]).toBe('u1');
  expect(container.querySelector('[data-testid="ha-unfinished"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-unfinished-gone"]').textContent).toBe('1 job(s) no longer in CMS (deleted, or another CMS now) were cleared from the list.');
});

it('takes a node IP only as IPv4, and checks the node over ssh at it', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  await render(one);
  await click(nextButton());
  const r = container.querySelector('[data-testid="ha-new-node-1"]');
  await type(labelled(r, 'Host (node name)'), 'ns1');
  await type(labelled(r, 'OS user'), 'cubrid');
  await type(labelled(r, 'OS password'), 'pw');
  await type(labelled(r, 'IP address'), '10.0.0');
  expect(r.textContent).toContain('Not an IPv4 address');
  expect([...r.querySelectorAll('button')].find((b) => b.textContent === 'Check connection').disabled).toBe(true);
  await type(labelled(r, 'IP address'), '10.0.0.21');
  await click([...r.querySelectorAll('button')].find((b) => b.textContent === 'Check connection'));
  expect(mocks.check.mock.calls[0][1]).toEqual({ host: 'ns1', sshPort: 22, osUser: 'cubrid', ip: '10.0.0.21' });
  await click([...r.querySelectorAll('input[type=checkbox]')].find((i) => i.closest('label')?.textContent.includes('server\'s key')));
  expect(mocks.check.mock.calls[1][1]).toMatchObject({ host: 'ns1', ip: '10.0.0.21', hostKeyFingerprint: 'SHA256:ns1' });
  expect(nextButton().disabled).toBe(false);
});

it('drops a connection check\'s answer when the node\'s inputs changed meanwhile', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  let answer;
  mocks.check.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await render(one);
  await click(nextButton());
  const r = container.querySelector('[data-testid="ha-new-node-1"]');
  await type(labelled(r, 'Host (node name)'), 'ns1');
  await type(labelled(r, 'OS user'), 'cubrid');
  const check = [...r.querySelectorAll('button')].find((b) => b.textContent === 'Check connection');
  await click(check);
  await type(labelled(r, 'Host (node name)'), 'ns2');
  await act(async () => answer({ result: 'hostkey_unknown', hostkey_sha256: 'SHA256:ns1', remote_hostname: 'ns1' }));
  expect(r.textContent).not.toContain('SHA256:ns1');
  expect(check.disabled).toBe(false);
});

it('sends the host name handling and the transfer limit, and plans again with the IPs given in the table before running', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    await click(button('Previous'));
    const names = container.querySelector('[data-testid="ha-name-resolution"]');
    expect(names.textContent).toContain('cubrid_hosts.conf on each node and sets use_user_hosts=yes');
    await click([...names.querySelectorAll('button')].find((b) => b.textContent === '/etc/hosts (OS)'));
    expect(names.textContent).toContain('register every node\'s host name on every node before running');
    const limit = container.querySelector('[data-testid="ha-transfer-limit"] input');
    expect(limit.value).toBe('16');
    await type(limit, '1.5');
    expect(nextButton().disabled).toBe(true);
    await type(limit, '0');
    await click(nextButton());

    // The plan stops on a host name it cannot find; its table comes with it.
    const table = [
      { name: 'hamaster', ip: '10.0.0.1', used_by: ['ha_node', 'localhost'], ip_by_node: { hamaster: '10.0.0.1' }, consistent: true, problem: null, message: '' },
      { name: 'ns1', ip: null, used_by: ['ha_node'], ip_by_node: { hamaster: '', ns1: '' }, consistent: true, problem: 'unresolved', message: '' },
    ];
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'hosts_unresolved', message: 'ns1: no node finds it', output: '', steps: [],
      plan: { name_resolution: 'os_hosts', name_resolution_used: 'cubrid_hosts', hosts_table: table, steps: [] } });
    await click(button('Get the plan'));
    expect(mocks.start.mock.calls[0][1]).toMatchObject({ action: 'plan', nameResolution: 'os_hosts', transferLimitMbPerSec: 0 });
    expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('hostsEntries');
    await poll();
    const failed = container.querySelector('[data-testid="ha-plan-failed-hosts"]');
    expect(failed.textContent).toContain('Give or correct the IPs in the table');
    const ip = container.querySelector('[data-testid="ha-plan-failed-hosts-table-ip-ns1"]');
    await type(ip, '10.0.0.');
    expect(button('Get the plan again').disabled).toBe(true);
    await type(ip, '10.0.0.21');
    expect(button('Get the plan again').disabled).toBe(false);

    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], confirm_required: [], changes: [], steps: [],
        name_resolution: 'os_hosts', name_resolution_used: 'cubrid_hosts',
        hosts_table: [table[0], { ...table[1], ip: '10.0.0.21', used_by: ['ha_node', 'request'], ip_by_node: { hamaster: '', ns1: '' }, problem: null }] } });
    await click(button('Get the plan again'));
    expect(mocks.start.mock.calls[1][1].hostsEntries).toEqual([{ name: 'ns1', ip: '10.0.0.21' }]);
    await poll();
    expect(current()).toBe('plan');
    await toAgree();
    expect(button('Start').disabled).toBe(false);

    // A change after the plan (in its host name table) holds the run back until the plan is asked again with it.
    await click(button('Previous'));
    expect(tid('ha-plan-view-hosts').textContent).toBe('Hosts');
    await click(tid('ha-plan-view-hosts'));
    await type(container.querySelector('[data-testid="ha-plan-hosts-ip-ns1"]'), '10.0.0.22');
    expect(container.querySelector('[data-testid="ha-plan-hosts-edited"]')).not.toBeNull();
    await click(tid('ha-plan-view-overview'));
    await toAgree();
    expect(button('Start').disabled).toBe(true);
    expect(tid('ha-wizard-start-blocked').getAttribute('data-reasons')).toBe('stale');
    expect(tid('ha-wizard-start-blocked-stale').textContent).toContain('IPs changed: get the plan again before running.');
    // Straight to where the IPs are corrected.
    await click(tid('ha-wizard-start-blocked-stale-fix'));
    expect(current()).toBe('plan');
    expect(tid('ha-wizard-step-plan').getAttribute('data-tab')).toBe('hosts');
    await type(container.querySelector('[data-testid="ha-plan-hosts-ip-ns1"]'), '10.0.0.21');
    await toAgree();
    expect(button('Start').disabled).toBe(false);

    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run', steps: [], output: '' });
    await click(button('Start'));
    expect(mocks.start.mock.calls[2][1]).toMatchObject({ action: 'run', nameResolution: 'os_hosts', transferLimitMbPerSec: 0, hostsEntries: [{ name: 'ns1', ip: '10.0.0.21' }] });
  } finally {
    vi.useRealTimers();
  }
});

it('sends the service heartbeat choice, and runs the full restart the plan asks for only once agreed', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    await click(button('Previous'));
    const hb = container.querySelector('[data-testid="ha-service-heartbeat"]');
    expect(hb.textContent).toContain('cubrid service start also starts heartbeat');
    await click(container.querySelector('[data-testid="ha-service-heartbeat-no"]'));
    expect(hb.textContent).toContain('run cubrid heartbeat start separately');
    await click(nextButton());

    const full = {
      needed: true, chosen: true, reasons: [{ host: 'hamaster', reasons: ['hosts_added'] }],
      stop_order: ['hareplica', 'hasl1', 'hamaster'], start_order: ['hamaster', 'ns1', 'hasl1', 'hareplica'], rollback_restarts_group: true, nodes: [],
    };
    const autoInfo = (group) => ({
      supported: true, requested: false, rollback_restarts_group: group, rollback_effect: group ? 'stops every node and starts it again' : 'stops the new nodes',
      not_undone: [
        { code: 'master_start_stalled', why: 'the old master did not become active' }, { code: 'rollback_blocked', why: 'a command may still run' },
        { code: 'connection_gone', why: 'the job cannot log in again' },
        { code: 'state_write_failed', why: 'the job folder cannot be written' }, { code: 'changed_after_job', why: 'a file was changed again' },
      ],
    });
    const planOf = (fr, confirm) => ({ local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null,
      confirm_required: confirm, changes: [], steps: [], full_restart: fr, auto_rollback: autoInfo(fr.chosen) });
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan: planOf(full, ['confirm_full_restart']) });
    await click(button('Get the plan'));
    expect(mocks.start.mock.calls[0][1]).toMatchObject({ action: 'plan', serviceHeartbeat: false });
    await poll();
    // How it goes on its own part of the plan; what is agreed with the start.
    await click(tid('ha-plan-view-restart'));
    expect(tid('ha-plan-full-restart').getAttribute('data-part')).toBe('details');
    expect(tid('ha-full-restart-stop').textContent).toContain('hareplica, hasl1, hamaster');
    expect(tid('ha-full-restart-confirm')).toBeNull();
    await toAgree();
    expect(tid('ha-plan-full-restart').getAttribute('data-part')).toBe('agree');
    expect(tid('ha-full-restart-stop')).toBeNull();
    expect(button('Start').disabled).toBe(true);
    await click(container.querySelector('[data-testid="ha-plan-full-restart"] input[type="checkbox"]'));
    expect(button('Start').disabled).toBe(false);
    // The automatic undo: off at first; on, what an undo stops (the group again) and what is not undone, with CMS's reasons.
    const auto = () => container.querySelector('[data-testid="ha-auto-rollback"]');
    expect(auto().querySelector('input').checked).toBe(false);
    expect(auto().querySelector('[data-testid="ha-auto-rollback-group"]')).toBeNull();
    await click(auto().querySelector('input'));
    expect(auto().querySelector('[data-testid="ha-auto-rollback-group"]').textContent).toBe('Undoing may interrupt the service once more.');
    expect(auto().querySelector('[data-testid="ha-auto-rollback-effect"]').textContent).toBe('An undo: stops every node and starts it again');
    expect(auto().querySelector('[data-testid="ha-auto-rollback-not-undone-master_start_stalled"]').textContent)
      .toBe('The old master does not become active in the full restart: the run stops therethe old master did not become active');
    expect(auto().querySelector('[data-testid="ha-auto-rollback-not-undone-rollback_blocked"]')).not.toBeNull();
    expect(auto().querySelector('[data-testid="ha-auto-rollback-not-undone-connection_gone"]').textContent)
      .toBe('The connection to a node was lost: the undo cannot log in to it again and waits for an undo with the passwordsthe job cannot log in again');
    expect(auto().querySelector('[data-testid="ha-auto-rollback-not-undone-state_write_failed"]').textContent)
      .toBe('The job folder on this host cannot be written: nothing is undone until there is room againthe job folder cannot be written');
    expect(auto().querySelector('[data-testid="ha-auto-rollback-not-undone-changed_after_job"]').textContent)
      .toBe('Files the job changed were changed again after it: undone only when you agree to undo over thema file was changed again');

    // No choice to leave it for later: the run takes the agreed restart.
    expect(container.querySelector('[data-testid="ha-full-restart-later"]')).toBeNull();
    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run', steps: [], output: '' });
    await click(button('Start'));
    const run = mocks.start.mock.calls[1][1];
    expect(run).toMatchObject({ action: 'run', confirmFullRestart: true, serviceHeartbeat: false, autoRollback: true });
  } finally {
    vi.useRealTimers();
  }
});

it('leaves no earlier plan to start a run from when the plan asked again does not come, and asks the next one\'s agreements again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    const plan = { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null,
      confirm_required: ['confirm_new_node_db_restart'], changes: [], steps: [] };
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await click(button('Get the plan'));
    await poll();
    await toAgree();
    await click(tid('ha-plan-confirm-confirm_new_node_db_restart'));
    expect(button('Start').disabled).toBe(false);
    const asked = mocks.start.mock.calls.length;

    // Asked again: until its answer comes, the earlier plan is not there to go on with.
    let fail;
    mocks.start.mockReturnValueOnce(new Promise((resolve, reject) => { fail = reject; }));
    await click(button('Get the plan again'));
    expect(current()).toBe('request');
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
    expect(tid('ha-wizard-next').disabled).toBe(true);
    expect(tid('ha-wizard-start')).toBeNull();

    // No answer in time: said on the request, and still nothing to start.
    await act(async () => fail(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' })));
    expect(tid('ha-start-error').textContent).toBe('No answer in time: get the plan again');
    expect(current()).toBe('request');
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
    expect(tid('ha-wizard-next').disabled).toBe(true);
    expect(tid('ha-wizard-start')).toBeNull();
    expect(mocks.start).toHaveBeenCalledTimes(asked + 1);

    // The next plan: what was agreed on the earlier one does not count for it.
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await click(button('Get the plan'));
    await poll();
    await toAgree();
    expect(tid('ha-plan-confirm-confirm_new_node_db_restart').checked).toBe(false);
    expect(button('Start').disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('turns the automatic undo off when the plan asked again no longer offers it, and runs without it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    const planOf = (supported) => ({ local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null,
      confirm_required: [], changes: [], steps: [], auto_rollback: { supported, rollback_restarts_group: false, not_undone: [] } });
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan: planOf(true) });
    await click(button('Get the plan'));
    await poll();
    await toAgree();
    await click(container.querySelector('[data-testid="ha-auto-rollback-check"]'));
    expect(container.querySelector('[data-testid="ha-auto-rollback-check"]').checked).toBe(true);
    expect(container.querySelector('[data-testid="ha-auto-rollback-dropped"]')).toBeNull();

    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '', plan: planOf(false) });
    await click(button('Get the plan again'));
    await poll();
    await toAgree();
    expect(container.querySelector('[data-testid="ha-auto-rollback"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-auto-rollback-dropped"]').textContent).toBe('This plan does not offer the automatic undo, so it was turned off for the run.');

    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run', steps: [], output: '' });
    await click(button('Start'));
    expect(mocks.start.mock.calls[2][1]).toMatchObject({ action: 'run', autoRollback: false });
  } finally {
    vi.useRealTimers();
  }
});

it('says why a plan is refused when new host names need the full restart but HA is not started', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'restart_needed_for_names',
      message: 'the existing nodes hamaster get new host names: they read them only when they start again, and the new node\'s first log copy needs the master to know its name; this is done with the full restart of the HA group, which needs HA started',
      error_action: 'Run again with HA started and without restart_later, and confirm the full restart of the HA group (confirm_full_restart)', output: '', steps: [] });
    await click(button('Get the plan'));
    await poll();
    const refusal = container.querySelector('[data-testid="ha-plan-refusal"]');
    expect(refusal.textContent).toContain('Cause: Existing nodes get new host names, so the whole HA group must restart');
    // In English the what-to-do line is CMS's own (sshLabels.ownTodo false).
    expect(refusal.textContent).toContain('To do: Run again with HA started and without restart_later');
    expect(refusal.textContent).toContain('Detail: the existing nodes hamaster get new host names');
    expect(container.querySelector('[data-testid="ha-plan-failed"]').firstChild.textContent).toBe('The plan failed: restart_needed_for_names');
    expect(current()).toBe('request');
    expect(nextButton().disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('lists the nodes whose account or paths differ from this server in one table when the plan refuses them', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'fail', phase: 'done', error: 'node_env_mismatch', message: 'ns1: $HOME differs', output: '', steps: [],
      node_checks: [{ node: 'ns1', code: 'node_env_mismatch', message: 'ns1: $HOME differs', action: '' }],
      plan: { env_mismatch: [{ host: 'ns1', key: '$HOME', value: '/home/other', local_value: '/home/cubrid' }], steps: [] } });
    await click(button('Get the plan'));
    await poll();
    const table = container.querySelector('[data-testid="ha-plan-env-mismatch"]');
    expect(table.textContent).toContain('The job does not run while one differs.');
    expect(container.querySelector('[data-testid="ha-plan-env-mismatch-ns1"]').textContent).toBe('ns1$HOME/home/other/home/cubrid');
    expect(container.querySelector('[data-testid="ha-plan-node-check-ns1"]')).toBeNull();
    expect(container.querySelector('[data-testid="ha-plan-failed"]').textContent).not.toContain('$HOME differs');
  } finally {
    vi.useRealTimers();
  }
});

it('asks to get the plan again when its answer came late, and looks for a run whose answer came late in CMS\'s list of HA jobs', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    const late = Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' });
    mocks.start.mockRejectedValueOnce(late);
    mocks.held.mockReset();
    mocks.held.mockResolvedValue({ jobs: [] });
    await click(button('Get the plan'));
    expect(text()).toContain('No answer in time: get the plan again');
    expect(container.querySelector('[data-testid="ha-start-late"]')).toBeNull();
    expect(mocks.held).not.toHaveBeenCalled();
    expect(button('Get the plan').disabled).toBe(false);
    // A plan's start does not hold the window.
    expect(onStartingRun).not.toHaveBeenCalledWith(true);

    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null, confirm_required: [], node_paths: [], changes: [], warnings: [], steps: [] },
    });
    await click(button('Get the plan'));
    await poll();
    await toAgree();
    expect(button('Start').disabled).toBe(false);

    // The run, its answer given up by CMS (its timeout note): not in the list at first, then running there.
    mocks.start.mockRejectedValueOnce(Object.assign(new Error('Request failed'), { response: { status: 500, data: { message: 'timeout', data: { cmsNote: 'timeout' } } } }));
    mocks.held.mockResolvedValueOnce({ jobs: [{ uuid: 'p1', task: 'ha_task', job: 'add_nodes', action: 'plan', job_status: 'running' }] })
      .mockResolvedValue({ jobs: [{ uuid: 'r9', task: 'ha_task', job: 'add_nodes', action: 'run', job_status: 'running' }] });
    mocks.status.mockResolvedValue({ uuid: 'r9', job_status: 'running', phase: 'run', step_no: 1, step_count: 1, steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'running' }], output: '' });
    await click(button('Start'));
    expect(container.querySelector('[data-testid="ha-start-late"]').textContent).toBe('No answer in time: looking for the job in CMS\'s list of HA jobs');
    expect(button('Start').disabled).toBe(true);
    // The window is held while the run's start is looked for.
    expect(onStartingRun).toHaveBeenLastCalledWith(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await poll();
    expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this serverrunning');
    expect(onRunChange.mock.calls.map((c) => c[0])).toContain('r9');
    expect(onStartingRun).toHaveBeenLastCalledWith(false);
    // This server did not get the job to keep: said so.
    expect(container.querySelector('[data-testid="ha-job-registry-error"]').textContent)
      .toBe('The job runs, but this server could not keep it (timeout): once this window or the browser is closed, the job list does not show it.');
    expect(mocks.start).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it('shows a kept job as its result without asking CMS, and offers no undo from it', async () => {
  savedJob = {
    uuid: 'k1', action: 'run', job_status: 'fail', phase: 'done', error: 'ssh_failed', undone: 'no',
    changes: [{ node: 'ns1', kind: 'file', path: '/c/cubrid_ha.conf' }],
    steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'failed' }],
    log: 'the end of its log', offset: 4000,
  };
  await render(haOne);
  expect(current()).toBe('result');
  expect(tid('ha-job-status').getAttribute('data-status')).toBe('fail');
  expect(tid('ha-job-undo')).toBeNull();
  expect(tid('ha-no-record')).toBeNull();
  await click(tid('ha-wizard-view-progress'));
  expect(tid('ha-job-steps').textContent).toContain('Check this server');
  for (const call of [mocks.status, mocks.held, mocks.jobs, mocks.heartbeat]) expect(call).not.toHaveBeenCalled();
  expect(onRunChange).not.toHaveBeenCalled();
});
