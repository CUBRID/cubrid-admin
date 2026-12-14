import { Test, TestingModule } from '@nestjs/testing';
import { HaService } from './ha.service';
import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { DatabaseUserService } from '@database/user/database-user.service';
import { HaJobRegistry } from './ha-job-registry';
import { HaGroupGuard } from './ha-group-guard';
import { sanitizeForLog } from '@util';

// POC (HA node add): what the ha_add_nodes tasks get from the wizard's requests.
describe('HaService HA node add POC', () => {
  let service: HaService;
  let cmsClient: { postAuthenticated: jest.Mock };
  let isDbLoginActive: jest.Mock;
  let registry: { add: jest.Mock; list: jest.Mock; markGone: jest.Mock };
  let guard: { check: jest.Mock; started: jest.Mock; hostOf: jest.Mock; forget: jest.Mock };
  const host = {
    uid: 'h1', id: 'admin', address: '10.0.0.1', port: 8001, token: 't', alias: 'm',
    dbProfiles: {
      hadb: { dbname: 'hadb', id: 'dba', password: 'dbpw' },
      hadb2: { dbname: 'hadb2', id: 'dba', password: 'dbpw2' },
      gone: { dbname: 'gone', id: 'dba', password: 'x', loggedOut: true },
    },
  };
  const sent = () => cmsClient.postAuthenticated.mock.calls[0][1];
  const node = (host: string) => ({ host, sshPort: 22, osUser: 'cubrid', osPassword: 'pw', hostKeyFingerprint: `SHA256:${host}` });
  const cmsNode = (host: string) => ({ host, ssh_port: '22', os_user: 'cubrid', os_password: 'pw', hostkey_sha256: `SHA256:${host}` });

  beforeEach(async () => {
    cmsClient = { postAuthenticated: jest.fn().mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', uuid: 'u1', job_status: 'running' }) };
    isDbLoginActive = jest.fn();
    registry = { add: jest.fn(), list: jest.fn().mockResolvedValue([]), markGone: jest.fn().mockResolvedValue(true) };
    guard = { check: jest.fn().mockResolvedValue(null), started: jest.fn(), hostOf: jest.fn().mockResolvedValue(undefined), forget: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HaService,
        { provide: HostService, useValue: { findHostInternal: jest.fn().mockResolvedValue(host) } },
        { provide: CmsHttpsClientService, useValue: cmsClient },
        { provide: DatabaseUserService, useValue: { isDbLoginActive } },
        { provide: HaJobRegistry, useValue: registry },
        { provide: HaGroupGuard, useValue: guard },
      ],
    }).compile();
    service = module.get(HaService);
  });

  it('plans with every node, no confirmation, and the logins of the databases logged in to now only', async () => {
    isDbLoginActive.mockImplementation((_u, _h, db) => db === 'hadb' || db === 'gone');
    const res = await service.addNodes('user', 'h1', {
      action: 'plan',
      newNodes: [{ ...node('nx1'), role: 'slave' }, { ...node('ny1'), role: 'replica' }],
      existingNodes: [node('hasl1')],
      confirmMasterRestart: true,
      checkDbNames: ['hadb', 'hadb2', 'gone'],
    });
    expect(sent()).toEqual(expect.objectContaining({
      task: 'ha_add_nodes',
      action: 'plan',
      new_nodes: [{ role: 'slave', ...cmsNode('nx1') }, { role: 'replica', ...cmsNode('ny1') }],
      existing_nodes: [cmsNode('hasl1')],
      start_ha: 'yes',
      // hadb2: saved login only; gone: logged out. Neither goes.
      db_accounts: [{ db: 'hadb', user: 'dba', password: 'dbpw' }],
    }));
    expect(sent()).not.toHaveProperty('confirm_master_restart');
    expect(sent()).not.toHaveProperty('db_names');
    expect(res).toMatchObject({ uuid: 'u1', job_status: 'running' });
  });

  it('runs a promotion with the databases picked and the confirmations given, and no database logins', async () => {
    isDbLoginActive.mockReturnValue(true);
    await service.addNodes('user', 'h1', {
      action: 'run',
      newNodes: [{ ...node('nx1'), role: 'slave' }],
      existingNodes: [],
      dbNames: ['hadb', 'hadb2'],
      confirmMasterRestart: true,
      confirmOtherDbRestart: true,
      confirmNewNodeDbRestart: false,
      rollbackConvert: true,
      startHa: false,
      checkDbNames: ['hadb'],
    });
    expect(sent()).toEqual(expect.objectContaining({
      action: 'run',
      db_names: 'hadb,hadb2',
      confirm_master_restart: 'yes',
      confirm_other_db_restart: 'yes',
      rollback_convert: 'yes',
      start_ha: 'no',
      existing_nodes: [],
    }));
    expect(sent()).not.toHaveProperty('confirm_new_node_db_restart');
    expect(sent()).not.toHaveProperty('db_accounts');
    // The run is kept to find again, with the nodes' logins but never a password.
    expect(registry.add).toHaveBeenCalledWith('user', 'h1', expect.objectContaining({
      uuid: 'u1',
      action: 'run',
      newNodes: [{ role: 'slave', host: 'nx1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:nx1' }],
      existingNodes: [],
    }));
    expect(JSON.stringify(registry.add.mock.calls[0][2])).not.toContain('pw');
  });

  it('sends the host name settings: each node address, the table corrections, and the transfer limit as text', async () => {
    await service.addNodes('user', 'h1', {
      action: 'run',
      newNodes: [{ ...node('nx1'), role: 'slave', ip: '10.0.0.21' }],
      existingNodes: [node('hasl1')],
      nameResolution: 'cubrid_hosts',
      hostsEntries: [{ name: 'm', ip: '10.0.0.1' }],
      transferLimitMbPerSec: 0,
    });
    expect(sent()).toEqual(expect.objectContaining({
      new_nodes: [{ role: 'slave', ...cmsNode('nx1'), ip: '10.0.0.21' }],
      existing_nodes: [cmsNode('hasl1')],
      name_resolution: 'cubrid_hosts',
      hosts_entries: [{ name: 'm', ip: '10.0.0.1' }],
      transfer_limit_mb_per_sec: '0',
    }));
    expect(sent().existing_nodes[0]).not.toHaveProperty('ip', expect.anything());
    // The run's record keeps the address too: an undo reaches the node the same way.
    expect(registry.add.mock.calls[0][2].newNodes[0]).toMatchObject({ host: 'nx1', ip: '10.0.0.21' });
  });

  it('leaves the host name settings to CMS when none is given', async () => {
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [], hostsEntries: [] });
    const body = JSON.parse(JSON.stringify(sent()));
    expect(body).not.toHaveProperty('name_resolution');
    expect(body).not.toHaveProperty('hosts_entries');
    expect(body).not.toHaveProperty('transfer_limit_mb_per_sec');
    expect(body.new_nodes[0]).not.toHaveProperty('ip');
  });

  it('sends the full restart choice and the service heartbeat setting: the agreement with run only, the rest with the plan too', async () => {
    const base = { newNodes: [{ ...node('nx1'), role: 'slave' as const }], existingNodes: [node('hasl1')] };
    await service.addNodes('user', 'h1', { ...base, action: 'plan', confirmFullRestart: true, restartLater: true, serviceHeartbeat: false });
    expect(sent()).toEqual(expect.objectContaining({ restart_later: 'yes', service_heartbeat: 'no' }));
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('confirm_full_restart');
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...base, action: 'run', confirmFullRestart: true, serviceHeartbeat: true });
    const body = JSON.parse(JSON.stringify(sent()));
    expect(body).toEqual(expect.objectContaining({ confirm_full_restart: 'yes', service_heartbeat: 'yes' }));
    expect(body).not.toHaveProperty('restart_later');
  });

  it('sends the automatic undo as yes or no, with the plan too', async () => {
    const base = { newNodes: [{ ...node('nx1'), role: 'slave' as const }], existingNodes: [node('hasl1')] };
    await service.addNodes('user', 'h1', { ...base, action: 'plan', autoRollback: true });
    expect(sent()).toEqual(expect.objectContaining({ auto_rollback: 'yes' }));
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...base, action: 'run', autoRollback: true });
    expect(sent()).toEqual(expect.objectContaining({ auto_rollback: 'yes' }));
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...base, action: 'run' });
    expect(sent()).toEqual(expect.objectContaining({ auto_rollback: 'no' }));
  });

  it('leaves the service heartbeat setting to CMS when none is given', async () => {
    await service.addNodes('user', 'h1', { action: 'run', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    const body = JSON.parse(JSON.stringify(sent()));
    expect(body).not.toHaveProperty('service_heartbeat');
    expect(body).not.toHaveProperty('confirm_full_restart');
    expect(body).not.toHaveProperty('restart_later');
  });

  it('checks a node over ssh at the address given', async () => {
    await service.checkSshConnection('user', 'h1', { host: 'nx1', sshPort: 22, osUser: 'cubrid', ip: '10.0.0.21' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_check_ssh', host: 'nx1', ip: '10.0.0.21' }));
  });

  it('gives a failed node login back per node, with no job and no record, and keeps other failures as errors', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({
      status: 'failure', note: 'ns1: port 22 refused', task: 'ha_add_nodes',
      error: 'port_refused', message: 'ns1: port 22 refused', error_action: 'Start sshd on ns1',
      node_checks: [{ node: 'ns1', code: 'port_refused', message: 'ns1: port 22 refused', action: 'Start sshd on ns1' }, { node: 'hasl1', code: 'ok' }],
    });
    const res = await service.addNodes('user', 'h1', { action: 'run', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [node('hasl1')] });
    expect(res).toEqual({
      login_failed: true, error: 'port_refused', message: 'ns1: port 22 refused', error_action: 'Start sshd on ns1',
      node_checks: [{ node: 'ns1', code: 'port_refused', message: 'ns1: port 22 refused', action: 'Start sshd on ns1' }, { node: 'hasl1', code: 'ok' }],
    });
    expect(registry.add).not.toHaveBeenCalled();
    const rb = await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] });
    expect(rb).toMatchObject({ login_failed: true, error: 'port_refused' });

    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'another job is running: u0', task: 'ha_add_nodes' });
    await expect(service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] })).rejects.toBeTruthy();
  });

  it('sends the removal of an earlier node\'s records with the dba passwords only with a run that agreed to it, and the log hides them', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', uuid: 'u1', job_status: 'running' });
    const req = { newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [node('hasl1')], dbaPasswords: [{ db: 'hadb', password: 'dbapw' }, { db: 'db2', password: '' }] };
    await service.addNodes('user', 'h1', { ...req, action: 'run', confirmOldRecordsRemoval: true });
    expect(sent()).toMatchObject({ confirm_old_records_removal: 'yes', dba_passwords: [{ db: 'hadb', password: 'dbapw' }, { db: 'db2', password: '' }] });
    expect(JSON.stringify(sanitizeForLog(sent()))).not.toContain('dbapw');
    expect(registry.add.mock.calls[0][2]).not.toHaveProperty('dbaPasswords');
    expect(JSON.stringify(registry.add.mock.calls[0][2])).not.toContain('dbapw');
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...req, action: 'plan', confirmOldRecordsRemoval: true });
    expect(sent()).not.toHaveProperty('dba_passwords');
    expect(sent()).not.toHaveProperty('confirm_old_records_removal');
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...req, action: 'run' });
    expect(sent()).not.toHaveProperty('dba_passwords');
  });

  it('gives a start CMS refused before the node logins (its scripts, its job folder) back as data, with no record', async () => {
    const req = { action: 'run' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [node('hasl1')] };
    for (const code of ['script_tampered', 'script_unsafe', 'job_dir_unwritable', 'job_dir_no_room']) {
      cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: `${code} why`, task: 'ha_add_nodes', error: code, message: `${code} why`, error_action: 'Fix it' });
      expect(await service.addNodes('user', 'h1', req)).toEqual({ refused: true, error: code, message: `${code} why`, error_action: 'Fix it' });
    }
    expect(registry.add).not.toHaveBeenCalled();
    expect(guard.started).not.toHaveBeenCalled();
    const rb = await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] });
    expect(rb).toMatchObject({ refused: true, error: 'job_dir_no_room' });
    const cl = await service.cleanupAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('ns1'), role: 'slave' }] });
    expect(cl).toMatchObject({ refused: true, error: 'job_dir_no_room' });
    const ar = await service.rollbackApplyConfig('user', 'h1', { uuid: 'a1', existingNodes: [node('hasl1')] });
    expect(ar).toMatchObject({ refused: true, error: 'job_dir_no_room' });
    // With the node logins' results it is a failed login, as before.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'x', task: 'ha_add_nodes', error: 'script_unsafe', message: 'x', node_checks: [] });
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ login_failed: true, error: 'script_unsafe' });
  });

  it('refuses a start while another job holds the group, as data, and tells the guard of each run', async () => {
    const owner = { hostUid: 'h2', uuid: 'o1', task: 'ha_add_nodes', status: 'running' };
    guard.check.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'held', lock_owner: owner });
    const req = { newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [node('hasl1')] };
    expect(await service.addNodes('user', 'h1', { ...req, action: 'plan' })).toEqual({ busy: true, error: 'busy', message: 'held', lock_owner: owner });
    expect(guard.check).toHaveBeenCalledWith('user', 'h1', ['ns1', 'hasl1'], expect.any(Function));
    expect(cmsClient.postAuthenticated).not.toHaveBeenCalled();
    await service.addNodes('user', 'h1', { ...req, action: 'run' });
    expect(guard.started).toHaveBeenCalledWith('user', 'h1', 'add-nodes', 'u1', ['ns1', 'hasl1']);
    // The guard reads a job's state with the status task of its kind, without the log.
    const statusOf = guard.check.mock.calls[0][3];
    cmsClient.postAuthenticated.mockClear();
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes_status', job_status: 'running' });
    await statusOf('user2', 'h2', 'o1', 'add-nodes');
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes_status', uuid: 'o1', offset: String(Number.MAX_SAFE_INTEGER) }));
  });

  it('gives CMS\'s busy back as data, with the job that holds the lock when CMS names it', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'busy: job u0 is running', task: 'ha_add_nodes' });
    const req = { action: 'plan' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ busy: true, error: 'busy', message: 'busy: job u0 is running' });
    const owner = { host: 'nodeB', uuid: 'u0', task: 'ha_apply_config', status: 'rollback_blocked' };
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'busy', task: 'ha_add_nodes', error: 'busy', message: 'held by u0', lock_owner: owner });
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ busy: true, message: 'held by u0', lock_owner: owner });
  });

  it('refuses an HA settings apply while another job holds the group, and tells the guard of its run', async () => {
    const owner = { hostUid: 'h2', uuid: 'o1', task: 'ha_add_nodes', status: 'running' };
    guard.check.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'held', lock_owner: owner });
    expect(await service.applyConfig('user', 'h1', { action: 'plan', existingNodes: [node('hasl1')] })).toMatchObject({ busy: true, lock_owner: owner });
    expect(guard.check).toHaveBeenCalledWith('user', 'h1', ['hasl1'], expect.any(Function));
    expect(cmsClient.postAuthenticated).not.toHaveBeenCalled();
    await service.applyConfig('user', 'h1', { action: 'run', existingNodes: [node('hasl1')] });
    expect(guard.started).toHaveBeenCalledWith('user', 'h1', 'apply-config', 'u1', ['hasl1']);
    const statusOf = guard.check.mock.calls[0][3];
    cmsClient.postAuthenticated.mockClear();
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_apply_config', job_status: 'running' });
    await statusOf('user', 'h1', 'a1', 'apply-config');
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'status', uuid: 'a1' }));
  });

  it('undoes without the nodes gone for good when asked, and sends none otherwise', async () => {
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [node('hasl1')], abandonNodes: ['ns1'] });
    expect(sent()).toEqual(expect.objectContaining({ action: 'rollback', uuid: 'u1', abandon_nodes: ['ns1'] }));
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [], abandonNodes: [] });
    expect(sent()).not.toHaveProperty('abandon_nodes');
  });

  it('undoes an apply without the nodes gone for good', async () => {
    await service.rollbackApplyConfig('user', 'h1', { uuid: 'a1', existingNodes: [node('hasl1')], abandonNodes: ['hasl2'] });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'rollback', uuid: 'a1', abandon_nodes: ['hasl2'] }));
  });

  it('names the NCA host of the job that holds the lock: CMS\'s own lock is the host asked, a group lock\'s job by its uuid', async () => {
    const req = { action: 'plan' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'busy', task: 'ha_add_nodes', error: 'busy', lock_owner: { host: 'nodeA', uuid: 'j1', task: 'ha_add_nodes', status: 'running' } });
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ busy: true, lock_owner: { uuid: 'j1', hostUid: 'h1' } });
    // A job's status naming the job of another node: only when that job is known here.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes_status', job_status: 'fail', error: 'busy', lock_owner: { host: 'nodeB', uuid: 'j2', task: 'ha_apply_config', status: 'running' } });
    expect((await service.addNodesStatus('user', 'h1', { uuid: 'p1' }) as { lock_owner: object }).lock_owner).not.toHaveProperty('hostUid');
    guard.hostOf.mockResolvedValue('h2');
    expect(await service.addNodesStatus('user', 'h1', { uuid: 'p1' })).toMatchObject({ lock_owner: { uuid: 'j2', hostUid: 'h2' } });
    expect(guard.hostOf).toHaveBeenCalledWith('user', 'j2');
    // A rollback that did not start: the job that refused it, apart from the job's own lock owner.
    guard.hostOf.mockImplementation(async (_u, uuid) => (uuid === 'j3' ? 'h3' : undefined));
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes_status', job_status: 'interrupted', rollback_not_started: 'busy',
      lock_owner: { host: 'nodeB', uuid: 'j2', task: 'ha_add_nodes', status: 'running' }, rollback_lock_owner: { host: 'nodeC', uuid: 'j3', task: 'ha_apply_config', status: 'running' } });
    const res = await service.addNodesStatus('user', 'h1', { uuid: 'p1' }) as { lock_owner: object; rollback_lock_owner: object };
    expect(res.rollback_lock_owner).toEqual({ host: 'nodeC', uuid: 'j3', task: 'ha_apply_config', status: 'running', hostUid: 'h3' });
    expect(res.lock_owner).not.toHaveProperty('hostUid');
  });

  it('answers a job CMS no longer has as gone, marks its record and makes the guard forget it', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: u9', task: 'ha_add_nodes_status' });
    expect(await service.addNodesStatus('user', 'h1', { uuid: 'u9', offset: 0 })).toEqual({
      uuid: 'u9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: u9',
    });
    expect(registry.markGone).toHaveBeenCalledWith('user', 'h1', 'u9', 'add-nodes');
    expect(guard.forget).toHaveBeenCalledWith('u9');
    // The guard's own look at a job gets the same answer (not counted, not asked again).
    guard.check.mockClear();
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', uuid: 'p1', job_status: 'running' });
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] });
    const statusOf = guard.check.mock.calls[0][3];
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: u8', task: 'ha_add_nodes_status' });
    expect(await statusOf('user', 'h1', 'u8', 'add-nodes')).toMatchObject({ job_status: 'gone' });
    expect(registry.markGone).toHaveBeenCalledWith('user', 'h1', 'u8', 'add-nodes');
    // A settings apply run: its own records.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: a7', task: 'ha_apply_config' });
    expect(await service.applyConfigStatus('user', 'h1', { uuid: 'a7', offset: 0 })).toMatchObject({ uuid: 'a7', job_status: 'gone', error: 'no_such_job' });
    expect(registry.markGone).toHaveBeenCalledWith('user', 'h1', 'a7', 'apply-config');
    // Any other failure stays an error.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'invalid uuid or offset', task: 'ha_add_nodes_status' });
    await expect(service.addNodesStatus('user', 'h1', { uuid: 'bad', offset: 0 })).rejects.toBeTruthy();
  });

  it('takes CMS\'s no_such_job field first, and its note only without the field, on every call of a job', async () => {
    // The field: also cancel, whose note does not say "no such job".
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such running job: c1', task: 'ha_add_nodes_cancel', error: 'no_such_job' });
    expect(await service.cancelAddNodes('user', 'h1', { uuid: 'c1' })).toMatchObject({ uuid: 'c1', job_status: 'gone' });
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: c2', task: 'ha_add_nodes', error: 'no_such_job' });
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c2', newNodes: [], existingNodes: [] })).toMatchObject({ job_status: 'gone' });
    expect(await service.cleanupAddNodes('user', 'h1', { uuid: 'c2', newNodes: [] })).toMatchObject({ job_status: 'gone' });
    // Another code wins over the note.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: c3', task: 'ha_add_nodes_status', error: 'other' });
    await expect(service.addNodesStatus('user', 'h1', { uuid: 'c3' })).rejects.toBeTruthy();
  });

  it('gives a cancel of an ended job (or one that could not be sent) and a rollback leaving out a node that answers back as refusals, as data', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such running job: c1', task: 'ha_add_nodes_cancel', error: 'job_not_running' });
    expect(await service.cancelAddNodes('user', 'h1', { uuid: 'c1' })).toEqual({ refused: true, error: 'job_not_running', message: 'no such running job: c1', error_action: undefined });
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'the cancel could not be sent to the job: Operation not permitted', task: 'ha_add_nodes_cancel', error: 'cancel_failed' });
    expect(await service.cancelAddNodes('user', 'h1', { uuid: 'c1' }))
      .toEqual({ refused: true, error: 'cancel_failed', message: 'the cancel could not be sent to the job: Operation not permitted', error_action: undefined });
    cmsClient.postAuthenticated.mockResolvedValue({
      status: 'failure', note: 'ns1 answers', task: 'ha_add_nodes', error: 'abandon_node_alive', message: 'ns1 answers on the network', error_action: 'Give its account',
    });
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c1', newNodes: [], existingNodes: [], abandonNodes: ['ns1'] }))
      .toEqual({ refused: true, error: 'abandon_node_alive', message: 'ns1 answers on the network', error_action: 'Give its account' });
    // A node whose name does not resolve on the CMS host: refused until the user checked it elsewhere.
    cmsClient.postAuthenticated.mockResolvedValue({
      status: 'failure', note: 'x', task: 'ha_add_nodes', error: 'abandon_node_unchecked', message: 'ns1 does not resolve on this server', error_action: 'Check it',
    });
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c1', newNodes: [], existingNodes: [], abandonNodes: ['ns1'] }))
      .toEqual({ refused: true, error: 'abandon_node_unchecked', message: 'ns1 does not resolve on this server', error_action: 'Check it' });
    // A force unlock of a job that holds no lock.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'x', task: 'ha_add_nodes', error: 'not_held', message: 'job c1 holds no HA lock on this host' });
    expect(await service.forceUnlock('user', 'h1', { uuid: 'c1' }, 'add-nodes')).toMatchObject({ refused: true, error: 'not_held' });
    expect(registry.markGone).not.toHaveBeenCalled();
    // The same for a settings apply job.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such running job: a1', task: 'ha_apply_config', error: 'job_not_running' });
    expect(await service.cancelApplyConfig('user', 'h1', { uuid: 'a1' })).toMatchObject({ refused: true, error: 'job_not_running' });
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'the cancel could not be sent to the job: Operation not permitted', task: 'ha_apply_config', error: 'cancel_failed' });
    expect(await service.cancelApplyConfig('user', 'h1', { uuid: 'a1' })).toMatchObject({ refused: true, error: 'cancel_failed' });
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: a2', task: 'ha_apply_config', error: 'no_such_job' });
    expect(await service.rollbackApplyConfig('user', 'h1', { uuid: 'a2', existingNodes: [] })).toMatchObject({ job_status: 'gone' });
    expect(registry.markGone).toHaveBeenCalledWith('user', 'h1', 'a2', 'apply-config');
  });

  it('lets go of a stopped job\'s lock with confirm=yes, by its kind\'s task, and forgets it; refused while it runs', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', uuid: 'f1', job_status: 'force_unlocked', previous_status: 'rollback_failed' });
    expect(await service.forceUnlock('user', 'h1', { uuid: 'f1' }, 'add-nodes')).toMatchObject({ job_status: 'force_unlocked', previous_status: 'rollback_failed' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes', action: 'force_unlock', uuid: 'f1', confirm: 'yes' }));
    expect(guard.forget).toHaveBeenCalledWith('f1');
    cmsClient.postAuthenticated.mockClear();
    await service.forceUnlock('user', 'h1', { uuid: 'f2' }, 'apply-config');
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'force_unlock', uuid: 'f2', confirm: 'yes' }));
    guard.forget.mockClear();
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'the job is still running: f3', task: 'ha_add_nodes', error: 'job_running' });
    expect(await service.forceUnlock('user', 'h1', { uuid: 'f3' }, 'add-nodes')).toMatchObject({ refused: true, error: 'job_running' });
    expect(guard.forget).not.toHaveBeenCalled();
  });

  it('asks CMS for the jobs that hold the HA lock, with the group lock\'s host when it is known', async () => {
    guard.hostOf.mockResolvedValue('h2');
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', jobs: [{ uuid: 'j1', task: 'ha_add_nodes', job_status: 'interrupted' }], group_lock: { host: 'nodeB', uuid: 'g1', task: 'ha_apply_config', since: 1 }, lock: '' });
    const res = await service.heldJobs('user', 'h1');
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes', action: 'jobs' }));
    expect(res).toMatchObject({ jobs: [{ uuid: 'j1' }], group_lock: { uuid: 'g1', hostUid: 'h2' } });
  });

  it('takes over stale group locks only with run and only when agreed', async () => {
    const base = { newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
    await service.addNodes('user', 'h1', { ...base, action: 'plan', clearStaleLocks: true });
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('clear_stale_locks');
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...base, action: 'run', clearStaleLocks: true });
    expect(sent()).toEqual(expect.objectContaining({ clear_stale_locks: 'yes' }));
  });

  it('takes over stale group locks with an apply run when agreed, and names the host of a busy apply\'s lock owner', async () => {
    await service.applyConfig('user', 'h1', { action: 'run', existingNodes: [node('hasl1')], clearStaleLocks: true });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', clear_stale_locks: 'yes' }));
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'busy', task: 'ha_apply_config', error: 'busy', lock_owner: { host: 'nodeA', uuid: 'j1', task: 'ha_add_nodes', status: 'running' } });
    expect(await service.applyConfig('user', 'h1', { action: 'plan', existingNodes: [node('hasl1')] })).toMatchObject({ busy: true, lock_owner: { hostUid: 'h1' } });
  });

  it('takes over a lost host\'s group lock with an apply run when agreed, and with its rollback only when agreed for it', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_apply_config', uuid: 'a9' });
    await service.applyConfig('user', 'h1', { action: 'run', existingNodes: [node('hasl1')], takeOverLostOwner: true });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', take_over_lost_owner: 'yes' }));
    cmsClient.postAuthenticated.mockClear();
    registry.list.mockResolvedValue([{ uuid: 'a9', takeOverLostOwner: true }]);
    await service.rollbackApplyConfig('user', 'h1', { uuid: 'a9', existingNodes: [node('hasl1')] });
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('take_over_lost_owner');
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackApplyConfig('user', 'h1', { uuid: 'a9', existingNodes: [], takeOverLostOwner: true });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'rollback', take_over_lost_owner: 'yes' }));
  });

  it('holds an apply run to the plan the user saw (plan_uuid, run only), and leaves out an unresolved node of its undo only when agreed', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_apply_config', uuid: 'a7' });
    await service.applyConfig('user', 'h1', { action: 'run', existingNodes: [node('hasl1')], planUuid: '6b1f88d45f448e3097d2efb6' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'run', plan_uuid: '6b1f88d45f448e3097d2efb6' }));
    cmsClient.postAuthenticated.mockClear();
    await service.applyConfig('user', 'h1', { action: 'plan', existingNodes: [node('hasl1')], planUuid: '6b1f88d45f448e3097d2efb6' });
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('plan_uuid');
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackApplyConfig('user', 'h1', { uuid: 'a7', existingNodes: [], abandonNodes: ['hasl2'], confirmAbandonUnchecked: true });
    expect(sent()).toEqual(expect.objectContaining({ action: 'rollback', abandon_nodes: ['hasl2'], confirm_abandon_unchecked: 'yes' }));
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'x', task: 'ha_apply_config', error: 'abandon_node_unchecked', message: 'hasl2 does not resolve' });
    expect(await service.rollbackApplyConfig('user', 'h1', { uuid: 'a7', existingNodes: [], abandonNodes: ['hasl2'] })).toMatchObject({ refused: true, error: 'abandon_node_unchecked' });
  });

  it('takes over a lost host\'s group lock only with run and only when agreed', async () => {
    const base = { newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
    await service.addNodes('user', 'h1', { ...base, action: 'plan', takeOverLostOwner: true });
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('take_over_lost_owner');
    cmsClient.postAuthenticated.mockClear();
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', uuid: 'r1' });
    await service.addNodes('user', 'h1', { ...base, action: 'run', takeOverLostOwner: true });
    expect(sent()).toEqual(expect.objectContaining({ take_over_lost_owner: 'yes' }));
  });

  it('sends the lost host\'s takeover with a rollback only when agreed for it, not because its run was', async () => {
    const rb = { uuid: 'r1', newNodes: [], existingNodes: [node('hasl1')] };
    await service.rollbackAddNodes('user', 'h1', rb);
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('take_over_lost_owner');
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { ...rb, takeOverLostOwner: true });
    expect(sent()).toEqual(expect.objectContaining({ action: 'rollback', take_over_lost_owner: 'yes' }));
    cmsClient.postAuthenticated.mockClear();
    registry.list.mockResolvedValue([{ uuid: 'r1', takeOverLostOwner: true }]);
    await service.rollbackAddNodes('user', 'h1', rb);
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('take_over_lost_owner');
  });

  it('keeps no record of a plan', async () => {
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('leaves the logins out when none is live', async () => {
    isDbLoginActive.mockReturnValue(false);
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [], checkDbNames: ['hadb'] });
    expect(sent()).not.toHaveProperty('db_accounts');
  });

  it('reads status, cancels, and cleans up with the new nodes\' logins', async () => {
    await service.addNodesStatus('user', 'h1', { uuid: 'u1', offset: 30 });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes_status', uuid: 'u1', offset: '30' }));
    cmsClient.postAuthenticated.mockClear();
    await service.cancelAddNodes('user', 'h1', { uuid: 'u1' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes_cancel', uuid: 'u1' }));
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [node('hasl1')] });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes', action: 'rollback', uuid: 'u1', new_nodes: [{ role: 'slave', ...cmsNode('nx1') }], existing_nodes: [cmsNode('hasl1')] }));
    cmsClient.postAuthenticated.mockClear();
    await service.cleanupAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('nx1'), role: 'slave' }] });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes', action: 'cleanup', uuid: 'u1', new_nodes: [{ role: 'slave', ...cmsNode('nx1') }] }));
  });

  it('plans an HA settings apply with the other nodes, the keys changed and later, and confirms the restarts only with run', async () => {
    await service.applyConfig('user', 'h1', {
      action: 'plan',
      existingNodes: [node('hasl1')],
      changedKeys: [{ host: 'm', file: 'cubrid_ha.conf', key: 'ha_apply_max_mem_size' }],
      confirmNodeRestart: true,
      restartLater: true,
      masterActiveIdleSec: 90,
    });
    const plan = JSON.parse(JSON.stringify(sent()));
    expect(plan).toEqual({
      task: 'ha_apply_config',
      action: 'plan',
      existing_nodes: [cmsNode('hasl1')],
      changed_keys: [{ host: 'm', file: 'cubrid_ha.conf', key: 'ha_apply_max_mem_size' }],
      master_active_idle_sec: '90',
      restart_later: 'yes',
      auto_rollback: 'no',
      token: 't',
    });
    cmsClient.postAuthenticated.mockClear();
    await service.applyConfig('user', 'h1', { action: 'run', existingNodes: [node('hasl1')], confirmNodeRestart: true, confirmFullRestart: true });
    expect(sent()).toEqual(expect.objectContaining({ action: 'run', confirm_node_restart: 'yes', confirm_full_restart: 'yes', auto_rollback: 'no' }));
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('restart_later');
    // The run is kept apart from node add runs, without passwords.
    expect(registry.add).toHaveBeenCalledWith('user', 'h1', expect.objectContaining({
      uuid: 'u1', action: 'run', newNodes: [], existingNodes: [{ host: 'hasl1', sshPort: 22, osUser: 'cubrid', hostKeyFingerprint: 'SHA256:hasl1' }],
    }), 'apply-config');
    expect(JSON.stringify(registry.add.mock.calls[0][2])).not.toContain('pw');
    await service.applyConfigJobs('user', 'h1');
    expect(registry.list).toHaveBeenCalledWith('user', 'h1', 'apply-config');
    cmsClient.postAuthenticated.mockClear();
    await service.applyConfig('user', 'h1', { action: 'run', existingNodes: [node('hasl1')], autoRollback: true });
    expect(sent()).toEqual(expect.objectContaining({ action: 'run', auto_rollback: 'yes' }));
  });

  it('reads, cancels and rolls back an apply job through ha_apply_config actions', async () => {
    await service.applyConfigStatus('user', 'h1', { uuid: 'a1', offset: 5 });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'status', uuid: 'a1', offset: '5' }));
    cmsClient.postAuthenticated.mockClear();
    await service.cancelApplyConfig('user', 'h1', { uuid: 'a1' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'cancel', uuid: 'a1' }));
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackApplyConfig('user', 'h1', { uuid: 'a1', existingNodes: [node('hasl1')] });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_apply_config', action: 'rollback', uuid: 'a1', existing_nodes: [cmsNode('hasl1')] }));
    expect(sent()).not.toHaveProperty('overwrite_changed');
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackApplyConfig('user', 'h1', { uuid: 'a1', existingNodes: [node('hasl1')], overwriteChanged: true });
    expect(sent()).toMatchObject({ task: 'ha_apply_config', action: 'rollback', overwrite_changed: 'yes' });
  });

  it('removes a job\'s group lock line from another node with confirm yes, a refusal as data', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_add_nodes', uuid: 'u1', job_status: 'group_lock_line_removed', group_lock_removed: true, lock_removed: false, lock_host: 'hamaster' });
    const res = await service.forceUnlockLine('user', 'h2', { uuid: 'u1' }, 'add-nodes');
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_add_nodes', action: 'force_unlock', uuid: 'u1', confirm: 'yes' }));
    expect(res).toMatchObject({ job_status: 'group_lock_line_removed', group_lock_removed: true });
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: u1', task: 'ha_add_nodes', error: 'no_such_job' });
    expect(await service.forceUnlockLine('user', 'h2', { uuid: 'u1' }, 'apply-config')).toEqual({ refused: true, error: 'no_such_job', message: 'no such job: u1', error_action: undefined });
    expect(cmsClient.postAuthenticated.mock.calls[1][1]).toMatchObject({ task: 'ha_apply_config', action: 'force_unlock' });
    // The line's job is not forgotten by the guard (only its host's force unlock does that).
    expect(guard.forget).not.toHaveBeenCalled();
  });

  it('sends overwrite_changed and confirm_abandon_unchecked with an undo only when agreed for it', async () => {
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [], overwriteChanged: true });
    expect(sent()).toMatchObject({ action: 'rollback', overwrite_changed: 'yes' });
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [] });
    expect(sent()).not.toHaveProperty('overwrite_changed');
    expect(sent()).not.toHaveProperty('confirm_abandon_unchecked');
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [], abandonNodes: ['ns1'], confirmAbandonUnchecked: true });
    expect(sent()).toMatchObject({ action: 'rollback', abandon_nodes: ['ns1'], confirm_abandon_unchecked: 'yes' });
  });

  // U14: an HA start, stop or reload (and startdb, stopdb, a conf save) is not sent while an HA job holds the node.
  describe('HA job lock', () => {
    const ok = { status: 'success', note: 'none', task: 'ha_start' };
    const jobs = (extra: Record<string, unknown>) => ({ status: 'success', note: 'none', task: 'ha_add_nodes', jobs: [], group_lock: {}, lock: '', ...extra });
    const tasks = () => cmsClient.postAuthenticated.mock.calls.map((c) => c[1].task);
    const locked = { status: 'failure', note: 'an HA job holds this node', task: 'ha_start', error: 'ha_job_locked', lock_owner: 'g1', lock_host: 'hasl1', lock_task: 'ha_add_nodes', lock_since: '1700000000' };

    it('refuses before sending while a job of this host holds its lock, naming the job', async () => {
      cmsClient.postAuthenticated.mockResolvedValueOnce(jobs({ jobs: [{ uuid: 'j1', task: 'ha_apply_config', action: 'run', job_status: 'running' }] }));
      await expect(service.haStart('user', 'h1', 'hadb')).rejects.toMatchObject({
        kind: 'LOCK', code: 'LOCK_ALREADY_HELD',
        additionalData: { reason: 'HA_JOB', haJob: { uuid: 'j1', task: 'ha_apply_config', status: 'running', host: '' }, message: 'An HA job holds this node (release it with Force unlock): ha_apply_config j1 (running)' },
      });
      expect(tasks()).toEqual(['ha_add_nodes']);
    });

    it('refuses for another node\'s job in the group lock line unless its host says it ended holding nothing', async () => {
      cmsClient.postAuthenticated.mockResolvedValueOnce(jobs({ group_lock: { host: 'hasl1', uuid: 'g1', task: 'ha_add_nodes', since: 1 } }));
      await expect(service.haStopNode('user', 'h1')).rejects.toMatchObject({ additionalData: { reason: 'HA_JOB', haJob: { uuid: 'g1', host: 'hasl1' } } });
      expect(tasks()).toEqual(['ha_add_nodes']);

      // Its host is known here and says it ended: sent, with that line passed over.
      cmsClient.postAuthenticated.mockReset();
      guard.hostOf.mockResolvedValue('h2');
      cmsClient.postAuthenticated
        .mockResolvedValueOnce(jobs({ group_lock: { host: 'hasl1', uuid: 'g1', task: 'ha_add_nodes', since: 1 } }))
        .mockResolvedValueOnce({ status: 'success', note: 'none', task: 'ha_add_nodes_status', uuid: 'g1', job_status: 'success', lock_held: false })
        .mockResolvedValueOnce(ok);
      await service.haStopNode('user', 'h1');
      expect(tasks()).toEqual(['ha_add_nodes', 'ha_add_nodes_status', 'ha_stop']);
      expect(cmsClient.postAuthenticated.mock.calls[2][1]).toMatchObject({ task: 'ha_stop', ignore_ha_job: 'g1' });

      // Still holding there (stopped, changes not undone): refused.
      cmsClient.postAuthenticated.mockReset();
      cmsClient.postAuthenticated
        .mockResolvedValueOnce(jobs({ group_lock: { host: 'hasl1', uuid: 'g1', task: 'ha_add_nodes', since: 1 } }))
        .mockResolvedValueOnce({ status: 'success', note: 'none', task: 'ha_add_nodes_status', uuid: 'g1', job_status: 'fail', lock_held: true });
      await expect(service.haReload('user', 'h1')).rejects.toMatchObject({ additionalData: { reason: 'HA_JOB' } });
      expect(tasks()).toEqual(['ha_add_nodes', 'ha_add_nodes_status']);
    });

    it('sends as before when no job holds the node, or CMS has no jobs task', async () => {
      cmsClient.postAuthenticated.mockResolvedValueOnce(jobs({})).mockResolvedValueOnce(ok);
      await service.haStart('user', 'h1', 'hadb');
      expect(cmsClient.postAuthenticated.mock.calls[1][1]).toEqual(expect.objectContaining({ task: 'ha_start', dbname: 'hadb' }));
      expect(cmsClient.postAuthenticated.mock.calls[1][1]).not.toHaveProperty('ignore_ha_job');
      cmsClient.postAuthenticated.mockReset();
      cmsClient.postAuthenticated
        .mockResolvedValueOnce({ status: 'failure', note: 'Undefined request - ha_add_nodes', task: 'ha_add_nodes' })
        .mockResolvedValue(ok);
      await service.haStart('user', 'h1', 'hadb');
      expect(tasks()).toEqual(['ha_add_nodes', 'ha_start']);
      // Not asked again on that login of the host.
      await service.haStart('user', 'h1', 'hadb');
      expect(tasks()).toEqual(['ha_add_nodes', 'ha_start', 'ha_start']);
    });

    it('takes CMS\'s ha_job_locked as the same refusal, and sends once more only for a line its host says ended', async () => {
      cmsClient.postAuthenticated.mockResolvedValueOnce(jobs({})).mockResolvedValueOnce(locked);
      await expect(service.haStart('user', 'h1', 'hadb')).rejects.toMatchObject({
        kind: 'LOCK', additionalData: { reason: 'HA_JOB', haJob: { uuid: 'g1', task: 'ha_add_nodes', host: 'hasl1' } },
      });
      expect(tasks()).toEqual(['ha_add_nodes', 'ha_start']);

      cmsClient.postAuthenticated.mockReset();
      guard.hostOf.mockResolvedValue('h2');
      cmsClient.postAuthenticated
        .mockResolvedValueOnce(jobs({}))
        .mockResolvedValueOnce(locked)
        .mockResolvedValueOnce({ status: 'success', note: 'none', task: 'ha_add_nodes_status', uuid: 'g1', job_status: 'force_unlocked', lock_held: false })
        .mockResolvedValueOnce(ok);
      await service.haStart('user', 'h1', 'hadb');
      expect(tasks()).toEqual(['ha_add_nodes', 'ha_start', 'ha_add_nodes_status', 'ha_start']);
      expect(cmsClient.postAuthenticated.mock.calls[3][1]).toMatchObject({ task: 'ha_start', dbname: 'hadb', ignore_ha_job: 'g1' });
    });

    it('checks once for a gate the caller already has', async () => {
      cmsClient.postAuthenticated.mockResolvedValue(ok);
      await service.haStop('user', 'h1', 'hadb', { ignoreHaJob: 'g1' });
      expect(tasks()).toEqual(['ha_stop']);
      expect(cmsClient.postAuthenticated.mock.calls[0][1]).toMatchObject({ ignore_ha_job: 'g1' });
    });
  });
});
