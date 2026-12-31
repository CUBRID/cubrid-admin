import { Test, TestingModule } from '@nestjs/testing';
import { HaService } from './ha.service';
import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { DatabaseUserService } from '@database/user/database-user.service';
import { HaJobRegistry } from './ha-job-registry';
import { sanitizeForLog } from '@util';

// POC (HA node add): what the HA job task (ha_task) gets from the wizard's requests.
describe('HaService HA node add POC', () => {
  let service: HaService;
  let cmsClient: { postAuthenticated: jest.Mock };
  let activeDbLoginUser: jest.Mock;
  let findHostInternal: jest.Mock;
  let registry: { add: jest.Mock; list: jest.Mock; markGone: jest.Mock };
  const host = {
    uid: 'h1', id: 'admin', address: '10.0.0.1', port: 8001, token: 't', alias: 'm',
    dbProfiles: {
      hadb: { dbname: 'hadb', id: 'dba', password: 'dbpw' },
      hadb2: { dbname: 'hadb2', id: 'dba', password: 'dbpw2' },
      gone: { dbname: 'gone', id: 'dba', password: 'x', loggedOut: true },
    },
  };
  // The first ha_task request (a node add reads cubrid_ha.conf before it).
  const sent = () => cmsClient.postAuthenticated.mock.calls.map((c) => c[1]).find((r) => r.task === 'ha_task');
  const node = (host: string) => ({ host, sshPort: 22, osUser: 'cubrid', osPassword: 'pw', hostKeyFingerprint: `SHA256:${host}` });
  const login = (host: string) => ({ host, ssh_port: '22', os_user: 'cubrid', os_password: 'pw', hostkey_sha256: `SHA256:${host}` });
  // A request as CMS gets it: every key counts, as the script refuses one it does not know.
  const wire = () => JSON.parse(JSON.stringify(sent()));
  const refusal = (code: string, message: string, more: Record<string, unknown> = {}, action = '') => (
    { status: 'failure', note: message, task: 'ha_task', cms: { code, message, action }, ...more });

  beforeEach(async () => {
    cmsClient = { postAuthenticated: jest.fn().mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', uuid: 'u1', job_status: 'running' }) };
    activeDbLoginUser = jest.fn();
    findHostInternal = jest.fn().mockResolvedValue(host);
    registry = { add: jest.fn(), list: jest.fn().mockResolvedValue([]), markGone: jest.fn().mockResolvedValue(true) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HaService,
        { provide: HostService, useValue: { findHostInternal } },
        { provide: CmsHttpsClientService, useValue: cmsClient },
        { provide: DatabaseUserService, useValue: { activeDbLoginUser } },
        { provide: HaJobRegistry, useValue: registry },
      ],
    }).compile();
    service = module.get(HaService);
  });

  it('plans with every node, no confirmation, and the logins of the databases logged in to now only', async () => {
    activeDbLoginUser.mockImplementation((_u, _h, db) => (db === 'hadb' || db === 'gone' ? 'dba' : undefined));
    const res = await service.addNodes('user', 'h1', {
      action: 'plan',
      newNodes: [{ ...node('nx1'), role: 'slave' }, { ...node('ny1'), role: 'replica' }],
      existingNodes: [node('hasl1')],
      confirmMasterRestart: true,
      checkDbNames: ['hadb', 'hadb2', 'gone'],
    });
    expect(wire()).toEqual({
      task: 'ha_task',
      token: 't',
      action: 'plan',
      login: [login('nx1'), login('ny1'), login('hasl1')],
      new: ['slave:nx1:22:cubrid', 'replica:ny1:22:cubrid'],
      existing: ['hasl1:22:cubrid'],
      // hadb2: saved login only; gone: logged out. Neither goes.
      db_accounts: [{ db: 'hadb', user: 'dba', password: 'dbpw' }],
    });
    expect(res).toMatchObject({ uuid: 'u1', job_status: 'running' });
  });

  it('sends the group\'s ha_port_id from this host\'s cubrid_ha.conf, and none when it cannot be read', async () => {
    const reply = (port: string | null) => async (_h: unknown, req: { task: string }) => {
      if (req.task !== 'getallsysparam') return { status: 'success', note: 'none', task: 'ha_task', uuid: 'u1', job_status: 'running' };
      if (port === null) return { status: 'failure', note: 'cannot open', task: 'getallsysparam' };
      return { status: 'success', note: 'none', task: 'getallsysparam', conflist: [{ confname: 'haconf', confdata: ['[common]', `ha_port_id=${port}`] }] };
    };
    cmsClient.postAuthenticated.mockImplementation(reply('59911'));
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    expect(cmsClient.postAuthenticated.mock.calls[0][1]).toEqual(expect.objectContaining({ task: 'getallsysparam', confname: 'haconf' }));
    expect(sent()).toMatchObject({ action: 'plan', ha_port_id: '59911' });
    cmsClient.postAuthenticated.mockClear().mockImplementation(reply(null));
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    expect(sent()).not.toHaveProperty('ha_port_id');
  });

  it('runs a promotion with the databases picked and the confirmations given, and no database logins', async () => {
    activeDbLoginUser.mockReturnValue('dba');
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
    expect(wire()).toEqual({
      task: 'ha_task',
      token: 't',
      action: 'run',
      login: [login('nx1')],
      new: ['slave:nx1:22:cubrid'],
      db: ['hadb', 'hadb2'],
      confirm_master_restart: true,
      confirm_other_db_restart: true,
      rollback_convert: true,
      no_start_ha: true,
    });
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
    expect(wire()).toEqual({
      task: 'ha_task',
      token: 't',
      action: 'run',
      login: [{ ...login('nx1'), ip: '10.0.0.21' }, login('hasl1')],
      new: ['slave:nx1:22:cubrid'],
      existing: ['hasl1:22:cubrid'],
      node_ip: ['nx1=10.0.0.21'],
      name_resolution: 'cubrid_hosts',
      hosts_entry: ['m=10.0.0.1'],
      transfer_limit_mb: '0',
    });
    // The run's record keeps the address too: an undo reaches the node the same way.
    expect(registry.add.mock.calls[0][2].newNodes[0]).toMatchObject({ host: 'nx1', ip: '10.0.0.21' });
  });

  it('leaves out every setting not given and every choice that is off', async () => {
    await service.addNodes('user', 'h1', {
      action: 'run', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [], hostsEntries: [], startHa: true, serviceHeartbeat: true, autoRollback: false,
      rollbackConvert: true, confirmFullRestart: false,
    });
    expect(wire()).toEqual({ task: 'ha_task', token: 't', action: 'run', login: [login('nx1')], new: ['slave:nx1:22:cubrid'] });
  });

  it('sends the options with the plan and the run, and the agreement to a full restart with the run only', async () => {
    const base = { newNodes: [{ ...node('nx1'), role: 'slave' as const }], existingNodes: [], confirmFullRestart: true, serviceHeartbeat: false, autoRollback: true };
    const both = { task: 'ha_task', token: 't', login: [login('nx1')], new: ['slave:nx1:22:cubrid'], no_service_heartbeat: true, auto_rollback: true };
    await service.addNodes('user', 'h1', { ...base, action: 'plan' });
    expect(wire()).toEqual({ ...both, action: 'plan' });
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...base, action: 'run' });
    expect(wire()).toEqual({ ...both, action: 'run', confirm_full_restart: true });
  });

  it('checks this host with no node login, and the databases logged in to now', async () => {
    activeDbLoginUser.mockImplementation((_u, _h, db) => (db === 'hadb' ? 'dba' : undefined));
    expect(await service.checkServer('user', 'h1', { dbNames: ['hadb'], checkDbNames: ['hadb', 'hadb2'] })).toMatchObject({ uuid: 'u1' });
    expect(wire()).toEqual({ task: 'ha_task', token: 't', action: 'check_server', db: ['hadb'], db_accounts: [{ db: 'hadb', user: 'dba', password: 'dbpw' }] });
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('checks the options with every node, and neither an agreement nor a database login', async () => {
    await service.checkOptions('user', 'h1', { newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [node('hasl1')], nameResolution: 'cubrid_hosts', startHa: false });
    expect(wire()).toEqual({
      task: 'ha_task', token: 't', action: 'check_options', login: [login('nx1'), login('hasl1')],
      new: ['slave:nx1:22:cubrid'], existing: ['hasl1:22:cubrid'], name_resolution: 'cubrid_hosts', no_start_ha: true,
    });
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('checks a node: its key first, with no password, then its login and its check', async () => {
    const key = { hostkey_type: 'ed25519', hostkey_sha256: 'SHA256:nx1', hostkeys: [{ type: 'ed25519', sha256: 'SHA256:nx1' }] };
    cmsClient.postAuthenticated.mockResolvedValue(refusal('hostkey_unknown', 'nx1: confirm its key', {
      ...key, node_checks: [{ node: 'nx1', code: 'hostkey_unknown', message: 'nx1: confirm its key', action: '' }],
    }));
    const first = { host: 'nx1', sshPort: 22, osUser: 'cubrid', ip: '10.0.0.21', role: 'slave' as const };
    // A password typed before the key is confirmed stays here.
    expect(await service.checkNode('user', 'h1', { ...first, osPassword: 'pw' })).toMatchObject({ result: 'hostkey_unknown', message: 'nx1: confirm its key', ...key });
    expect(wire()).toEqual({
      task: 'ha_task', token: 't', action: 'check_node', login: [{ host: 'nx1', ssh_port: '22', os_user: 'cubrid', ip: '10.0.0.21' }],
      new: ['slave:nx1:22:cubrid'], node_ip: ['nx1=10.0.0.21'],
    });
    cmsClient.postAuthenticated.mockClear().mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', uuid: 'c1', action: 'check_node', job_status: 'running', ...key });
    // An existing node (no role), at its key.
    expect(await service.checkNode('user', 'h1', node('hasl1'))).toEqual({ uuid: 'c1', action: 'check_node', job_status: 'running', ...key });
    expect(wire()).toEqual({ task: 'ha_task', token: 't', action: 'check_node', login: [login('hasl1')], existing: ['hasl1:22:cubrid'] });
    expect(JSON.stringify(sanitizeForLog(sent()))).not.toContain('"pw"');
  });

  it('gives a node\'s failed login as its result, and a busy host or a cause on this server as for a start', async () => {
    const checks = [{ node: 'nx1', code: 'auth_failed', message: 'nx1: login refused', action: 'Check the password' }];
    cmsClient.postAuthenticated.mockResolvedValue(refusal('login_failed', 'nx1: login refused', { node_checks: checks }));
    expect(await service.checkNode('user', 'h1', node('nx1'))).toEqual({ result: 'auth_failed', message: 'nx1: login refused', error_action: 'Check the password', node_checks: checks });
    cmsClient.postAuthenticated.mockResolvedValue(refusal('busy', 'busy: u0', { lock_owner: { uuid: 'u0' } }));
    expect(await service.checkNode('user', 'h1', node('nx1'))).toMatchObject({ busy: true, lock_owner: { uuid: 'u0', hostUid: 'h1' } });
    // Not tried: CMS's own cause, not the node's line.
    cmsClient.postAuthenticated.mockResolvedValue(refusal('job_dir_unwritable', 'cannot write lock', { node_checks: [{ node: 'nx1', code: 'not_started', message: 'nx1: not logged in', action: '' }] }, 'Free room'));
    expect(await service.checkNode('user', 'h1', node('nx1'))).toMatchObject({ result: 'job_dir_unwritable', message: 'cannot write lock', error_action: 'Free room' });
    cmsClient.postAuthenticated.mockResolvedValue(refusal('script_unsafe', 'why'));
    expect(await service.checkNode('user', 'h1', node('nx1'))).toEqual({ refused: true, error: 'script_unsafe', message: 'why', error_action: '' });
  });

  it('gives a failed node login back per node, with no job and no record, and keeps other failures as errors', async () => {
    const checks = [{ node: 'ns1', code: 'port_refused', message: 'ns1: port 22 refused', action: 'Start sshd on ns1' }, { node: 'hasl1', code: 'ok' }];
    cmsClient.postAuthenticated.mockResolvedValue(refusal('login_failed', 'ns1: port 22 refused', { node_checks: checks }, 'Start sshd on ns1'));
    const res = await service.addNodes('user', 'h1', { action: 'run', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [node('hasl1')] });
    expect(res).toEqual({ login_failed: true, error: 'login_failed', message: 'ns1: port 22 refused', error_action: 'Start sshd on ns1', node_checks: checks });
    expect(registry.add).not.toHaveBeenCalled();
    const rb = await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] });
    expect(rb).toMatchObject({ login_failed: true, error: 'login_failed' });

    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'something else', task: 'ha_task' });
    await expect(service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] })).rejects.toBeTruthy();
  });

  it('sends the removal of an earlier node\'s records with the dba passwords only with a run that agreed to it, and the log hides them', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', uuid: 'u1', job_status: 'running' });
    const req = { newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [node('hasl1')], dbaPasswords: [{ db: 'hadb', password: 'dbapw' }, { db: 'db2', password: '' }] };
    await service.addNodes('user', 'h1', { ...req, action: 'run', confirmOldRecordsRemoval: true });
    expect(sent()).toMatchObject({ confirm_old_records_removal: true, dba_passwords: [{ db: 'hadb', password: 'dbapw' }, { db: 'db2', password: '' }] });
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

  it('gives a start CMS refused before the node logins back as data, with no record', async () => {
    const req = { action: 'run' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [node('hasl1')] };
    for (const code of ['script_tampered', 'job_dir_unwritable', 'interface_mismatch', 'not_started']) {
      cmsClient.postAuthenticated.mockResolvedValue(refusal(code, `${code} why`, {}, 'Fix it'));
      expect(await service.addNodes('user', 'h1', req)).toEqual({ refused: true, error: code, message: `${code} why`, error_action: 'Fix it' });
    }
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('answers a started run with its uuid and why it could not be kept when the record cannot be written', async () => {
    registry.add.mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    const res = await service.addNodes('user', 'h1', { action: 'run', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    expect(res).toMatchObject({ uuid: 'u1', registry_error: 'ENOSPC: no space left on device' });
  });

  it('asks nothing about other jobs before a start or an undo, and gives CMS\'s busy back as data, with the job running on this host when CMS names it', async () => {
    cmsClient.postAuthenticated.mockResolvedValue(refusal('busy', 'busy: job u0 is running'));
    const req = { action: 'plan' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ busy: true, error: 'busy', message: 'busy: job u0 is running' });
    expect(cmsClient.postAuthenticated.mock.calls.map((c) => [c[1].task, c[1].action])).toEqual([['getallsysparam', undefined], ['ha_task', 'plan']]);
    const owner = { host: 'hamaster', uuid: 'u0', task: 'ha_task', job: 'add_nodes', status: 'running' };
    cmsClient.postAuthenticated.mockResolvedValue(refusal('busy', 'another job runs on this server', { lock_owner: owner }));
    const busy = { busy: true, error: 'busy', message: 'another job runs on this server', lock_owner: { ...owner, hostUid: 'h1' } };
    expect(await service.addNodes('user', 'h1', req)).toMatchObject(busy);
    expect(await service.addNodes('user', 'h1', { ...req, action: 'run' })).toMatchObject(busy);
    expect(registry.add).not.toHaveBeenCalled();
    cmsClient.postAuthenticated.mockClear();
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [] })).toMatchObject(busy);
    expect(cmsClient.postAuthenticated.mock.calls.map((c) => [c[1].task, c[1].action])).toEqual([['ha_task', 'rollback']]);
  });

  it('undoes with the nodes\' logins only, without the nodes gone for good, and sends what was agreed for this undo only', async () => {
    const nodes = { newNodes: [{ ...node('ns1'), role: 'slave' as const, ip: '10.0.0.21' }], existingNodes: [node('hasl1')] };
    const base = { task: 'ha_task', token: 't', action: 'rollback', uuid: 'u1' };
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', ...nodes });
    expect(wire()).toEqual({ ...base, login: [{ ...login('ns1'), ip: '10.0.0.21' }, login('hasl1')] });
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', ...nodes, abandonNodes: ['ns1'], overwriteChanged: true, confirmAbandonUnchecked: true });
    expect(wire()).toEqual({ ...base, login: [login('hasl1')], abandon_node: ['ns1'], overwrite_changed: true, confirm_abandon_unchecked: true });
    cmsClient.postAuthenticated.mockClear();
    // Every other node gone: no login at all.
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', ...nodes, abandonNodes: ['ns1', 'hasl1'] });
    expect(wire()).toEqual({ ...base, abandon_node: ['ns1', 'hasl1'] });
  });

  it('gives the script\'s state at the top of a status, under what CMS decides, with the plan\'s nodes and the time waited', async () => {
    const status = (more: Record<string, unknown>) => cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', uuid: 'u1', now: 1030, output: '', next_offset: '0', ...more });
    const ask = () => service.addNodesStatus('user', 'h1', { uuid: 'u1' });
    status({
      job_status: 'running', phase: 'run', plan: { nodes: [{ host: 'm' }] },
      status_json: { interface: '1.0', job_status: 'success', phase: 'done', action: 'run', step_no: 3, waiting_for: 'master_server', waiting_since: 1000 },
    });
    expect(await ask()).toEqual(expect.objectContaining({ job_status: 'running', phase: 'run', action: 'run', step_no: 3, waiting_for: 'master_server', waiting_sec: 30, nodes: [{ host: 'm' }] }));
    expect(await ask()).not.toHaveProperty('status_json');
    // A check: its result as it is.
    const check = { stage: 'server', result: 'fail', errors: [{ code: 'no_room', node: 'm', message: 'x', action: 'y' }], warnings: [], info: {} };
    status({ job_status: 'fail', phase: 'done', check, status_json: { error: 'no_room' } });
    expect(await ask()).toMatchObject({ job_status: 'fail', error: 'no_room', check });
    // The script died: its last words still say running; CMS's cause takes the place of its error.
    const cms = { code: 'interrupted', message: 'the script is gone', action: 'Roll it back' };
    status({ job_status: 'interrupted', phase: 'done', cms, status_json: { job_status: 'running', error: '', waiting_since: 1000 } });
    const died = await ask();
    expect(died).toMatchObject({ job_status: 'interrupted', phase: 'done', error: 'interrupted', message: 'the script is gone', error_action: 'Roll it back', cms });
    expect(died).not.toHaveProperty('waiting_sec');
    // A rollback that died before it began: why it did not start, not the job's own error.
    status({ job_status: 'fail', phase: 'done', cms: { code: 'rollback_died_before_start', message: 'roll it back again', action: '' }, status_json: { error: 'command_failed' } });
    expect(await ask()).toMatchObject({ error: 'command_failed', rollback_not_started: 'rollback_died_before_start', rollback_not_started_message: 'roll it back again' });
    // A left out node that answers: the script's own words, the job as it was.
    status({ job_status: 'interrupted', phase: 'done', status_json: { error: 'interrupted', rollback_not_started: 'abandon_node_alive', rollback_not_started_message: 'ns1 answers' } });
    expect(await ask()).toMatchObject({ job_status: 'interrupted', error: 'interrupted', rollback_not_started: 'abandon_node_alive' });
  });

  it('answers a job CMS no longer has as gone, and marks its record', async () => {
    cmsClient.postAuthenticated.mockResolvedValue(refusal('no_such_job', 'no such job: u9'));
    expect(await service.addNodesStatus('user', 'h1', { uuid: 'u9', offset: 0 })).toEqual({
      uuid: 'u9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: u9',
    });
    expect(registry.markGone).toHaveBeenCalledWith('user', 'h1', 'u9');
    // Any other failure stays an error.
    cmsClient.postAuthenticated.mockResolvedValue(refusal('invalid_request', 'invalid uuid or offset'));
    await expect(service.addNodesStatus('user', 'h1', { uuid: 'bad', offset: 0 })).rejects.toBeTruthy();
  });

  it('follows a start CMS gave up answering to its real answer, with the job\'s own uuid from the lock line', async () => {
    jest.useFakeTimers();
    try {
      const nodes = { newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
      // CMS gives up on every start, goes on with it as its task 77, and ends it with `end` (after one more look, at
      // `endsAt` or later).
      const cms = (lock: string, end: Record<string, unknown>, jobs: unknown[] = [], endsAt = 0) => {
        let looks = 0;
        cmsClient.postAuthenticated.mockReset().mockImplementation(async (_h: unknown, r: { task: string; action?: string; uuid?: string }) => {
          if (r.task === 'gettaskstatus') {
            expect(r.uuid).toBe('77');
            looks += 1;
            return looks < 2 || Date.now() < endsAt ? { status: 'success', note: 'none', uuid: '77', 'job-status': 'running' } : { task: 'ha_task', ...end, uuid: '77' };
          }
          if (r.task !== 'ha_task') return { status: 'failure', note: 'cannot open', task: r.task };
          if (r.action === 'jobs') return { status: 'success', note: 'none', task: 'ha_task', jobs, lock };
          return { status: 'failure', note: 'timeout', task: 'ha_task', uuid: '77', 'job-status': 'running' };
        });
      };
      const settle = async (call: Promise<unknown>) => {
        const done = call.then((value) => ({ value }), (error) => ({ error }));
        await jest.advanceTimersByTimeAsync(120_000);
        return done as Promise<{ value?: unknown; error?: unknown }>;
      };
      const ok = { status: 'success', note: 'none', 'job-status': 'success', job_status: 'running' };
      cms('starting r7 1765414800 add_nodes run', { ...ok, action: 'run' });
      expect((await settle(service.addNodes('user', 'h1', { action: 'run', ...nodes }))).value).toEqual({ uuid: 'r7', action: 'run', job_status: 'running' });
      expect(registry.add).toHaveBeenCalledWith('user', 'h1', expect.objectContaining({ uuid: 'r7' }));
      // Asked once only: nothing is sent again.
      expect(cmsClient.postAuthenticated.mock.calls.filter((c) => c[1].action === 'run')).toHaveLength(1);
      // The slowest start CMS allows (107 s, 30 of them before it gave up answering).
      cms('starting r8 1765414800 add_nodes run', { ...ok, action: 'run' }, [], Date.now() + 77_000);
      expect((await settle(service.addNodes('user', 'h1', { action: 'run', ...nodes }))).value).toMatchObject({ uuid: 'r8' });
      // Its script already runs; a check is found the same way.
      cms('running c8 4242 1765414900', { ...ok, action: 'check_node' }, [{ uuid: 'c8', job: 'add_nodes', action: 'check_node' }]);
      expect((await settle(service.checkNode('user', 'h1', node('nx1')))).value).toMatchObject({ uuid: 'c8' });
      // An undo is of the job asked for.
      cms('', { ...ok, action: 'rollback' });
      expect((await settle(service.rollbackAddNodes('user', 'h1', { uuid: 'u1', ...nodes }))).value).toMatchObject({ uuid: 'u1' });
      // A refusal that came late is the same refusal.
      registry.add.mockClear();
      const checks = [{ node: 'ns1', code: 'login_timeout', message: 'ns1: no answer', action: '' }];
      cms('starting r9 1765414800 add_nodes run', { ...refusal('login_failed', 'ns1: no answer', { node_checks: checks }), 'job-status': 'error' });
      expect((await settle(service.addNodes('user', 'h1', { action: 'run', ...nodes }))).value).toMatchObject({ login_failed: true, node_checks: checks });
      // Started, but its uuid is not known (another action on the lock), or never answered: the timeout stays.
      for (const [lock, end] of [['starting p1 1765414800 add_nodes plan', ok], ['starting r9 1765414800 add_nodes run', { status: 'success', 'job-status': 'running' }]] as const) {
        cms(lock, end);
        const { error } = await settle(service.addNodes('user', 'h1', { action: 'run', ...nodes }));
        expect(error).toMatchObject({ additionalData: { response: { note: 'timeout' } } });
      }
      expect(registry.add).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('takes a job CMS does not have as gone from a status or an undo, but not from a cancel', async () => {
    // A cancel: the job may still be starting (no job file yet), so it stays an error and its record is not marked gone.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such running job: c1', task: 'ha_task', error: 'no_such_job' });
    await expect(service.cancelAddNodes('user', 'h1', { uuid: 'c1' })).rejects.toBeTruthy();
    expect(registry.markGone).not.toHaveBeenCalled();
    cmsClient.postAuthenticated.mockResolvedValue(refusal('no_such_job', 'no such job: c2'));
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c2', newNodes: [], existingNodes: [] })).toMatchObject({ job_status: 'gone' });
  });

  it('gives a cancel of an ended job, or one that could not be sent, back as a refusal', async () => {
    for (const [error, note] of [['job_not_running', 'no such running job: c1'], ['cancel_failed', 'the cancel could not be sent to the job: Operation not permitted']]) {
      cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note, task: 'ha_task', error });
      expect(await service.cancelAddNodes('user', 'h1', { uuid: 'c1' })).toEqual({ refused: true, error, message: note });
    }
  });

  it('asks CMS for the jobs running on this host', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', jobs: [{ uuid: 'j1', task: 'ha_task', job: 'add_nodes', job_status: 'running' }], lock: 'running j1' });
    const res = await service.heldJobs('user', 'h1');
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_task', action: 'jobs' }));
    expect(res).toMatchObject({ jobs: [{ uuid: 'j1', job_status: 'running' }], lock: 'running j1' });
  });

  it('keeps no record of a plan', async () => {
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('leaves the logins out when none is live', async () => {
    activeDbLoginUser.mockReturnValue(undefined);
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [], checkDbNames: ['hadb'] });
    expect(sent()).not.toHaveProperty('db_accounts');
  });

  it('sends a saved login only when the database is logged in to with that account (in any case)', async () => {
    // hadb: logged in as another account (not saved), so its saved dba login does not go; hadb2: DBA is dba.
    activeDbLoginUser.mockImplementation((_u, _h, db) => (db === 'hadb' ? 'public' : 'DBA'));
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [], checkDbNames: ['hadb', 'hadb2'] });
    expect(sent()).toMatchObject({ db_accounts: [{ db: 'hadb2', user: 'dba', password: 'dbpw2' }] });
  });

  it('lists the runs only of a host in the user\'s list', async () => {
    registry.list.mockResolvedValue([{ uuid: 'r1' }]);
    expect(await service.addNodesJobs('user', 'h1')).toEqual([{ uuid: 'r1' }]);
    findHostInternal.mockRejectedValueOnce(new Error('no such host'));
    await expect(service.addNodesJobs('user', 'hx')).rejects.toThrow('no such host');
    expect(registry.list).toHaveBeenCalledTimes(1);
  });

  it('reads status and cancels by the uuid', async () => {
    await service.addNodesStatus('user', 'h1', { uuid: 'u1', offset: 30 });
    expect(wire()).toEqual({ task: 'ha_task', token: 't', action: 'status', uuid: 'u1', offset: '30' });
    cmsClient.postAuthenticated.mockClear();
    await service.cancelAddNodes('user', 'h1', { uuid: 'u1' });
    expect(wire()).toEqual({ task: 'ha_task', token: 't', action: 'cancel', uuid: 'u1' });
  });

});
