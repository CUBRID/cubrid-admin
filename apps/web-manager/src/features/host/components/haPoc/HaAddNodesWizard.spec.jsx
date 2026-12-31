import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
// `check`: a node's connection check; `follow`: a check job followed to its end (its poll is haCheckJob's own test).
const mocks = vi.hoisted(() => ({ startInfo: vi.fn(), heartbeat: vi.fn(), check: vi.fn(), checkHost: vi.fn(), checkOptions: vi.fn(), follow: vi.fn(), start: vi.fn(), status: vi.fn(), jobs: vi.fn(), rollback: vi.fn(), held: vi.fn() }));
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
// The host's start info as the store's own read takes it: { ok, value | error, seq }.
vi.mock('../../../database/databaseApi', async (original) => ({ databaseApi: { ...(await original()).databaseApi, readStartInfo: mocks.startInfo } }));
vi.mock('../../../server/monitoringApi', () => ({ monitoringApi: { getHaHeartbeatList: mocks.heartbeat } }));
vi.mock('../../hostApi', () => ({
  hostApi: { haAddNodesCheckNode: mocks.check, haAddNodesCheckServer: mocks.checkHost, haAddNodesCheckOptions: mocks.checkOptions, haAddNodesStart: mocks.start, haAddNodesStatus: mocks.status, haAddNodesJobs: mocks.jobs, haAddNodesRollback: mocks.rollback, haHeldJobs: mocks.held },
}));
vi.mock('./haCheckJob', async (original) => ({ ...(await original()), followCheck: mocks.follow }));
// The reducer the app's store keeps under `database`.
import databaseReducer from '../../../database/databaseCoreSlice';
import { closeHostTabs } from '../../../layout/layoutSlice';
import HaAddNodesWizard from './HaAddNodesWizard';

let container;
let root;
// The window's callback: the live run's uuid, or null; and a run to show at once.
let onRunChange;
let onStartingRun;
let resumeUuid;
// The host's last ended job as the browser kept it, to show as its result.
let savedJob;
// What each check job reports (check.json), by its uuid; without one a check passes with nothing found. A node's
// check job is `n-<host>` and reports that host name unless told otherwise.
let reports;
const passed = (info = {}) => ({ result: 'ok', errors: [], warnings: [], info });

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.jobs.mockResolvedValue([]);
  // A CMS without action jobs by default: the list comes from NCA's records.
  mocks.held.mockRejectedValue(new Error('unknown action'));
  reports = {};
  mocks.checkHost.mockResolvedValue({ uuid: 'host' });
  mocks.checkOptions.mockResolvedValue({ uuid: 'options' });
  mocks.follow.mockImplementation(async (_hostUid, res) => {
    if (!res?.uuid) return { notRun: { error: res?.error, message: res?.message, error_action: res?.error_action, lock_owner: res?.lock_owner } };
    return { report: reports[res.uuid] ?? passed(res.uuid.startsWith('n-') ? { hostname: res.uuid.slice(2), version: '11.4.5', cubrid_databases: '/db' } : { name_resolution: 'os_hosts', name_resolution_auto: 'os_hosts' }) };
  });
  onRunChange = vi.fn();
  onStartingRun = vi.fn();
  resumeUuid = undefined;
  savedJob = undefined;
  buttonRow = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

// The window's bottom row, when the wizard is given one for its buttons.
let buttonRow;
let store;
const mount = (databaseReducerOf) => act(async () => {
  const user = { preferences: { uiLocale: 'en' } };
  // The host connected, as when the wizard opens; its login revoked and given again as the app's host state has it.
  const hostState = { hosts: [{ uid: 'h1', alias: 'hamaster', address: '127.0.0.1', port: 8001 }], authorizedHosts: ['h1'] };
  const host = (state = hostState, action) => {
    if (action.type === 'host/revokeHostLogin') return { ...state, authorizedHosts: state.authorizedHosts.filter((uid) => uid !== action.payload) };
    if (action.type === 'host/loginToHost/fulfilled') return { ...state, authorizedHosts: [action.payload.hostUid] };
    return state;
  };
  store = configureStore({ reducer: { user: () => user, host, database: databaseReducerOf } });
  root.render(<Provider store={store}><HaAddNodesWizard hostUid="h1" onRunChange={onRunChange} onStartingRun={onStartingRun} resumeUuid={resumeUuid} savedJob={savedJob} buttonRow={buttonRow} /></Provider>);
});
// The host's lists as another screen has read them.
const render = (database) => mount(() => database);
// A host whose start info no screen has read (the wizard opened from the host's menu before the host was selected):
// the store's own database state, which only a start-info read fills.
const renderUnread = () => mount(databaseReducer);
const startInfoOf = (dbs, active, haDbNames, seq = 1) => ({ ok: true, seq, value: { dblist: { dbs: dbs.map((dbname) => ({ dbname })) }, activelist: { active: active.map((dbname) => ({ dbname })) }, haDbNames } });
const startInfo = (haDbNames, seq = 1) => startInfoOf(['hadb'], ['hadb'], haDbNames, seq);

const text = () => container.textContent;
const nextButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Next');
// A table's row, by the test id on its first cell.
const rowOf = (id) => container.querySelector(`[data-testid="${id}"]`)?.closest('tr') ?? null;
const row = (name) => rowOf(`ha-target-db-${name}`);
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
  // The start info another screen has read is not asked for again.
  expect(mocks.startInfo).not.toHaveBeenCalled();
  expect(tid('ha-target-mode').getAttribute('data-mode')).toBe('ha');
  expect(rowOf('ha-target-node-hamaster').textContent).toBe('hamaster (this host)Master');
  expect(rowOf('ha-target-node-hasl1').textContent).toBe('hasl1Slave');
  expect(rowOf('ha-target-node-hareplica').textContent).toBe('hareplicaReplica');
  expect(row('hadb').textContent).toBe('hadbrunningactive');
  expect(row('hadb2').textContent).toBe('hadb2stopped-');
  expect(row('other')).toBeNull();
  expect(nextButton().disabled).toBe(false);
});

it('checks this host by itself on an HA node, and holds Next back until a check without errors', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  reports.host = { result: 'fail', errors: [{ code: 'ha_not_running', node: 'hamaster', message: 'heartbeat is stopped', action: 'start it' }], warnings: [{ code: 'pk_not_logged_in', node: 'hamaster', message: 'hadb2: not logged in' }], info: {} };
  await render(haDb);
  expect(mocks.checkHost).toHaveBeenCalledTimes(1);
  expect(mocks.checkHost).toHaveBeenCalledWith('h1', { checkDbNames: ['hadb', 'hadb2'] });
  expect(tid('ha-target-checks').getAttribute('data-state')).toBe('done');
  expect(tid('ha-target-checks-error-0').getAttribute('data-code')).toBe('ha_not_running');
  expect(tid('ha-target-checks-warning-0').getAttribute('data-code')).toBe('pk_not_logged_in');
  // An error holds Next back, and the check is offered again.
  expect(nextButton().disabled).toBe(true);
  expect(tid('ha-target-check').disabled).toBe(false);
  // Warnings alone do not: checked again without the error, it goes on, with nothing more to ask.
  reports.host = { result: 'ok', errors: [], warnings: [{ code: 'pk_not_logged_in', node: 'hamaster', message: 'hadb2: not logged in' }], info: {} };
  await click(tid('ha-target-check'));
  expect(mocks.checkHost).toHaveBeenCalledTimes(2);
  expect(tid('ha-target-checks-warning-0').getAttribute('data-code')).toBe('pk_not_logged_in');
  expect(nextButton().disabled).toBe(false);
  expect(tid('ha-target-check')).toBeNull();
});

