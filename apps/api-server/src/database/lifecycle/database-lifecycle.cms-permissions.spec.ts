import { Test, TestingModule } from '@nestjs/testing';
import { CmsAccountPermissionService } from '../../cms-user/cms-account-permission.service';
import { DatabaseLifecycleService } from './database-lifecycle.service';
import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { UserRepositoryService } from '@repository';
import { CmsConfigService } from '@cms-config/cms-config.service';
import { FileService } from '@file/file.service';
import { DatabaseInfoService } from '../info/database-info.service';
import { HaService } from '@ha';
import { DatabaseUserService } from '../user/database-user.service';
import { DatabaseConfigService } from '../config/database-config.service';
import { BrokerService } from '@broker';
import { CmsJobLockService } from '@cms-job/cms-job-lock.service';

/**
 * Database start/stop/restart with the CMS account's permissions, through the
 * real permission check: allowed with DB creation `admin` or the database in
 * the account's DB authority list (CMS's rule for startdb/stopdb). The host
 * is connected as `qatest01` and CMS answers every task with success.
 */
describe('CMS account permissions: database start/stop', () => {
  const userId = 'user-1';
  const hostUid = 'qa-test-host';
  const dbname = 'demodb';
  const host = { uid: hostUid, id: 'qatest01', address: '192.168.7.31', port: 8001, token: 'tok', alias: 'QA-test-host', dbProfiles: {} };
  // A getdbmtuserinfo row as CMS sends it, with `authorizedDbs` in its DB authority list.
  const account = (dbcreate: string, authorizedDbs: string[] = [], casauth = 'monitor') => ({
    '@id': 'qatest01',
    casauth,
    dbcreate,
    statusmonitorauth: 'none',
    dbauth: authorizedDbs.length
      ? [{ auth_info: authorizedDbs.map((name) => ({ dbname: name, '@dbid': 'dba', dbbrokeraddress: '' })) }]
      : null,
  });

  let service: DatabaseLifecycleService;
  const client = { postAuthenticated: jest.fn() };
  const ensureDbLogin = jest.fn();
  const getHaNodeState = jest.fn();
  const brokerService = { stopAllBrokers: jest.fn(), startAllBrokers: jest.fn() };
  const haService = { haStopNode: jest.fn(), haStartNode: jest.fn() };
  const sentTasks = () => client.postAuthenticated.mock.calls.map(([, req]) => req.task);
  const answerAs = (user: ReturnType<typeof account>) =>
    client.postAuthenticated.mockImplementation(async (_url: string, req: { task: string }) =>
      req.task === 'getdbmtuserinfo'
        ? { task: req.task, status: 'success', note: 'none', dblist: [], userlist: [{ user: [user] }] }
        : { task: req.task, status: 'success', note: 'none' }
    );

  beforeEach(async () => {
    client.postAuthenticated.mockReset();
    ensureDbLogin.mockReset().mockResolvedValue(undefined);
    getHaNodeState.mockReset().mockResolvedValue({ haNode: false, haDbNames: new Set(), haConfFailure: null });
    [brokerService.stopAllBrokers, brokerService.startAllBrokers, haService.haStopNode, haService.haStartNode].forEach((fn) =>
      fn.mockReset().mockResolvedValue(undefined)
    );
    const startInfo = { activelist: { active: [] }, dblist: { dbs: [] } };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DatabaseLifecycleService,
        CmsAccountPermissionService,
        { provide: HostService, useValue: { findHostInternal: jest.fn().mockResolvedValue(host) } },
        { provide: CmsHttpsClientService, useValue: client },
        { provide: UserRepositoryService, useValue: {} },
        { provide: CmsConfigService, useValue: {} },
        { provide: FileService, useValue: {} },
        { provide: DatabaseUserService, useValue: { ensureDbLogin } },
        { provide: DatabaseConfigService, useValue: {} },
        {
          provide: DatabaseInfoService,
          useValue: { effectiveHaDbForDbname: jest.fn().mockResolvedValue(false), startInfo: jest.fn().mockResolvedValue(startInfo), getHaNodeState },
        },
        { provide: HaService, useValue: haService },
        { provide: BrokerService, useValue: brokerService },
        {
          provide: CmsJobLockService,
          useValue: { hasActiveJobForHost: jest.fn().mockResolvedValue(null), activeJobDatabasesForHost: jest.fn().mockResolvedValue(new Map()) },
        },
      ],
    }).compile();
    service = module.get(DatabaseLifecycleService);
  });

  const actions: Array<[string, string, () => Promise<unknown>]> = [
    ['start', 'startdb', () => service.startDatabase(userId, hostUid, dbname)],
    ['stop', 'stopdb', () => service.stopDatabase(userId, hostUid, dbname)],
    ['restart', 'stopdb', () => service.restartDatabase(userId, hostUid, dbname)],
  ];

  describe('DB creation none, demodb not in the DB authority list', () => {
    beforeEach(() => answerAs(account('none', ['otherdb'])));

    it.each(actions)('refuses to %s demodb without sending %s', async (_label, task, run) => {
      await expect(run()).rejects.toMatchObject({
        code: 'CMS_PERMISSION_REQUIRED',
        additionalData: expect.objectContaining({ permission: 'database', dbname }),
      });
      expect(sentTasks()).not.toContain(task);
      expect(ensureDbLogin).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['DB creation admin (the RND-2933 account)', account('admin')],
    ['DB creation none, demodb in the DB authority list', account('none', [dbname])],
  ])('%s', (_label, user) => {
    beforeEach(() => answerAs(user));

    it.each(actions)('may %s demodb (%s)', async (_action, task, run) => {
      await expect(run()).resolves.toBeDefined();
      expect(sentTasks()).toContain(task);
    });
  });

  /**
   * Service Start/Stop/Restart on an HA node sends one node-wide ha_start or
   * ha_stop, which acts on every database in ha_db_list: it is checked up
   * front, before any broker is touched.
   */
  describe('whole service on an HA node (ha_db_list: demodb, webdb), broker admin', () => {
    const services: Array<[string, () => Promise<unknown>]> = [
      ['start', () => service.startWholeService(userId, hostUid)],
      ['stop', () => service.stopWholeService(userId, hostUid)],
      ['restart', () => service.restartWholeService(userId, hostUid)],
    ];
    const brokersOrNodeTouched = () =>
      [brokerService.stopAllBrokers, brokerService.startAllBrokers, haService.haStopNode, haService.haStartNode].some(
        (fn) => fn.mock.calls.length > 0
      );

    beforeEach(() => {
      getHaNodeState.mockResolvedValue({ haNode: true, haDbNames: new Set([dbname, 'webdb']), haConfFailure: null });
    });

    describe('webdb not in the DB authority list', () => {
      beforeEach(() => answerAs(account('none', [dbname], 'admin')));

      it.each(services)('refuses to %s the service and touches no broker or HA node', async (_label, run) => {
        await expect(run()).rejects.toMatchObject({
          code: 'CMS_PERMISSION_REQUIRED',
          additionalData: expect.objectContaining({ permission: 'database', dbnames: ['webdb'] }),
        });
        expect(brokersOrNodeTouched()).toBe(false);
      });
    });

    describe('ha_db_list unreadable', () => {
      beforeEach(() => {
        answerAs(account('none', [dbname, 'webdb'], 'admin'));
        getHaNodeState.mockResolvedValue({ haNode: true, haDbNames: new Set(), haConfFailure: { error: 'read failed' } });
      });

      it.each(services)('refuses to %s the service without DB creation admin', async (_label, run) => {
        await expect(run()).rejects.toMatchObject({ code: 'CMS_PERMISSION_REQUIRED' });
        expect(brokersOrNodeTouched()).toBe(false);
      });
    });

    it('stops the service when every HA database is in the DB authority list', async () => {
      answerAs(account('none', [dbname, 'webdb'], 'admin'));
      await expect(service.stopWholeService(userId, hostUid)).resolves.toBeDefined();
      expect(brokerService.stopAllBrokers).toHaveBeenCalled();
      expect(haService.haStopNode).toHaveBeenCalled();
    });
  });
});
