import { Test, TestingModule } from '@nestjs/testing';
import { CmsAccountPermissionService } from '../cms-user/cms-account-permission.service';
import { BrokerService } from './broker.service';
import { ResourceMonitoringService } from '../monitoring/resource-monitoring/resource-monitoring.service';
import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { CmsJobLockService } from '@cms-job/cms-job-lock.service';

/**
 * Broker control and host status with the CMS account's permissions, through
 * the real permission check. The host is connected as `qatest01` (the
 * account of RND-2933: DB creation admin) and CMS answers every task with
 * success, as the real CMS does for these tasks, so only Admin can refuse.
 */
describe('CMS account permissions: brokers and host status', () => {
  const userId = 'user-1';
  const hostUid = 'qa-test-host';
  const qaHost = { uid: hostUid, id: 'qatest01', address: '192.168.7.31', port: 8001, token: 'tok', alias: 'QA-test-host', dbProfiles: {} };
  // A getdbmtuserinfo row as CMS sends it.
  const account = (casauth: string, statusmonitorauth: string) => ({
    '@id': 'qatest01',
    casauth,
    dbcreate: 'admin',
    statusmonitorauth,
    dbauth: null,
  });
  const refused = (permission: string) => ({
    code: 'CMS_PERMISSION_REQUIRED',
    additionalData: expect.objectContaining({ username: 'qatest01', permission }),
  });

  let broker: BrokerService;
  let monitoring: ResourceMonitoringService;
  const findHostInternal = jest.fn();
  const client = { postAuthenticated: jest.fn() };
  const sentTasks = () => client.postAuthenticated.mock.calls.map(([, req]) => req.task);
  const answerAs = (user: ReturnType<typeof account>) =>
    client.postAuthenticated.mockImplementation(async (_url: string, req: { task: string }) =>
      req.task === 'getdbmtuserinfo'
        ? { task: req.task, status: 'success', note: 'none', dblist: [], userlist: [{ user: [{ '@id': 'admin' }, user] }] }
        : { task: req.task, status: 'success', note: 'none' }
    );

  beforeEach(async () => {
    client.postAuthenticated.mockReset();
    findHostInternal.mockReset().mockResolvedValue(qaHost);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BrokerService,
        CmsAccountPermissionService,
        ResourceMonitoringService,
        { provide: HostService, useValue: { findHostInternal } },
        { provide: CmsHttpsClientService, useValue: client },
        { provide: CmsJobLockService, useValue: { hasActiveJobForHost: jest.fn().mockResolvedValue(null) } },
      ],
    }).compile();
    broker = module.get(BrokerService);
    monitoring = module.get(ResourceMonitoringService);
  });

  const brokerActions: Array<[string, string, () => Promise<unknown>]> = [
    ['stop query_editor', 'broker_stop', () => broker.stopBroker(userId, hostUid, 'query_editor')],
    ['start query_editor', 'broker_start', () => broker.startBroker(userId, hostUid, 'query_editor')],
    ['restart query_editor', 'broker_stop', () => broker.restartBroker(userId, hostUid, 'query_editor')],
    ['stop all brokers', 'stopbroker', () => broker.stopAllBrokers(userId, hostUid)],
    ['start all brokers', 'startbroker', () => broker.startAllBrokers(userId, hostUid)],
  ];

  describe.each(['monitor', 'none'])('broker permission %s', (casauth) => {
    beforeEach(() => answerAs(account(casauth, 'monitor')));

    it.each(brokerActions)('refuses to %s without sending %s', async (_label, task, run) => {
      await expect(run()).rejects.toMatchObject(refused('broker'));
      expect(sentTasks()).not.toContain(task);
    });
  });

  describe('broker permission admin', () => {
    beforeEach(() => answerAs(account('admin', 'none')));

    it.each(brokerActions)('may %s (%s)', async (_label, task, run) => {
      await expect(run()).resolves.toBeTruthy();
      expect(sentTasks()).toContain(task);
    });
  });

  it('refuses host status to status-monitor permission none without sending gethoststat', async () => {
    answerAs(account('admin', 'none'));
    await expect(monitoring.getHostStat(userId, hostUid)).rejects.toMatchObject(refused('statusMonitor'));
    expect(sentTasks()).not.toContain('gethoststat');
  });

  it.each(['monitor', 'admin'])('lets status-monitor permission %s read host status', async (statusmonitorauth) => {
    answerAs(account('none', statusmonitorauth));
    await expect(monitoring.getHostStat(userId, hostUid)).resolves.toBeDefined();
    expect(sentTasks()).toContain('gethoststat');
  });

  it('lets the CMS admin account do everything without reading its permissions', async () => {
    findHostInternal.mockResolvedValue({ ...qaHost, id: 'admin' });
    answerAs(account('none', 'none'));
    await broker.stopBroker(userId, hostUid, 'query_editor');
    await monitoring.getHostStat(userId, hostUid);
    expect(sentTasks()).toEqual(['broker_stop', 'gethoststat']);
  });
});