it('says why this host\'s check did not run and offers it again', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.checkHost.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'busy', lock_owner: { uuid: 'o1', job: 'add_nodes', action: 'run', status: 'running' } });
  await render(haDb);
  expect(tid('ha-target-checks').getAttribute('data-state')).toBe('notRun');
  expect(tid('ha-target-checks-reason').textContent).toBe('Another HA job is running on this host');
  expect(tid('ha-target-checks').textContent).toContain('running / run');
  expect(nextButton().disabled).toBe(true);
  await click(tid('ha-target-check'));
  expect(mocks.checkHost).toHaveBeenCalledTimes(2);
  expect(tid('ha-target-checks').getAttribute('data-state')).toBe('done');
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
  expect(rowOf('ha-target-node-hasl1').textContent).toBe('hasl1 (this host)Slave');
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
  expect(tid('ha-target-mode').getAttribute('data-mode')).toBe('single');
  // Nothing is checked before the databases are picked.
  expect(mocks.checkHost).not.toHaveBeenCalled();
  expect(tid('ha-target-check')).toBeNull();
  const box = (name) => row(name).querySelector('input[type=checkbox]');
  const consent = (label) => [...container.querySelectorAll('input[type=checkbox]')].find((i) => i.closest('label')?.textContent.includes(label));
  const plan = () => container.querySelector('[data-testid="ha-convert-plan"]').textContent;
  expect(box('down').disabled).toBe(false);
  expect(nextButton().disabled).toBe(true);

  await click(box('db1'));
  expect(plan()).toContain('Single DB → promote to HA master');
  expect(plan()).toContain('Into HA:db1');
  expect(plan()).toContain('Restart (every running database):db1, db2');
  expect(plan()).toContain('Of those, back as single databases:db2');
  expect(plan()).toContain('Stay single:db2, down');
  await click(consent('promote to HA master'));
  expect(nextButton().disabled).toBe(true);
  await click(consent('not picked restart too'));
  // The host's check is asked for here, with the databases picked: not past this step before it passed.
  expect(nextButton().disabled).toBe(true);
  await click(tid('ha-target-check'));
  expect(mocks.checkHost).toHaveBeenCalledWith('h1', { dbNames: ['db1'], checkDbNames: ['db1'] });
  expect(tid('ha-target-checks').getAttribute('data-state')).toBe('done');
  expect(nextButton().disabled).toBe(false);

  await click(box('down'));
  expect(plan()).toContain('Into HA:db1, down');
  expect(consent('promote to HA master').checked).toBe(false);
  expect(nextButton().disabled).toBe(true);
  // The check was of the other pick: no longer shown.
  expect(tid('ha-target-checks')).toBeNull();
});

it('on a single server, needs one agreement only when every running database is picked', async () => {
  await render({
    haDbNamesByHost: { h1: [] },
    databasesByHost: { h1: [{ dbname: 'db1' }, { dbname: 'db2' }] },
    activeDatabasesByHost: { h1: ['db1'] },
  });
  await click(row('db1').querySelector('input[type=checkbox]'));
  expect(container.querySelector('[data-testid="ha-convert-plan"]').textContent).not.toContain('back as single');
  expect(tid('ha-convert-other-confirm')).toBeNull();
  await click(tid('ha-convert-confirm'));
  await click(tid('ha-target-check'));
  expect(nextButton().disabled).toBe(false);
});

it('asks for the host start info itself when no screen has read it, and goes on once it comes', async () => {
  let answer;
  mocks.startInfo.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  await renderUnread();
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  expect(mocks.startInfo).toHaveBeenCalledWith('h1', { fresh: false });
  expect(text()).toContain('Reading the HA nodes');
  expect(text()).not.toContain('Mode:');
  expect(tid('ha-target-reread')).toBeNull();
  expect(nextButton().disabled).toBe(true);
  await act(async () => answer(startInfo(['hadb'])));
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  expect(mocks.heartbeat).toHaveBeenCalledWith('h1');
  expect(tid('ha-target-mode').getAttribute('data-mode')).toBe('ha');
  expect(row('hadb').textContent).toBe('hadbrunningactive');
  expect(mocks.checkHost).toHaveBeenCalledTimes(1);
  expect(tid('ha-target-error')).toBeNull();
});

it('shows why the host start info did not come, and asks again only when told to', async () => {
  mocks.startInfo.mockResolvedValue({ ok: false, seq: 1, error: new Error('timeout of 60000ms exceeded') });
  await renderUnread();
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  expect(tid('ha-target-error').textContent).toBe("Cannot read the host's database information: timeout of 60000ms exceeded");
  expect(text()).not.toContain('Reading the HA nodes');
  expect(nextButton().disabled).toBe(true);
  mocks.startInfo.mockResolvedValue(startInfo([], 2));
  await click(tid('ha-target-reread'));
  expect(mocks.startInfo).toHaveBeenCalledTimes(2);
  expect(tid('ha-target-mode').getAttribute('data-mode')).toBe('single');
  expect(tid('ha-target-error')).toBeNull();
  expect(tid('ha-target-reread')).toBeNull();
});

it('shows why the first start info did not come also when the host\'s login was revoked meanwhile', async () => {
  let fail;
  mocks.startInfo.mockReturnValue(new Promise((resolve) => { fail = resolve; }));
  await renderUnread();
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  await sessionExpires();
  await act(async () => fail({ ok: false, seq: 1, error: new Error('no answer') }));
  expect(tid('ha-reading')).toBeNull();
  expect(tid('ha-target-error')).not.toBeNull();
  expect(tid('ha-target-reread')).not.toBeNull();
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
});

it('does not stay reading when the start info answered after the host was closed', async () => {
  let answer;
  mocks.startInfo.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await renderUnread();
  await act(async () => store.dispatch(closeHostTabs('h1')));
  await act(async () => answer(startInfo(['hadb'])));
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  expect(tid('ha-target-error').textContent).toBe("Cannot read the host's database information: The request could not be completed.");
  expect(text()).not.toContain('Reading the HA nodes');
  expect(tid('ha-target-reread')).not.toBeNull();
});

it('shows why the HA nodes could not be read, and reads them again only when told to', async () => {
  mocks.heartbeat.mockRejectedValue(new Error('no answer from the host'));
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
  expect(tid('ha-target-error').textContent).toBe('Cannot read the list of HA nodes: no answer from the host');
  expect(text()).not.toContain('Reading the HA nodes');
  expect(mocks.checkHost).not.toHaveBeenCalled();
  expect(nextButton().disabled).toBe(true);
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  await click(tid('ha-target-reread'));
  expect(mocks.heartbeat).toHaveBeenCalledTimes(2);
  expect(mocks.startInfo).not.toHaveBeenCalled();
  expect(tid('ha-target-mode').getAttribute('data-mode')).toBe('ha');
  expect(rowOf('ha-target-node-hasl1').textContent).toBe('hasl1Slave');
  expect(mocks.checkHost).toHaveBeenCalledTimes(1);
  expect(tid('ha-target-error')).toBeNull();
  expect(tid('ha-target-reread')).toBeNull();
});

