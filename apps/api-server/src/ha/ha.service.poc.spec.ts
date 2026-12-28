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
  let isDbLoginActive: jest.Mock;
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
  const cmsNode = (host: string) => ({ host, ssh_port: '22', os_user: 'cubrid', os_password: 'pw', hostkey_sha256: `SHA256:${host}` });

  beforeEach(async () => {
    cmsClient = { postAuthenticated: jest.fn().mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', uuid: 'u1', job_status: 'running' }) };
    isDbLoginActive = jest.fn();
    registry = { add: jest.fn(), list: jest.fn().mockResolvedValue([]), markGone: jest.fn().mockResolvedValue(true) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HaService,
        { provide: HostService, useValue: { findHostInternal: jest.fn().mockResolvedValue(host) } },
        { provide: CmsHttpsClientService, useValue: cmsClient },
        { provide: DatabaseUserService, useValue: { isDbLoginActive } },
        { provide: HaJobRegistry, useValue: registry },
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
      task: 'ha_task',
      action: 'plan',
      job: 'add_nodes',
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
    await service.addNodes('user', 'h1', { ...base, action: 'plan', confirmFullRestart: true, serviceHeartbeat: false });
    expect(sent()).toEqual(expect.objectContaining({ service_heartbeat: 'no' }));
    expect(JSON.parse(JSON.stringify(sent()))).not.toHaveProperty('confirm_full_restart');
    cmsClient.postAuthenticated.mockClear();
    await service.addNodes('user', 'h1', { ...base, action: 'run', confirmFullRestart: true, serviceHeartbeat: true });
    const body = JSON.parse(JSON.stringify(sent()));
    expect(body).toEqual(expect.objectContaining({ confirm_full_restart: 'yes', service_heartbeat: 'yes' }));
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
  });

  it('checks a node over ssh at the address given', async () => {
    await service.checkSshConnection('user', 'h1', { host: 'nx1', sshPort: 22, osUser: 'cubrid', ip: '10.0.0.21' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_task', action: 'check_ssh', host: 'nx1', ip: '10.0.0.21' }));
  });

  it('gives a failed node login back per node, with no job and no record, and keeps other failures as errors', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({
      status: 'failure', note: 'ns1: port 22 refused', task: 'ha_task',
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

    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'another job is running: u0', task: 'ha_task' });
    await expect(service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] })).rejects.toBeTruthy();
  });

  it('sends the removal of an earlier node\'s records with the dba passwords only with a run that agreed to it, and the log hides them', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'ha_task', uuid: 'u1', job_status: 'running' });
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
      cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: `${code} why`, task: 'ha_task', error: code, message: `${code} why`, error_action: 'Fix it' });
      expect(await service.addNodes('user', 'h1', req)).toEqual({ refused: true, error: code, message: `${code} why`, error_action: 'Fix it' });
    }
    expect(registry.add).not.toHaveBeenCalled();
    const rb = await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('ns1'), role: 'slave' }], existingNodes: [] });
    expect(rb).toMatchObject({ refused: true, error: 'job_dir_no_room' });
    // With the node logins' results it is a failed login, as before.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'x', task: 'ha_task', error: 'script_unsafe', message: 'x', node_checks: [] });
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ login_failed: true, error: 'script_unsafe' });
  });

  it('answers a started run with its uuid and why it could not be kept when the record cannot be written', async () => {
    registry.add.mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    const res = await service.addNodes('user', 'h1', { action: 'run', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [] });
    expect(res).toMatchObject({ uuid: 'u1', registry_error: 'ENOSPC: no space left on device' });
  });

  it('asks nothing about other jobs before a start or an undo, and gives CMS\'s busy back as data, with the job running on this host when CMS names it', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'busy: job u0 is running', task: 'ha_task' });
    const req = { action: 'plan' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [] };
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ busy: true, error: 'busy', message: 'busy: job u0 is running' });
    expect(cmsClient.postAuthenticated.mock.calls.map((c) => [c[1].task, c[1].action])).toEqual([['getallsysparam', undefined], ['ha_task', 'plan']]);
    const owner = { host: 'hamaster', uuid: 'u0', task: 'ha_task', job: 'add_nodes', status: 'running' };
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'busy', task: 'ha_task', error: 'busy', message: 'another job runs on this server', lock_owner: owner });
    const busy = { busy: true, error: 'busy', message: 'another job runs on this server', lock_owner: { ...owner, hostUid: 'h1' } };
    expect(await service.addNodes('user', 'h1', req)).toMatchObject(busy);
    expect(await service.addNodes('user', 'h1', { ...req, action: 'run' })).toMatchObject(busy);
    expect(registry.add).not.toHaveBeenCalled();
    cmsClient.postAuthenticated.mockClear();
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [] })).toMatchObject(busy);
    expect(cmsClient.postAuthenticated.mock.calls.map((c) => [c[1].task, c[1].action])).toEqual([['ha_task', 'rollback']]);
  });

  it('undoes without the nodes gone for good when asked, and sends none otherwise', async () => {
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [node('hasl1')], abandonNodes: ['ns1'] });
    expect(sent()).toEqual(expect.objectContaining({ action: 'rollback', uuid: 'u1', abandon_nodes: ['ns1'] }));
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [], existingNodes: [], abandonNodes: [] });
    expect(sent()).not.toHaveProperty('abandon_nodes');
  });

  it('answers a job CMS no longer has as gone, and marks its record', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: u9', task: 'ha_task' });
    expect(await service.addNodesStatus('user', 'h1', { uuid: 'u9', offset: 0 })).toEqual({
      uuid: 'u9', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job: u9',
    });
    expect(registry.markGone).toHaveBeenCalledWith('user', 'h1', 'u9');
    // Any other failure stays an error.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'invalid uuid or offset', task: 'ha_task' });
    await expect(service.addNodesStatus('user', 'h1', { uuid: 'bad', offset: 0 })).rejects.toBeTruthy();
  });

  it('answers and keeps a run CMS gave up answering the start of, by the lock line of its jobs answer', async () => {
    const req = { action: 'run' as const, newNodes: [{ ...node('ns1'), role: 'slave' as const }], existingNodes: [node('hasl1')] };
    const wait = jest.spyOn(service as unknown as { wait: (ms: number) => Promise<void> }, 'wait').mockResolvedValue(undefined);
    const jobsAsked = () => cmsClient.postAuthenticated.mock.calls.filter((c) => c[1].action === 'jobs').length;
    // CMS gives up answering every start; its jobs answers have `locks` in turn (the last one from then on) and `rows`.
    const cms = (locks: string[], rows: unknown[] = []) => {
      let asked = 0;
      cmsClient.postAuthenticated.mockReset().mockImplementation(async (_host: unknown, r: { task: string; action?: string }) => {
        if (r.task !== 'ha_task') return { status: 'failure', note: 'cannot open', task: r.task };
        if (r.action !== 'jobs') return { status: 'failure', note: 'timeout', task: 'ha_task' };
        const lock = locks[Math.min(asked, locks.length - 1)];
        asked += 1;
        return { status: 'success', note: 'none', task: 'ha_task', jobs: lock.startsWith('running') ? rows : [], lock };
      });
    };
    // Still logging in to the nodes (reserved for this run), then its script runs: only then is it answered and kept.
    cms(['starting r7 1765414800 add_nodes run', 'starting r7 1765414802 add_nodes run', 'running r7 4242 1765414900']);
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ uuid: 'r7', action: 'run', job_status: 'running' });
    expect(registry.add).toHaveBeenCalledWith('user', 'h1', expect.objectContaining({ uuid: 'r7', action: 'run' }));
    expect(jobsAsked()).toBe(3);
    expect(wait).toHaveBeenCalledTimes(2);
    // Its script already runs.
    cms(['running r8 4242 1765414900'], [{ uuid: 'r8', job: 'add_nodes', action: 'run', job_status: 'running' }]);
    expect(await service.addNodes('user', 'h1', req)).toMatchObject({ uuid: 'r8' });
    // Reserved but never seen running (its start failed and left no job, another job runs instead, or it is still on
    // its way after the last look), no job on the lock, or not a run of this job: the failure stays and nothing is kept.
    registry.add.mockClear();
    for (const locks of [['starting r9 1765414800 add_nodes run', ''], ['starting r9 1765414800 add_nodes run', 'running z1 4242 1765414900'], [''], ['starting p1 1765414800 add_nodes plan'], ['starting x1 1765414800 other_job run']]) {
      cms(locks);
      await expect(service.addNodes('user', 'h1', req)).rejects.toBeTruthy();
    }
    cms(['starting r9 1765414800 add_nodes run']);
    await expect(service.addNodes('user', 'h1', req)).rejects.toBeTruthy();
    expect(jobsAsked()).toBe(6);
    cms(['running p2 4242 1765414900'], [{ uuid: 'p2', job: 'add_nodes', action: 'plan', job_status: 'running' }]);
    await expect(service.addNodes('user', 'h1', req)).rejects.toBeTruthy();
    // A plan's start is not looked for.
    cms(['starting p3 1765414800 add_nodes plan']);
    await expect(service.addNodes('user', 'h1', { ...req, action: 'plan' })).rejects.toBeTruthy();
    expect(cmsClient.postAuthenticated.mock.calls.map((c) => c[1].action)).not.toContain('jobs');
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('takes CMS\'s no_such_job field first, and its note only without the field, but not from a cancel', async () => {
    // A cancel: the job may still be starting (no job file yet), so it stays an error and its record is not marked gone.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such running job: c1', task: 'ha_task', error: 'no_such_job' });
    await expect(service.cancelAddNodes('user', 'h1', { uuid: 'c1' })).rejects.toBeTruthy();
    expect(registry.markGone).not.toHaveBeenCalled();
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: c2', task: 'ha_task', error: 'no_such_job' });
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c2', newNodes: [], existingNodes: [] })).toMatchObject({ job_status: 'gone' });
    // Another code wins over the note.
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such job: c3', task: 'ha_task', error: 'other' });
    await expect(service.addNodesStatus('user', 'h1', { uuid: 'c3' })).rejects.toBeTruthy();
  });

  it('gives a cancel of an ended job (or one that could not be sent) and a rollback leaving out a node that answers back as refusals, as data', async () => {
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'no such running job: c1', task: 'ha_task', error: 'job_not_running' });
    expect(await service.cancelAddNodes('user', 'h1', { uuid: 'c1' })).toEqual({ refused: true, error: 'job_not_running', message: 'no such running job: c1', error_action: undefined });
    cmsClient.postAuthenticated.mockResolvedValue({ status: 'failure', note: 'the cancel could not be sent to the job: Operation not permitted', task: 'ha_task', error: 'cancel_failed' });
    expect(await service.cancelAddNodes('user', 'h1', { uuid: 'c1' }))
      .toEqual({ refused: true, error: 'cancel_failed', message: 'the cancel could not be sent to the job: Operation not permitted', error_action: undefined });
    cmsClient.postAuthenticated.mockResolvedValue({
      status: 'failure', note: 'ns1 answers', task: 'ha_task', error: 'abandon_node_alive', message: 'ns1 answers on the network', error_action: 'Give its account',
    });
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c1', newNodes: [], existingNodes: [], abandonNodes: ['ns1'] }))
      .toEqual({ refused: true, error: 'abandon_node_alive', message: 'ns1 answers on the network', error_action: 'Give its account' });
    // A node whose name does not resolve on the CMS host: refused until the user checked it elsewhere.
    cmsClient.postAuthenticated.mockResolvedValue({
      status: 'failure', note: 'x', task: 'ha_task', error: 'abandon_node_unchecked', message: 'ns1 does not resolve on this server', error_action: 'Check it',
    });
    expect(await service.rollbackAddNodes('user', 'h1', { uuid: 'c1', newNodes: [], existingNodes: [], abandonNodes: ['ns1'] }))
      .toEqual({ refused: true, error: 'abandon_node_unchecked', message: 'ns1 does not resolve on this server', error_action: 'Check it' });
    expect(registry.markGone).not.toHaveBeenCalled();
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
    isDbLoginActive.mockReturnValue(false);
    await service.addNodes('user', 'h1', { action: 'plan', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [], checkDbNames: ['hadb'] });
    expect(sent()).not.toHaveProperty('db_accounts');
  });

  it('reads status, cancels, and cleans up with the new nodes\' logins', async () => {
    await service.addNodesStatus('user', 'h1', { uuid: 'u1', offset: 30 });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_task', action: 'status', uuid: 'u1', offset: '30' }));
    cmsClient.postAuthenticated.mockClear();
    await service.cancelAddNodes('user', 'h1', { uuid: 'u1' });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_task', action: 'cancel', uuid: 'u1' }));
    cmsClient.postAuthenticated.mockClear();
    await service.rollbackAddNodes('user', 'h1', { uuid: 'u1', newNodes: [{ ...node('nx1'), role: 'slave' }], existingNodes: [node('hasl1')] });
    expect(sent()).toEqual(expect.objectContaining({ task: 'ha_task', action: 'rollback', uuid: 'u1', new_nodes: [{ role: 'slave', ...cmsNode('nx1') }], existing_nodes: [cmsNode('hasl1')] }));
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
});
