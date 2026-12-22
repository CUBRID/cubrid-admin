import { Test, TestingModule } from '@nestjs/testing';
import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import {
  CMS_PERMISSION_TTL_MS,
  CmsAccountPermissionService,
  mayControlBrokers,
  mayReadHostStats,
  mayStartStopDatabase,
  mayStartStopHaNode,
  permissionsFromUserInfo,
} from './cms-account-permission.service';

describe('CmsAccountPermissionService', () => {
  const userId = 'user-1';
  const hostUid = 'host-1';
  const host = { uid: hostUid, id: 'qatest01', address: '10.0.0.1', port: 8001, token: 'tok' };
  const row = {
    '@id': 'qatest01',
    casauth: 'monitor',
    dbcreate: 'none',
    statusmonitorauth: 'admin',
    dbauth: [{ auth_info: [{ dbname: 'demodb', '@dbid': 'dba' }, { dbname: 'webdb', '@dbid': 'dba' }] }],
  };
  const userInfo = (...users: Array<Record<string, unknown>>) => ({
    task: 'getdbmtuserinfo',
    status: 'success',
    note: 'none',
    dblist: [],
    userlist: [{ user: users }],
  });

  let service: CmsAccountPermissionService;
  const findHostInternal = jest.fn();
  const client = { postAuthenticated: jest.fn() };

  beforeEach(async () => {
    jest.useRealTimers();
    findHostInternal.mockReset().mockResolvedValue(host);
    client.postAuthenticated.mockReset().mockResolvedValue(userInfo({ '@id': 'admin' }, row));
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CmsAccountPermissionService,
        { provide: HostService, useValue: { findHostInternal } },
        { provide: CmsHttpsClientService, useValue: client },
      ],
    }).compile();
    service = module.get(CmsAccountPermissionService);
  });

  describe('permissionsFromUserInfo', () => {
    it('reads the account\'s own row and its DB authority list', () => {
      expect(permissionsFromUserInfo('qatest01', userInfo({ '@id': 'admin', casauth: 'admin' }, row))).toEqual({
        username: 'qatest01',
        admin: false,
        casauth: 'monitor',
        dbcreate: 'none',
        statusmonitorauth: 'admin',
        dbnames: ['demodb', 'webdb'],
      });
    });

    it('counts a permission CMS does not send as none', () => {
      expect(permissionsFromUserInfo('qatest01', userInfo({ '@id': 'qatest01', dbauth: null }))).toMatchObject({
        casauth: 'none',
        dbcreate: 'none',
        statusmonitorauth: 'none',
        dbnames: [],
      });
    });

    it('gives an account missing from the list no permission', () => {
      expect(permissionsFromUserInfo('ghost', userInfo(row))).toMatchObject({
        casauth: 'none',
        dbcreate: 'none',
        statusmonitorauth: 'none',
        dbnames: [],
      });
    });
  });

  describe('rules', () => {
    const p = (casauth: string, dbcreate: string, statusmonitorauth: string, dbnames: string[] = []) =>
      ({ username: 'u', admin: false, casauth, dbcreate, statusmonitorauth, dbnames });

    it.each([
      ['admin', true],
      ['monitor', false],
      ['none', false],
    ])('broker control with broker permission %s: %s', (casauth, allowed) => {
      expect(mayControlBrokers(p(casauth, 'admin', 'admin'))).toBe(allowed);
    });

    it.each([
      ['admin', true],
      ['monitor', true],
      ['none', false],
    ])('host status with status-monitor permission %s: %s', (statusmonitorauth, allowed) => {
      expect(mayReadHostStats(p('none', 'none', statusmonitorauth))).toBe(allowed);
    });

    it('database start/stop with DB creation admin, or the database in the DB authority list', () => {
      expect(mayStartStopDatabase(p('none', 'admin', 'none'), 'demodb')).toBe(true);
      expect(mayStartStopDatabase(p('none', 'none', 'none', ['demodb']), 'demodb')).toBe(true);
      expect(mayStartStopDatabase(p('admin', 'none', 'admin', ['webdb']), 'demodb')).toBe(false);
    });

    it('HA node start/stop with DB creation admin, or every ha_db_list database in the DB authority list', () => {
      expect(mayStartStopHaNode(p('admin', 'admin', 'none'), ['demodb', 'webdb'])).toBe(true);
      expect(mayStartStopHaNode(p('admin', 'none', 'none', ['demodb', 'webdb']), ['demodb', 'webdb'])).toBe(true);
      expect(mayStartStopHaNode(p('admin', 'none', 'none', ['demodb']), ['demodb', 'webdb'])).toBe(false);
      // ha_db_list empty or unreadable: the targets are unknown.
      expect(mayStartStopHaNode(p('admin', 'none', 'none', ['demodb']), [])).toBe(false);
      expect(mayStartStopHaNode(p('admin', 'admin', 'none'), [])).toBe(true);
    });
  });

  it('gives the CMS admin account every permission without asking CMS', async () => {
    findHostInternal.mockResolvedValue({ ...host, id: 'admin' });
    await expect(service.getPermissions(userId, hostUid)).resolves.toMatchObject({ username: 'admin', admin: true });
    expect(client.postAuthenticated).not.toHaveBeenCalled();
  });

  it('asks CMS once and reuses the answer until it is CMS_PERMISSION_TTL_MS old', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await service.getPermissions(userId, hostUid);
    await service.getPermissions(userId, hostUid);
    expect(client.postAuthenticated).toHaveBeenCalledTimes(1);
    expect(client.postAuthenticated).toHaveBeenCalledWith('https://10.0.0.1:8001/cm_api', { task: 'getdbmtuserinfo', token: 'tok' });

    now.mockReturnValue(1_000_000 + CMS_PERMISSION_TTL_MS);
    await service.getPermissions(userId, hostUid);
    expect(client.postAuthenticated).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('asks CMS again when the host is connected with another account', async () => {
    await service.getPermissions(userId, hostUid);
    findHostInternal.mockResolvedValue({ ...host, id: 'other' });
    await expect(service.getPermissions(userId, hostUid)).resolves.toMatchObject({ username: 'other', casauth: 'none' });
    expect(client.postAuthenticated).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another server (Edit Host)', { address: '10.0.0.2' }],
    ['another port', { port: 8002 }],
    ['a new CMS session', { token: 'tok-2' }],
  ])('asks CMS again when the host entry points at %s', async (_name, change) => {
    await service.getPermissions(userId, hostUid);
    findHostInternal.mockResolvedValue({ ...host, ...change });
    await service.getPermissions(userId, hostUid);
    expect(client.postAuthenticated).toHaveBeenCalledTimes(2);
  });

  it('forgetServerOf drops every entry on that server, for any host entry, and keeps other servers', async () => {
    const sameServer = { ...host, uid: 'host-2' };
    const otherServer = { ...host, uid: 'host-3', address: '10.0.0.9' };
    const hosts: Record<string, typeof host> = { [hostUid]: host, 'host-2': sameServer, 'host-3': otherServer };
    findHostInternal.mockImplementation(async (_user: string, uid: string) => hosts[uid]);
    for (const uid of Object.keys(hosts)) await service.getPermissions(userId, uid);
    expect(client.postAuthenticated).toHaveBeenCalledTimes(3);

    await service.forgetServerOf(userId, 'host-2');
    for (const uid of Object.keys(hosts)) await service.getPermissions(userId, uid);

    // host-1 and host-2 read again; host-3 (another server) still cached.
    expect(client.postAuthenticated).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['assertBrokerControl', 'broker', () => service.assertBrokerControl(userId, hostUid)],
    ['assertDatabaseStartStop', 'database', () => service.assertDatabaseStartStop(userId, hostUid, 'otherdb')],
  ])('%s refuses with CMS_PERMISSION_REQUIRED (403)', async (_name, permission, run) => {
    const err = await run().catch((e) => e);
    expect(err).toMatchObject({ code: 'CMS_PERMISSION_REQUIRED', additionalData: expect.objectContaining({ permission, username: 'qatest01' }) });
    expect(err.toProblemDetails()).toMatchObject({ status: 403, type: '/errors/resource/cms_permission_required' });
    expect(err.toProblemDetails().detail).toContain('qatest01');
  });

  it('lets assertHostStats and assertDatabaseStartStop through when allowed', async () => {
    await expect(service.assertHostStats(userId, hostUid)).resolves.toBeUndefined();
    await expect(service.assertDatabaseStartStop(userId, hostUid, 'webdb')).resolves.toBeUndefined();
  });

  describe('assertHaNodeStartStop', () => {
    const haNode = (haDbNames: string[], isHa = true) => jest.fn().mockResolvedValue({ haNode: isHa, haDbNames: new Set(haDbNames) });

    it('refuses an HA node with a database outside the DB authority list, naming it', async () => {
      const err = await service.assertHaNodeStartStop(userId, hostUid, haNode(['demodb', 'otherdb'])).catch((e) => e);
      expect(err).toMatchObject({
        code: 'CMS_PERMISSION_REQUIRED',
        additionalData: expect.objectContaining({ permission: 'database', username: 'qatest01', dbnames: ['otherdb'] }),
      });
      expect(err.toProblemDetails()).toMatchObject({ status: 403 });
      expect(err.toProblemDetails().detail).toContain('all the HA databases of this node (otherdb)');
    });

    it('refuses an HA node whose ha_db_list is unknown without DB creation admin', async () => {
      await expect(service.assertHaNodeStartStop(userId, hostUid, haNode([]))).rejects.toMatchObject({
        additionalData: expect.objectContaining({ permission: 'database', dbnames: [] }),
      });
    });

    it('lets an HA node through when every HA database is in the DB authority list, and a non-HA host', async () => {
      await expect(service.assertHaNodeStartStop(userId, hostUid, haNode(['demodb', 'webdb']))).resolves.toBeUndefined();
      await expect(service.assertHaNodeStartStop(userId, hostUid, haNode(['otherdb'], false))).resolves.toBeUndefined();
    });

    it('does not read the HA state for DB creation admin', async () => {
      client.postAuthenticated.mockResolvedValue(userInfo({ ...row, dbcreate: 'admin' }));
      const read = haNode([]);
      await expect(service.assertHaNodeStartStop(userId, hostUid, read)).resolves.toBeUndefined();
      expect(read).not.toHaveBeenCalled();
    });
  });
});