const type = (input, value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
// A node's connection check: the first round answers with its key, the second (the key confirmed, with the
// password) starts the node's check job.
async function okCheck(_h, body) {
  const key = { hostkey_type: 'ecdsa', hostkey_sha256: `SHA256:${body.host}` };
  return body.hostKeyFingerprint ? { uuid: `n-${body.host}`, ...key } : { result: 'hostkey_unknown', ...key };
}
// The new node `n`'s card filled in, its connection checked and its key confirmed.
const fillNewNode = async (n, host) => {
  const X = `ha-new-node-${n}-ssh`;
  await type(tid(`${X}-host`), host);
  await type(tid(`${X}-osUser`), 'cubrid');
  await type(tid(`${X}-osPassword`), 'pw');
};
const confirmNewNode = async (n, host) => {
  const X = `ha-new-node-${n}-ssh`;
  await fillNewNode(n, host);
  await click(tid(`${X}-check`));
  await click(tid(`${X}-accept-key`));
};

it("shows on a node's card only that node's warnings, not this host's again, and every error", async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  const info = (hostname) => ({ hostname, version: '11.4.5', cubrid_databases: '/db' });
  const ofHost = [
    { code: 'backup_on_replica', node: 'hamaster', message: 'the backup source hamaster is a replica' },
    { code: 'manager_auto_jobs', node: 'hamaster', message: 'hadb has automatic backup set in the manager' },
  ];
  reports['n-ns1'] = { result: 'ok', errors: [], warnings: [ofHost[0], { code: 'env_differs', node: 'ns1', message: 'ns1: CUBRID differs from this server' }, ofHost[1]], info: info('ns1') };
  reports['n-ns2'] = { result: 'ok', errors: [], warnings: ofHost, info: info('ns2') };
  reports['n-ns3'] = { result: 'fail', errors: [{ code: 'precheck_failed', node: 'hamaster', message: 'this server is not ready', action: 'Check this server' }], warnings: ofHost, info: info('ns3') };
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  const X = 'ha-new-node-1-ssh-checks';
  const rows = (kind) => [...container.querySelectorAll(`[data-testid^="${X}-${kind}-"]`)].map((el) => el.getAttribute('data-code'));

  await confirmNewNode(1, 'ns1');
  expect(rows('warning')).toEqual(['env_differs']);
  expect(tid(X).textContent).toContain('Warnings: 1');
  expect(tid(X).textContent).not.toContain('hamaster');
  // Warnings do not hold Next back.
  expect(nextButton().disabled).toBe(false);

  // Only this host's warnings: nothing of this node to show.
  await confirmNewNode(1, 'ns2');
  expect(rows('warning')).toEqual([]);
  expect(tid(`${X}-title`).textContent).toContain('Passed');

  // An error stays whichever node it names.
  await confirmNewNode(1, 'ns3');
  expect(rows('error')).toEqual(['precheck_failed']);
  expect(rows('warning')).toEqual([]);
  // An error does, until the node is checked again without one.
  expect(nextButton().disabled).toBe(true);
  expect(tid('ha-new-node-1-ssh-check').disabled).toBe(false);
  reports['n-ns3'] = { result: 'ok', errors: [], warnings: ofHost, info: info('ns3') };
  await click(tid('ha-new-node-1-ssh-check'));
  await click(tid('ha-new-node-1-ssh-accept-key'));
  expect(rows('error')).toEqual([]);
  expect(nextButton().disabled).toBe(false);
});

it('holds Next back on the existing nodes while one of their checks has an error', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  reports['n-hasl1'] = { result: 'fail', errors: [{ code: 'node_env_mismatch', node: 'hasl1', message: 'hasl1: the account differs', action: '' }], warnings: [], info: { hostname: 'hasl1', version: '11.4.5', cubrid_databases: '/db' } };
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(nextButton());
  await type(tid('ha-bulk-existing-os-user'), 'cubrid');
  await type(tid('ha-bulk-existing-os-password'), 'pw');
  await click(tid('ha-bulk-existing-fill'));
  await click(tid('ha-bulk-existing-check'));
  await confirmPeers();
  expect(current()).toBe('existing');
  expect(nextButton().disabled).toBe(true);
  // The node is checked again on its own card (hasl1, the first in the list), without the error this time.
  delete reports['n-hasl1'];
  const card = (part) => tid(`ha-peer-hasl1-${part}`);
  await click([...container.querySelectorAll('[data-testid^="ha-peers-item-"]')].find((b) => b.getAttribute('data-testid') !== 'ha-peers-item-bulk'));
  expect(card('checks').querySelector('[data-code="node_env_mismatch"]')).not.toBeNull();
  expect(card('check').disabled).toBe(false);
  await click(card('check'));
  await click(card('accept-key'));
  expect(card('checks').querySelector('[data-code="node_env_mismatch"]')).toBeNull();
  expect(nextButton().disabled).toBe(false);
});

// The app clears every host's lists when a host's login is revoked: an expired session that logs in again, or
// another host disconnected (the wizard's window stays).
const renderCleared = (database) => mount((state = { ...databaseReducer(undefined, { type: '@@init' }), ...database }, action) => databaseReducer(action.type === 'host/revokeHostLogin' ? undefined : state, action));
const sessionExpires = async () => {
  await act(async () => { store.dispatch({ type: 'host/revokeHostLogin', payload: 'h1' }); });
  expect(store.getState().database.haDbNamesByHost?.h1).toBeUndefined();
};
const loggedInAgain = () => act(async () => { store.dispatch({ type: 'host/loginToHost/fulfilled', payload: { hostUid: 'h1' } }); });
// The same lists read again once the host is logged in again: one more start info, nothing else.
const readAgain = async (before, answer) => {
  mocks.startInfo.mockResolvedValue(answer);
  await loggedInAgain();
  expect(store.getState().database.haDbNamesByHost.h1).toEqual(answer.value.haDbNames);
  expect(asked()).toEqual([before[0] + 1, ...before.slice(1)]);
};
const asked = () => [mocks.startInfo, mocks.heartbeat, mocks.check, mocks.checkHost, mocks.checkOptions, mocks.start].map((m) => m.mock.calls.length);

