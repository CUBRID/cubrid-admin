import { expect, it } from 'vitest';
import { buildAddNodesRequest, convertPlan, hostsEntriesFrom, newNodesProblem, summarizeRequest } from './addNodesRequest';

const node = (host, role, osPassword = 'pw') => ({ role, ssh: { host: ` ${host} `, sshPort: '22', osUser: 'cubrid', osPassword }, check: { hostkey_sha256: `SHA256:${host}` } });
const body = (host, role) => ({ ...(role ? { role } : {}), host, sshPort: 22, osUser: 'cubrid', osPassword: 'pw', hostKeyFingerprint: `SHA256:${host}` });
const options = { startHa: true, rollbackConvert: false };

it('plans the restarts of a single server: every running database restarts, the ones not picked stay single', () => {
  expect(convertPlan({ picked: ['db1', 'down'], running: ['db1', 'db2'], all: ['db1', 'db2', 'down', 'db3'] })).toEqual({
    haDatabases: ['db1', 'down'],
    restartDatabases: ['db1', 'db2'],
    otherRunningDatabases: ['db2'],
    singleDatabases: ['db2', 'db3'],
  });
});

it('asks ha_add_nodes for a plan with every new node and its role, and the existing nodes without roles', () => {
  expect(buildAddNodesRequest({
    newNodes: [node('ns1', 'slave'), node('nr1', 'replica')],
    peers: [node('hasl1', 'slave'), node('harep', 'replica')],
    options: { ...options, rollbackConvert: true },
  })).toEqual({
    action: 'plan',
    newNodes: [body('ns1', 'slave'), body('nr1', 'replica')],
    existingNodes: [body('hasl1'), body('harep')],
    startHa: true,
    autoRollback: false,
  });
});

it('sends the databases to put in HA on a single server, and the restart confirmations only with run', () => {
  const state = { single: true, dbNames: ['db1'], newNodes: [node('ns1', 'slave')], peers: [], options: { ...options, rollbackConvert: true } };
  const plan = buildAddNodesRequest(state, 'plan', ['confirm_master_restart', 'confirm_other_db_restart']);
  expect(plan).toEqual({ action: 'plan', dbNames: ['db1'], rollbackConvert: true, startHa: true, autoRollback: false, newNodes: [body('ns1', 'slave')], existingNodes: [] });
  expect(plan).not.toHaveProperty('confirmMasterRestart');
  expect(buildAddNodesRequest(state, 'run', ['confirm_master_restart', 'confirm_other_db_restart']))
    .toMatchObject({ action: 'run', confirmMasterRestart: true, confirmOtherDbRestart: true });
  expect(buildAddNodesRequest(state, 'run', ['confirm_master_restart'])).not.toHaveProperty('confirmOtherDbRestart');
});

it('hides the passwords in the summary', () => {
  const sum = summarizeRequest({ newNodes: [node('ns1', 'slave')], peers: [node('harep', 'replica')], options });
  expect(sum.newNodes[0].osPassword).toBe('••••');
  expect(sum.existingNodes[0].osPassword).toBe('••••');
});

it('wants at least one new node, each once, none already in the group', () => {
  expect(newNodesProblem([], ['m'])).toBe('none');
  expect(newNodesProblem([node('a', 'slave'), node('a', 'replica')], ['m'])).toBe('duplicate');
  expect(newNodesProblem([node('m', 'slave')], ['m'])).toBe('taken');
  expect(newNodesProblem([node('a', 'slave'), node('b', 'replica')], ['m'])).toBeNull();
});

it('sends each node address given, the host name handling, the table IPs and the transfer limit', () => {
  const withIp = { ...node('ns1', 'slave'), ssh: { ...node('ns1', 'slave').ssh, ip: ' 10.0.0.21 ' } };
  expect(buildAddNodesRequest({
    newNodes: [withIp],
    peers: [node('hasl1', 'slave')],
    options: { ...options, nameResolution: 'os_hosts', transferLimit: ' 0 ' },
    hostsEntries: [{ name: 'nodeA', ip: '10.0.0.1' }],
  }, 'run')).toEqual({
    action: 'run',
    newNodes: [{ ...body('ns1', 'slave'), ip: '10.0.0.21' }],
    existingNodes: [body('hasl1')],
    startHa: true,
    nameResolution: 'os_hosts',
    hostsEntries: [{ name: 'nodeA', ip: '10.0.0.1' }],
    transferLimitMbPerSec: 0,
    autoRollback: false,
  });
});