it("keeps the existing nodes as typed and checked when the host's expired session logs in again, asking nothing again", async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  await renderCleared({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(nextButton());
  await type(tid('ha-bulk-existing-os-user'), 'cubrid');
  await type(tid('ha-bulk-existing-os-password'), 'pw');
  await click(tid('ha-bulk-existing-fill'));
  await click(tid('ha-bulk-existing-check'));
  await confirmPeers();
  expect(nextButton().disabled).toBe(false);
  const before = asked();

  const kept = () => {
    expect(current()).toBe('existing');
    expect(tid('ha-peer-hareplica-osUser').value).toBe('cubrid');
    expect(tid('ha-peer-hareplica-checks').getAttribute('data-state')).toBe('done');
    expect(nextButton().disabled).toBe(false);
  };
  await sessionExpires();
  kept();
  expect(asked()).toEqual(before);
  await readAgain(before, startInfo(['hadb']));
  kept();
});

it('reads the start info once when the host is logged in again, and once more only at the next login', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  await renderCleared({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  expect(row('hadb').textContent).toBe('hadbrunningactive');
  expect(mocks.startInfo).not.toHaveBeenCalled();

  // Nothing is asked of a host whose login is revoked, however often; the read fails once it is logged in again:
  // not asked a second time, nothing said, the lists as kept.
  mocks.startInfo.mockResolvedValue({ ok: false, seq: 1, error: new Error('no answer') });
  await sessionExpires();
  await sessionExpires();
  expect(mocks.startInfo).not.toHaveBeenCalled();
  await loggedInAgain();
  await loggedInAgain();
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  expect(mocks.startInfo).toHaveBeenLastCalledWith('h1', { fresh: false });
  expect(tid('ha-target-error')).toBeNull();
  expect(row('hadb').textContent).toBe('hadbrunningactive');

  // The next login reads it: the database stopped meanwhile is shown so, the HA nodes are not read again.
  mocks.startInfo.mockResolvedValue({ ok: true, seq: 2, value: { dblist: { dbs: [{ dbname: 'hadb' }] }, activelist: { active: [] }, haDbNames: ['hadb'] } });
  await sessionExpires();
  await loggedInAgain();
  expect(mocks.startInfo).toHaveBeenCalledTimes(2);
  expect(store.getState().database.haDbNamesByHost.h1).toEqual(['hadb']);
  expect(row('hadb').textContent).toBe('hadbstoppedactive');
  expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
});

it("reads the start info at once when another host's revoked login cleared the lists", async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.startInfo.mockResolvedValue(startInfo(['hadb']));
  await renderCleared({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await act(async () => { store.dispatch({ type: 'host/revokeHostLogin', payload: 'h2' }); });
  expect(mocks.startInfo).toHaveBeenCalledTimes(1);
  expect(store.getState().database.haDbNamesByHost.h1).toEqual(['hadb']);
  expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
});

it("keeps a single server's databases and picks when the host's expired session logs in again", async () => {
  await renderCleared({ haDbNamesByHost: { h1: [] }, databasesByHost: { h1: [{ dbname: 'db1' }, { dbname: 'db2' }] }, activeDatabasesByHost: { h1: ['db1'] } });
  await click(row('db1').querySelector('input[type=checkbox]'));
  await click(tid('ha-convert-confirm'));
  await click(tid('ha-target-check'));
  expect(nextButton().disabled).toBe(false);
  const before = asked();

  const kept = () => {
    expect(row('db1').querySelector('input[type=checkbox]').checked).toBe(true);
    expect(row('db2')).not.toBeNull();
    expect(tid('ha-target-checks').getAttribute('data-state')).toBe('done');
    expect(nextButton().disabled).toBe(false);
  };
  await sessionExpires();
  kept();
  expect(asked()).toEqual(before);
  await readAgain(before, startInfoOf(['db1', 'db2'], ['db1'], []));
  kept();
});

it('adds several new nodes, each with its role, and fills the existing nodes from the HA settings, fixed', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());

  const fill = confirmNewNode;
  await fill(1, 'ns1');
  // The first round sends the role and no password; the second the password and the key, and the node's check follows.
  expect(mocks.check.mock.calls.map(([, b]) => b)).toEqual([
    { host: 'ns1', sshPort: 22, osUser: 'cubrid', role: 'slave' },
    { host: 'ns1', sshPort: 22, osUser: 'cubrid', role: 'slave', osPassword: 'pw', hostKeyFingerprint: 'SHA256:ns1' },
  ]);
  expect(tid('ha-new-node-1-ssh-result').getAttribute('data-result')).toBe('ok');
  expect(tid('ha-new-node-1-ssh-checks').getAttribute('data-state')).toBe('done');
  expect(tid('ha-new-nodes-item-1').getAttribute('data-state')).toBe('confirmed');
  expect(nextButton().disabled).toBe(false);
  await click(tid('ha-new-node-add'));
  await click(tid('ha-new-node-2-role-replica').querySelector('input'));
  expect(nextButton().disabled).toBe(true);
  await fill(2, 'ns1');
  expect(tid('ha-new-nodes-duplicate')).not.toBeNull();
  expect(nextButton().disabled).toBe(true);
  await fill(2, 'hareplica');
  expect(tid('ha-new-nodes-taken')).not.toBeNull();
  await fill(2, 'nr1');
  expect(mocks.check.mock.calls.at(-1)[1]).toMatchObject({ host: 'nr1', role: 'replica' });
  expect(nextButton().disabled).toBe(false);
  // What was entered so far, above the step.
  expect(tid('ha-wizard-summary-new-nodes').textContent).toContain('ns1 (Slave)');
  expect(tid('ha-wizard-summary-new-nodes').textContent).toContain('nr1 (Replica)');
  await click(nextButton());

  expect(text()).toContain('Needed to register the new nodes on every existing node');
  // The existing nodes from the HA settings, each card with its host fixed; every node at once first.
  expect(tid('ha-peers-item-bulk').getAttribute('data-selected')).toBe('true');
  expect(tid('ha-peers-item-hasl1').getAttribute('data-state')).toBe('todo');
  await click(tid('ha-peers-item-hasl1'));
  expect([tid('ha-peer-hasl1-host').value, tid('ha-peer-hasl1-host').disabled]).toEqual(['hasl1', true]);
  await click(tid('ha-peers-item-hareplica'));
  expect([tid('ha-peer-hareplica-host').value, tid('ha-peer-hareplica-host').disabled]).toEqual(['hareplica', true]);
  expect(tid('ha-wizard-summary-existing').textContent).toContain('hasl1 (Slave)');
  expect(tid('ha-wizard-summary-existing').textContent).toContain('hareplica (Replica)');
  expect(nextButton().disabled).toBe(true);
});

it('says a new node\'s name that is not its uname -n under the list, also while another node is shown', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  reports['n-ns1'] = passed({ hostname: 'ns1.lan' });
  await render({ haDbNamesByHost: { h1: ['hadb'] }, databasesByHost: { h1: [{ dbname: 'hadb' }] }, activeDatabasesByHost: { h1: ['hadb'] } });
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(tid('ha-new-node-add'));
  expect(tid('ha-new-nodes-item-2').getAttribute('data-selected')).toBe('true');
  await confirmNewNode(2, 'nr1');
  expect(tid('ha-new-node-1')).toBeNull();
  expect(tid('ha-new-node-1-name-mismatch').textContent).toBe("ns1: This node's hostname is ns1.lan. Enter ns1.lan as the hostname.");
  expect(nextButton().disabled).toBe(true);
});

it('takes a row added by mistake off the list, from a node\'s card and from the entry for all, so Next works again', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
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
  await type(tid('ha-bulk-existing-os-user'), 'cubrid');
  await type(tid('ha-bulk-existing-os-password'), 'pw');
  await click(tid('ha-bulk-existing-fill'));
  mocks.check.mockClear();
  await click(tid('ha-bulk-existing-check'));
  // The first round only: no password, no key.
  expect(mocks.check).toHaveBeenCalledTimes(10);
  expect(mocks.check.mock.calls.every(([, b]) => !b.osPassword && !b.hostKeyFingerprint && !b.role)).toBe(true);
  expect(nextButton().disabled).toBe(true);

  // Each key on its own node's card.
  expect(container.querySelectorAll('[data-testid^="ha-peers-item-"][data-state="todo"]')).toHaveLength(10);
  await confirmPeers();
  expect(container.querySelectorAll('[data-testid^="ha-peers-item-"][data-state="confirmed"]')).toHaveLength(10);
  expect(bulk.textContent).toContain('Confirmed 10 / 10');
  expect(nextButton().disabled).toBe(false);
});

const toSummary = async (database, beat = heartbeat('master'), renderWith = render) => {
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.check.mockImplementation(okCheck);
  await renderWith(database);
  await click(nextButton());
  await confirmNewNode(1, 'ns1');
  await click(nextButton());
  // hasl1, hareplica
  await type(tid('ha-bulk-existing-os-user'), 'cubrid');
  await type(tid('ha-bulk-existing-os-password'), 'pw');
  await click(tid('ha-bulk-existing-fill'));
  await click(tid('ha-bulk-existing-check'));
  await confirmPeers();
  // The options (their check runs by itself), then the request.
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
    mocks.status.mockResolvedValueOnce({
      uuid: 'p1', job_status: 'running', step_no: 2, step_count: 3, output: '', steps: [
        { no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'done' },
        { no: 2, stage: 'S2', id: 'other_check', title: 'Look at the node', node: 'ns1', db: '', state: 'running' },
        { no: 3, stage: 'S9', id: 'backup', title: 'Back up', node: '', db: '', state: 'pending' },
      ],
    });
    await click(button('Get the plan'));
    const planReq = mocks.start.mock.calls[0][1];
    expect(planReq).toMatchObject({ action: 'plan', checkDbNames: ['hadb', 'hadb2'], newNodes: [{ role: 'slave', host: 'ns1' }] });
    expect(planReq.existingNodes.map((n) => n.host)).toEqual(['hasl1', 'hareplica']);
    expect(planReq).not.toHaveProperty('confirmNewNodeDbRestart');
    await poll();
    // The check it is on, without a count (the list is of the run's steps).
    expect(container.querySelector('[data-testid="ha-plan-running"]').textContent).toBe('Making the planLook at the node');

    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: {
        local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb', 'hadb2'],
        nodes: [], convert: null, confirm_required: ['confirm_new_node_db_restart'],
        new_node_databases: [{ host: 'ns1', running: ['old'], staying_single: ['old'] }],
        node_paths: [], changes: [], warnings: ['Tables without a primary key: hadb2 not checked (not logged in)'],
        steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '' }, { no: 2, stage: 'S9', id: 'backup', title: 'Back up', node: '', db: 'hadb' }],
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
    expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this server');
    expect(tid('ha-job-steps-1').getAttribute('data-state')).toBe('running');
    // Counted to the plan's steps, while CMS's list has the first one only.
    expect(tid('ha-job-step-of').textContent).toBe('Step 1 / 2');
    // The plan is not told as a run; the run is, until it ends, then with the job as it ended.
    expect(onRunChange.mock.calls.map((c) => c[0])).toEqual(['r1']);
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'success', phase: 'done', steps: [], output: '' });
    await poll();
    expect(onRunChange).toHaveBeenLastCalledWith(null, { ended: expect.objectContaining({ uuid: 'r1', job_status: 'success' }) });
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the plan when the host's expired session logs in again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb, heartbeat('master'), renderCleared);
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: {
        local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb', 'hadb2'],
        nodes: [], convert: null, confirm_required: [], new_node_databases: [], node_paths: [], changes: [], warnings: [],
        steps: [{ no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '' }],
      },
    });
    await click(button('Get the plan'));
    await poll();
    expect(current()).toBe('plan');
    const before = asked();

    await sessionExpires();
    await poll();
    expect(current()).toBe('plan');
    expect(tid('ha-plan')).not.toBeNull();
    expect(asked()).toEqual(before);
    await readAgain(before, startInfoOf(['hadb', 'hadb2'], ['hadb', 'hadb2'], ['hadb', 'hadb2']));
    await poll();
    expect(current()).toBe('plan');
    expect(tid('ha-plan')).not.toBeNull();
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
        { no: 6, stage: 'S3', id: 'preflight_new', title: 'Try a transfer and the folders the restore writes', node: 'ns1', db: '', state: 'failed', detail: 'ns1 cannot write: /data/x (/data/x is not writable)' },
      ],
    });
    await click(button('Get the plan'));
    await poll();
    expect(tid('ha-plan-failed').textContent).toContain('The plan failedprecheck_failed');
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
    expect(rowOf('ha-plan-old-records-hamaster-hadb').textContent).toBe('hamasterMasterhadbYesYesYes');
    expect(rowOf('ha-plan-old-records-hasl1-hadb').textContent).toBe('hasl1SlavehadbNoYesNo');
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
    expect(button('Start').disabled).toBe(true);
    await type(tid('ha-plan-old-records-dba-hadb'), 'dbapw');
    // Agreed with the other agreements, not in the table.
    expect(tid('ha-plan-confirm').contains(tid('ha-plan-old-records-confirm'))).toBe(true);
    await click(tid('ha-plan-old-records-confirm'));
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
      steps: [{ no: 6, stage: 'S3', id: 'preflight_new', title: 'Try the folders', node: 'ns1', db: '', state: 'failed', detail: 'ns1 cannot write: ...' }],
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
      steps: [{ no: 2, stage: 'S2', id: 'node_check_new', title: 'Check a new node', node: 'ns1', db: '', state: 'failed', detail: 'getent hosts ns1: not found' }],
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
  expect(tid('ha-job-stalled')).not.toBeNull();
  expect(tid('ha-job-stalled-undo').disabled).toBe(true);
  await click(tid('ha-job-stalled-confirm'));
  expect(tid('ha-job-stalled-undo').disabled).toBe(false);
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

// From the agreements back to the options.
const backToOptions = async () => {
  for (let i = 0; i < 3; i += 1) await click(tid('ha-wizard-prev'));
  expect(current()).toBe('options');
};