it('sends the automatic undo with the plan and the run', () => {
  const state = { newNodes: [node('ns1', 'slave')], peers: [], options: { ...options, autoRollback: true } };
  expect(buildAddNodesRequest(state, 'run')).toMatchObject({ autoRollback: true });
  expect(buildAddNodesRequest(state, 'plan')).toMatchObject({ autoRollback: true });
  expect(buildAddNodesRequest({ ...state, options }, 'plan')).toMatchObject({ autoRollback: false });
});

it('takes the typed table IPs that are addresses, keeps the half-typed ones back, and drops the emptied ones', () => {
  expect(hostsEntriesFrom({ nodeA: '10.0.0.1 ', nodeX1: '10.0.0.', nodeX2: '', nodeX3: '300.1.1.1' })).toEqual({
    entries: [{ name: 'nodeA', ip: '10.0.0.1' }],
    invalid: ['nodeX1', 'nodeX3'],
  });
});

it('sends the service heartbeat setting with any request, a full restart left for later with the plan too, and the agreement only with run', () => {
  const state = { newNodes: [node('ns1', 'slave')], peers: [node('hasl1', 'slave')], options: { ...options, serviceHeartbeat: false } };
  expect(buildAddNodesRequest(state, 'plan', ['confirm_full_restart'])).toMatchObject({ serviceHeartbeat: false });
  expect(buildAddNodesRequest(state, 'plan', ['confirm_full_restart'])).not.toHaveProperty('confirmFullRestart');
  expect(buildAddNodesRequest(state, 'run', ['confirm_full_restart'])).toMatchObject({ confirmFullRestart: true });
  const later = { ...state, options: { ...state.options, restartLater: true } };
  expect(buildAddNodesRequest(later, 'plan')).toMatchObject({ restartLater: true });
  const run = buildAddNodesRequest(later, 'run', ['confirm_full_restart']);
  expect(run).toMatchObject({ restartLater: true });
  expect(run).not.toHaveProperty('confirmFullRestart');
});

it('sends the takeover of old group locks (ended jobs, a lost host\'s job) only with run and only each one agreed', () => {
  const state = { newNodes: [node('ns1', 'slave')], peers: [], options };
  const keys = ['clear_stale_locks', 'take_over_lost_owner'];
  const plan = buildAddNodesRequest(state, 'plan', keys);
  expect(plan).not.toHaveProperty('clearStaleLocks');
  expect(plan).not.toHaveProperty('takeOverLostOwner');
  expect(buildAddNodesRequest(state, 'run', keys)).toMatchObject({ clearStaleLocks: true, takeOverLostOwner: true });
  expect(buildAddNodesRequest(state, 'run', ['clear_stale_locks'])).not.toHaveProperty('takeOverLostOwner');
});

it('sends the removal of an earlier node\'s records with the dba passwords only with run and only agreed, and hides them in the summary', () => {
  const dbaPasswords = [{ db: 'hadb', password: 'dbapw' }, { db: 'db2', password: '' }];
  const state = { newNodes: [node('ns1', 'slave')], peers: [], options, dbaPasswords };
  const plan = buildAddNodesRequest(state, 'plan', ['confirm_old_records_removal']);
  expect(plan).not.toHaveProperty('confirmOldRecordsRemoval');
  expect(plan).not.toHaveProperty('dbaPasswords');
  expect(buildAddNodesRequest(state, 'run', ['confirm_old_records_removal'])).toMatchObject({ confirmOldRecordsRemoval: true, dbaPasswords });
  expect(buildAddNodesRequest(state, 'run', [])).not.toHaveProperty('dbaPasswords');
  expect(summarizeRequest({ ...state })).not.toHaveProperty('dbaPasswords');
});