it('reads the plan once it comes, keeps it while going back and forth, and drops it once the request changed', async () => {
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
    // A plan that came is not asked for again: no button for it, here or with the agreements.
    expect(tid('ha-wizard-get-plan')).toBeNull();
    expect(tid('ha-wizard-next').disabled).toBe(false);
    await click(tid('ha-wizard-next'));
    await toAgree();
    expect(current()).toBe('agree');
    expect(button('Get the plan again')).toBeUndefined();

    // Back to the options and forth with nothing changed: the plan stays, and the options are not checked again.
    const checked = mocks.checkOptions.mock.calls.length;
    await backToOptions();
    await click(tid('ha-wizard-next'));
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('ready');
    expect(mocks.checkOptions).toHaveBeenCalledTimes(checked);
    expect(mocks.start).toHaveBeenCalledTimes(1);

    // Something of the request changed: the plan was of another request, and is dropped.
    await click(tid('ha-wizard-prev'));
    await type(tid('ha-transfer-limit-input'), '8');
    await click(tid('ha-wizard-next'));
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
    expect(tid('ha-wizard-next').disabled).toBe(true);
    expect(tid('ha-wizard-get-plan').disabled).toBe(false);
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
    .toContain('Cause: CMS cannot write the job folder on this hostTo do: Check the free spaceDetail: cannot open /cubrid/tmp/ha_add_nodes/lock: No space left on device');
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
    expect(notice.textContent).toContain("The job's state could not be read 5 times in a row.");
    expect(notice.textContent).toContain('no such job: r9');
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
  await fillNewNode(1, 'ns1');
  await type(tid('ha-new-node-1-ssh-ip'), '10.0.0');
  expect(r.textContent).toContain('Not an IPv4 address');
  expect(tid('ha-new-node-1-ssh-check').disabled).toBe(true);
  await type(tid('ha-new-node-1-ssh-ip'), '10.0.0.21');
  await click(tid('ha-new-node-1-ssh-check'));
  expect(mocks.check.mock.calls[0][1]).toEqual({ host: 'ns1', sshPort: 22, osUser: 'cubrid', ip: '10.0.0.21', role: 'slave' });
  await click(tid('ha-new-node-1-ssh-accept-key'));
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
  await fillNewNode(1, 'ns1');
  const check = tid('ha-new-node-1-ssh-check');
  await click(check);
  // One check at a time: nothing else is started and the step is not left meanwhile.
  expect(check.disabled).toBe(true);
  expect(tid('ha-new-node-add').disabled).toBe(true);
  expect(tid('ha-wizard-prev').disabled).toBe(true);
  await type(tid('ha-new-node-1-ssh-host'), 'ns2');
  await act(async () => answer({ result: 'hostkey_unknown', hostkey_sha256: 'SHA256:ns1' }));
  expect(r.textContent).not.toContain('SHA256:ns1');
  expect(check.disabled).toBe(false);
  expect(tid('ha-wizard-prev').disabled).toBe(false);
});

it('does not take a node as confirmed when its check gave no result, and keeps its key to confirm again', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  mocks.check.mockImplementation(okCheck);
  await render(one);
  await click(nextButton());
  await fillNewNode(1, 'ns1');
  await click(tid('ha-new-node-1-ssh-check'));
  // Logged in and the node's check started, but its state could not be read.
  mocks.follow.mockResolvedValueOnce({ notRun: { message: 'timeout of 30000ms exceeded' } });
  await click(tid('ha-new-node-1-ssh-accept-key'));
  expect(tid('ha-new-node-1-ssh-result').getAttribute('data-result')).toBe('');
  expect(tid('ha-new-node-1-ssh-result').textContent).toBe('Unable to confirm');
  expect(tid('ha-new-node-1-ssh-problem')).toBeNull();
  expect(tid('ha-new-node-1-ssh-checks').getAttribute('data-state')).toBe('notRun');
  expect(tid('ha-new-node-1-ssh-checks-reason').textContent).toBe('timeout of 30000ms exceeded');
  expect(tid('ha-new-node-1-ssh-accept-key').checked).toBe(false);
  expect(tid('ha-new-nodes-item-1').getAttribute('data-state')).toBe('todo');
  expect(nextButton().disabled).toBe(true);
  // Confirmed again: the same key, and this time the check's result.
  await click(tid('ha-new-node-1-ssh-accept-key'));
  expect(mocks.check.mock.calls.at(-1)[1]).toMatchObject({ osPassword: 'pw', hostKeyFingerprint: 'SHA256:ns1' });
  expect(tid('ha-new-node-1-ssh-result').getAttribute('data-result')).toBe('ok');
  expect(nextButton().disabled).toBe(false);

  // A first round CMS refuses (another job runs): no result either, and no failure of the login.
  mocks.check.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'busy', lock_owner: { uuid: 'o1', job: 'add_nodes', action: 'run', status: 'running' } });
  await click(tid('ha-new-node-1-ssh-check'));
  expect(tid('ha-new-node-1-ssh-result').textContent).toBe('Unable to confirm');
  expect(tid('ha-new-node-1-ssh-problem')).toBeNull();
  expect(tid('ha-new-node-1-ssh-checks-reason').textContent).toBe('Another HA job is running on this host');
});

it('asks no further node once the window is closed during a check of every node', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  let answer;
  mocks.check.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await render(one);
  await click(nextButton());
  await fillNewNode(1, 'ns1');
  await click(tid('ha-new-node-add'));
  await fillNewNode(2, 'ns2');
  await click(tid('ha-new-nodes-item-bulk'));
  await click(tid('ha-bulk-new-check'));
  expect(mocks.check).toHaveBeenCalledTimes(1);
  await remount();
  await act(async () => answer({ result: 'hostkey_unknown', hostkey_sha256: 'SHA256:ns1' }));
  expect(mocks.check).toHaveBeenCalledTimes(1);
});

it('asks for no way once the script itself takes the one picked, without checking the options again', async () => {
  mocks.checkOptions.mockImplementation(async (_h, body) => ({ uuid: body.nameResolution ? 'options-hosts' : 'options' }));
  // The answer to the check with cubrid_hosts.conf asked for: the script now takes it by itself.
  reports['options-hosts'] = passed({ name_resolution: 'cubrid_hosts', name_resolution_auto: 'cubrid_hosts', full_restart: true });
  await toSummary(haDb);
  await click(button('Previous'));
  await click(tid('ha-name-resolution-cubrid_hosts').querySelector('input'));
  expect(mocks.checkOptions).toHaveBeenCalledTimes(2);
  expect(tid('ha-name-resolution').getAttribute('data-picked')).toBe('cubrid_hosts');
  expect(tid('ha-options-checks').getAttribute('data-state')).toBe('done');
  await click(nextButton());
  await click(button('Previous'));
  expect(mocks.checkOptions).toHaveBeenCalledTimes(2);
  await click(nextButton());
  mocks.start.mockResolvedValueOnce({ refused: true, error: 'x' });
  await click(tid('ha-wizard-get-plan'));
  expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('nameResolution');
});

it('checks the options with the way picked for the host names, takes the IPs for its table, and sends them with the plan and the run', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const table = (ip) => [
      { name: 'hamaster', ip: '10.0.0.1', used_by: ['ha_node', 'localhost'], ip_by_node: { hamaster: '10.0.0.1' }, problem: null, message: '' },
      { name: 'ns1', ip, used_by: ['ha_node'], ip_by_node: { hamaster: '', ns1: '' }, problem: ip ? null : 'unresolved', message: '' },
    ];
    const cubridHosts = { name_resolution: 'cubrid_hosts', name_resolution_auto: 'os_hosts', full_restart: true };
    mocks.checkOptions.mockImplementation(async (_h, body) => {
      if (!body.nameResolution) return { uuid: 'options' };
      return { uuid: body.hostsEntries ? 'options-ip' : 'options-hosts' };
    });
    reports['options-hosts'] = { result: 'fail', errors: [{ code: 'hosts_unresolved', node: '', message: 'ns1: no node finds it', action: '' }], warnings: [], info: { ...cubridHosts, hosts_table: table(null) } };
    reports['options-ip'] = passed({ ...cubridHosts, hosts_table: table('10.0.0.21') });
    await toSummary(haDb);
    await click(button('Previous'));
    // Checked once on coming to the options, with no way given: the one the script takes by itself is marked.
    expect(mocks.checkOptions).toHaveBeenCalledTimes(1);
    expect(mocks.checkOptions.mock.calls[0][1]).not.toHaveProperty('nameResolution');
    expect(mocks.checkOptions.mock.calls[0][1]).not.toHaveProperty('action');
    expect(tid('ha-name-resolution').getAttribute('data-picked')).toBe('os_hosts');
    expect(tid('ha-name-resolution-os_hosts').textContent).toBe('/etc/hosts(OS)Current');
    expect(tid('ha-name-resolution-cubrid_hosts').textContent).toBe('cubrid_hosts.conf');
    expect(tid('ha-options-hosts')).toBeNull();

    // The other way picked: checked at once, and its host name table comes with what the check decided.
    await click(tid('ha-name-resolution-cubrid_hosts').querySelector('input'));
    expect(mocks.checkOptions).toHaveBeenCalledTimes(2);
    expect(mocks.checkOptions.mock.calls[1][1]).toMatchObject({ nameResolution: 'cubrid_hosts' });
    expect(tid('ha-name-resolution-decided').textContent).toBe('The check decided on cubrid_hosts.conf. The whole group must be restarted.');
    expect(tid('ha-options-checks-error-0').getAttribute('data-code')).toBe('hosts_unresolved');
    expect(rowOf('ha-options-hosts-ns1').textContent).toContain('IP not found');
    // An error of the check holds Next back, and the check can be asked again; with a half-typed IP it cannot.
    expect(nextButton().disabled).toBe(true);
    expect(tid('ha-options-check').disabled).toBe(false);
    await type(tid('ha-options-hosts-ip-ns1'), '10.0.0.');
    expect(tid('ha-options-check').disabled).toBe(true);
    await type(tid('ha-options-hosts-ip-ns1'), '10.0.0.21');
    // The error stands until the check is made again with the IP.
    expect(nextButton().disabled).toBe(true);
    await click(tid('ha-options-check'));
    expect(mocks.checkOptions.mock.calls[2][1]).toMatchObject({ nameResolution: 'cubrid_hosts', hostsEntries: [{ name: 'ns1', ip: '10.0.0.21' }] });
    expect(tid('ha-options-checks').getAttribute('data-state')).toBe('done');
    expect(tid('ha-options-checks-error-0')).toBeNull();
    expect(nextButton().disabled).toBe(false);

    const limit = tid('ha-transfer-limit-input');
    expect(limit.value).toBe('16');
    await type(limit, '1.5');
    expect(nextButton().disabled).toBe(true);
    await type(limit, '0');
    await click(nextButton());
    expect(tid('ha-wizard-summary-options').textContent).toBe('Optionscubrid_hosts.conf0 MB/s');

    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], confirm_required: [], changes: [], steps: [],
        name_resolution: 'cubrid_hosts', name_resolution_used: 'cubrid_hosts', hosts_table: table('10.0.0.21') } });
    await click(tid('ha-wizard-get-plan'));
    const sent = { nameResolution: 'cubrid_hosts', transferLimitMbPerSec: 0, hostsEntries: [{ name: 'ns1', ip: '10.0.0.21' }] };
    expect(mocks.start.mock.calls[0][1]).toMatchObject({ action: 'plan', ...sent });
    await poll();
    expect(current()).toBe('plan');
    // The plan's table is to look at: the IPs are given with the options.
    await click(tid('ha-plan-view-hosts'));
    expect(tid('ha-plan-hosts').querySelector('input, button')).toBeNull();
    await toAgree();
    expect(button('Start').disabled).toBe(false);

    mocks.start.mockResolvedValueOnce({ uuid: 'r1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'r1', job_status: 'running', phase: 'run', steps: [], output: '' });
    await click(button('Start'));
    expect(mocks.start.mock.calls[1][1]).toMatchObject({ action: 'run', ...sent });
  } finally {
    vi.useRealTimers();
  }
});

it('sends no host name handling once the script\'s own way is picked back, and drops the IPs typed for the other', async () => {
  const cubridHosts = { name_resolution: 'cubrid_hosts', name_resolution_auto: 'os_hosts', full_restart: true };
  mocks.checkOptions.mockImplementation(async (_h, body) => ({ uuid: body.nameResolution ? 'options-hosts' : 'options' }));
  reports['options-hosts'] = passed({ ...cubridHosts, hosts_table: [{ name: 'ns1', ip: null, used_by: ['ha_node'], ip_by_node: {}, problem: 'unresolved', message: '' }] });
  await toSummary(haDb);
  await click(button('Previous'));
  await click(tid('ha-name-resolution-cubrid_hosts').querySelector('input'));
  await type(tid('ha-options-hosts-ip-ns1'), '10.0.0.21');
  await click(tid('ha-name-resolution-os_hosts').querySelector('input'));
  expect(mocks.checkOptions).toHaveBeenCalledTimes(3);
  expect(mocks.checkOptions.mock.calls[2][1]).not.toHaveProperty('nameResolution');
  expect(mocks.checkOptions.mock.calls[2][1]).not.toHaveProperty('hostsEntries');
  expect(tid('ha-options-hosts')).toBeNull();
  expect(tid('ha-name-resolution-decided').textContent).toBe('The check decided on /etc/hosts(OS).');
  await click(nextButton());
  mocks.start.mockResolvedValueOnce({ refused: true, error: 'x' });
  await click(tid('ha-wizard-get-plan'));
  expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('nameResolution');
  expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('hostsEntries');
});

it('lets no way be picked for the host names while the options are checked, nor when the check did not run', async () => {
  let answer;
  await toSummary(haDb);
  await click(button('Previous'));
  mocks.follow.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await click(tid('ha-options-check'));
  const radios = () => [...tid('ha-name-resolution').querySelectorAll('input')].map((i) => i.disabled);
  expect(tid('ha-options-checks').getAttribute('data-state')).toBe('running');
  expect(radios()).toEqual([true, true]);
  expect(nextButton().disabled).toBe(true);
  // It did not run: why, and the check offered again; the script's way is not known, so none is picked.
  await act(async () => answer({ notRun: { error: 'busy', lock_owner: { job: 'add_nodes', action: 'run', status: 'running' } } }));
  expect(tid('ha-options-checks').getAttribute('data-state')).toBe('notRun');
  expect(tid('ha-options-checks-reason').textContent).toBe('Another HA job is running on this host');
  expect(radios()).toEqual([true, true]);
  expect(nextButton().disabled).toBe(true);
  expect(tid('ha-options-check').disabled).toBe(false);
  await click(tid('ha-options-check'));
  expect(nextButton().disabled).toBe(false);
  expect(radios()).toEqual([false, false]);
  expect(tid('ha-name-resolution').getAttribute('data-picked')).toBe('os_hosts');
});

it('leaves no way back to /etc/hosts on a group that uses cubrid_hosts.conf, and asks for nothing by itself', async () => {
  reports.options = passed({ name_resolution: 'cubrid_hosts', name_resolution_auto: 'cubrid_hosts', full_restart: false, hosts_table: [{ name: 'ns1', ip: '10.0.0.21', used_by: ['ha_node'], ip_by_node: { hamaster: '10.0.0.21' }, problem: null, message: '' }] });
  await toSummary(haDb);
  await click(button('Previous'));
  expect(tid('ha-name-resolution').getAttribute('data-picked')).toBe('cubrid_hosts');
  expect(tid('ha-name-resolution-cubrid_hosts').textContent).toBe('cubrid_hosts.confCurrent');
  expect(tid('ha-name-resolution-os_hosts').querySelector('input').disabled).toBe(true);
  expect(tid('ha-name-resolution-decided').textContent).toBe('The check decided on cubrid_hosts.conf.');
  // Its table is there to give or correct an IP.
  expect(tid('ha-options-hosts-ip-ns1').value).toBe('10.0.0.21');
  // Picking what is already taken sends nothing.
  await click(tid('ha-name-resolution-cubrid_hosts').querySelector('input'));
  expect(mocks.checkOptions).toHaveBeenCalledTimes(1);
  await click(nextButton());
  mocks.start.mockResolvedValueOnce({ refused: true, error: 'x' });
  await click(tid('ha-wizard-get-plan'));
  expect(mocks.start.mock.calls[0][1]).not.toHaveProperty('nameResolution');
});

it('sends the service heartbeat choice, and runs the full restart the plan asks for only once agreed', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    await click(button('Previous'));
    const hb = () => tid('ha-service-heartbeat').closest('tr').textContent;
    expect(hb()).toContain('cubrid service start also starts heartbeat');
    await click(tid('ha-service-heartbeat-no').querySelector('input'));
    expect(hb()).toContain('run cubrid heartbeat start separately');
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
    // Agreed with the other agreements, beside what it restarts.
    await click(tid('ha-full-restart-confirm'));
    expect(button('Start').disabled).toBe(false);
    // Back on the options they are checked with the heartbeat choice made after their first check.
    const optionsAndBack = async () => {
      for (let i = 0; i < 3; i += 1) await click(tid('ha-wizard-prev'));
      expect(current()).toBe('options');
      for (let i = 0; i < 3; i += 1) await click(nextButton());
      expect(current()).toBe('agree');
    };
    await optionsAndBack();
    const checked = mocks.checkOptions.mock.calls.length;
    expect(checked).toBe(2);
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

    // The undo is not part of what the options' check is asked with: back on the options nothing is checked again.
    await optionsAndBack();
    expect(mocks.checkOptions).toHaveBeenCalledTimes(checked);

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

it('drops what was agreed on a plan with it when the request changes, and has nothing to start from when the next plan does not come', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await toSummary(haDb);
    const plan = { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null,
      confirm_required: ['confirm_new_node_db_restart'], changes: [], steps: [] };
    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await click(tid('ha-wizard-get-plan'));
    await poll();
    await toAgree();
    await click(tid('ha-plan-confirm-confirm_new_node_db_restart'));
    expect(button('Start').disabled).toBe(false);
    const asked = mocks.start.mock.calls.length;

    // The request changes: the earlier plan is not there to go on with.
    await backToOptions();
    await type(tid('ha-transfer-limit-input'), '8');
    await click(tid('ha-wizard-next'));
    expect(current()).toBe('request');
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
    expect(tid('ha-wizard-next').disabled).toBe(true);
    expect(tid('ha-wizard-start')).toBeNull();

    // The next plan gets no answer in time: said on the request, and still nothing to start.
    let fail;
    mocks.start.mockReturnValueOnce(new Promise((resolve, reject) => { fail = reject; }));
    await click(tid('ha-wizard-get-plan'));
    await act(async () => fail(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' })));
    expect(tid('ha-start-error').textContent).toBe('No answer in time: get the plan again');
    expect(current()).toBe('request');
    expect(tid('ha-wizard-step-request').getAttribute('data-plan')).toBe('none');
    expect(tid('ha-wizard-next').disabled).toBe(true);
    expect(tid('ha-wizard-start')).toBeNull();
    expect(mocks.start).toHaveBeenCalledTimes(asked + 1);

    // The one after: what was agreed on the earlier plan does not count for it.
    mocks.start.mockResolvedValueOnce({ uuid: 'p2', job_status: 'running' });
    mocks.status.mockResolvedValue({ uuid: 'p2', job_status: 'success', phase: 'done', steps: [], output: '', plan });
    await click(tid('ha-wizard-get-plan'));
    await poll();
    await toAgree();
    expect(tid('ha-plan-confirm-confirm_new_node_db_restart').checked).toBe(false);
    expect(button('Start').disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('turns the automatic undo off when the next plan no longer offers it, and runs without it', async () => {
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
    // Another request, so another plan.
    await backToOptions();
    await type(tid('ha-transfer-limit-input'), '8');
    await click(tid('ha-wizard-next'));
    await click(tid('ha-wizard-get-plan'));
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
    expect(tid('ha-plan-failed').textContent).toContain('The plan failedrestart_needed_for_names');
    expect(tid('ha-plan-failed').getAttribute('data-error')).toBe('restart_needed_for_names');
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
    expect(rowOf('ha-plan-env-mismatch-ns1').textContent).toBe('ns1$HOME/home/other/home/cubrid');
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
    expect(tid('ha-wizard-get-plan').disabled).toBe(false);
    // A plan's start does not hold the window.
    expect(onStartingRun).not.toHaveBeenCalledWith(true);

    mocks.start.mockResolvedValueOnce({ uuid: 'p1', job_status: 'running' });
    mocks.status.mockResolvedValue({
      uuid: 'p1', job_status: 'success', phase: 'done', steps: [], output: '',
      plan: { local: { host: 'hamaster', state: 'master' }, master_host: 'hamaster', db_names: ['hadb'], nodes: [], convert: null, confirm_required: [], node_paths: [], changes: [], warnings: [], steps: [] },
    });
    await click(tid('ha-wizard-get-plan'));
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
    expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).toContain('Check this server');
    expect(tid('ha-job-steps-1').getAttribute('data-state')).toBe('running');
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

it('puts its buttons in the window\'s bottom row when given one, and none before the row is there', async () => {
  mocks.heartbeat.mockResolvedValue(heartbeat('master'));
  buttonRow = null;
  await render(haOne);
  expect(document.querySelector('[data-testid="ha-wizard-next"]')).toBeNull();
  buttonRow = document.createElement('div');
  document.body.appendChild(buttonRow);
  try {
    await render(haOne);
    expect(buttonRow.querySelector('[data-testid="ha-wizard-prev"]')).not.toBeNull();
    expect(buttonRow.querySelector('[data-testid="ha-wizard-next"]').disabled).toBe(false);
    expect(container.querySelector('[data-testid="ha-wizard-next"]')).toBeNull();
    await act(async () => buttonRow.querySelector('[data-testid="ha-wizard-next"]').click());
    expect(current()).toBe('new-nodes');
  } finally {
    await act(async () => root.unmount());
    root = createRoot(container);
    buttonRow.remove();
  }
});
