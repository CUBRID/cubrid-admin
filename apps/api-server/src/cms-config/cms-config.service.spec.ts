import { Test, TestingModule } from '@nestjs/testing';
import { CmsConfigService } from './cms-config.service';
import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { DatabaseUserService } from '@database/user/database-user.service';

describe('CmsConfigService — raw conf text parsing whitespace & tab format robustness', () => {
  let service: CmsConfigService;
  let postAuthenticated: jest.Mock;

  const mockUserId = 'user-123';
  const mockHostUid = 'host-uid-1';
  const mockHost = {
    uid: mockHostUid,
    address: 'localhost',
    port: 8001,
    token: 'test-token',
  };
  // A real, current engine version string so every schema entry (no
  // minVersion/maxVersion bound excludes it) resolves — same CUBRIDVER
  // shape confirmed against a live host elsewhere in this codebase.
  const CUBRIDVER = 'CUBRID 11.4.5 (11.4.5.1907-7077e91) (64bit debug build for Linux)';

  const getEnvCmsResponse = {
    status: 'success',
    task: 'getenv',
    __EXEC_TIME: '1 ms',
    note: 'none',
    CUBRIDVER,
  };

  function cmsResponseFor(task: string) {
    if (task === 'getenv') return getEnvCmsResponse;
    return { status: 'success', task, __EXEC_TIME: '1 ms', note: 'none' };
  }

  beforeEach(async () => {
    const mockHostService = { findHostInternal: jest.fn().mockResolvedValue(mockHost) };
    postAuthenticated = jest.fn();
    const mockCmsClient = { postAuthenticated };
    const mockDatabaseUserService = { ensureDbLogin: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CmsConfigService,
        { provide: HostService, useValue: mockHostService },
        { provide: CmsHttpsClientService, useValue: mockCmsClient },
        { provide: DatabaseUserService, useValue: mockDatabaseUserService },
      ],
    }).compile();

    service = module.get<CmsConfigService>(CmsConfigService);
  });

  afterEach(() => jest.clearAllMocks());

  describe('setSystemParamFromRawEdit (cubridconf) — assertValidConfText parses tab/space-formatted raw text correctly', () => {
    it('accepts a valid value even when padded with tabs/spaces around the key and "="', async () => {
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task)));
      const confdata = ['[common]', '  csql_history_num \t = \t 100  '];

      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', confdata, [])
      ).resolves.toEqual({ success: true });
    });

    it('still finds an out-of-range value hidden behind leading tabs and tabs around "=", saves it and warns', async () => {
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task)));
      // csql_history_num's guard is { kind: 'int', min: 1, max: 200 } — 9999 is out of range.
      const confdata = ['[common]', '\tcsql_history_num\t=\t9999'];

      const res = await service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', confdata, []);
      expect(res).toMatchObject({ success: true, warnings: [expect.stringContaining('csql_history_num')] });
      // Not a 'warning' in the rules: the screen says the parameters could not be verified.
      expect(res.warningProblems).toEqual([expect.objectContaining({ key: 'csql_history_num', code: 'MAX' })]);
      expect(res.warningProblems[0].severity).toBeUndefined();
      expect(postAuthenticated).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ task: 'setsysparam' }));
    });

    it('saves a key the catalog does not know, with a warning', async () => {
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task)));
      const confdata = ['[common]', 'no_such_param_for_test=1'];

      const res = await service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', confdata, []);
      expect(res).toMatchObject({ success: true, warnings: [expect.stringContaining('no_such_param_for_test')] });
      expect(postAuthenticated).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ task: 'setsysparam' }));
    });
  });

  describe('setBrokerParamFromRawEdit — assertValidConfText refuses a blank required key and saves a crossField problem with a warning, through formatting noise', () => {
    it('treats a whitespace-only value as blank for a required key (MASTER_SHM_ID): the broker reads it as 0 and fails to load, so it is refused', async () => {
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task)));
      const confdata = ['[broker]', '\tMASTER_SHM_ID\t=\t   ', '[%broker1]', 'BROKER_PORT=30000', 'APPL_SERVER_SHM_ID=30000'];

      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, confdata, [])
      ).rejects.toMatchObject({
        additionalData: { reason: 'INVALID_CONF_TEXT', message: expect.stringContaining('MASTER_SHM_ID') },
      });
      expect(postAuthenticated.mock.calls.some(([, req]) => req.task === 'broker_setparam')).toBe(false);
    });

    it('still enforces MAX_NUM_APPL_SERVER >= MIN_NUM_APPL_SERVER when both sides are tab/space-padded', async () => {
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task)));
      const confdata = [
        '[broker]',
        'MASTER_SHM_ID=1',
        '[%broker1]',
        'BROKER_PORT=30000',
        'APPL_SERVER_SHM_ID=30000',
        '  MIN_NUM_APPL_SERVER = 10',
        'MAX_NUM_APPL_SERVER\t=\t5',
      ];

      const res = await service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, confdata, []);
      expect(res).toMatchObject({ success: true, warnings: expect.arrayContaining([expect.stringContaining('MAX_NUM_APPL_SERVER')]) });
      expect(postAuthenticated).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ task: 'broker_setparam' }));
    });
  });

  describe('what the engine cannot read is refused; everything else is saved with a warning', () => {
    beforeEach(() => postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task))));

    const written = (task) => postAuthenticated.mock.calls.some(([, req]) => req.task === task);

    it('refuses a cubrid.conf line with no "=" (the engine fails to load the whole file)', async () => {
      const error = await service
        .setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients 100'], [])
        .catch((e) => e);
      expect(error.additionalData).toMatchObject({ reason: 'INVALID_CONF_TEXT', message: expect.stringContaining('Line 2') });
      expect(error.additionalData.problems).toEqual([expect.objectContaining({ lineNo: 2, code: 'SYNTAX_NOT_KEY_VALUE' })]);
      expect(error.toProblemDetails().status).toBe(400);
      expect(written('setsysparam')).toBe(false);
    });

    it('refuses a line longer than the engine reads (it fails to load the whole file)', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', `java_class_path=${'x'.repeat(600)}`], [])
      ).rejects.toMatchObject({ additionalData: { reason: 'INVALID_CONF_TEXT', problems: expect.arrayContaining([expect.objectContaining({ code: 'SYNTAX_LINE_TOO_LONG' })]) } });
      expect(written('setsysparam')).toBe(false);
    });

    it('saves a present-but-empty value for a non-string cubrid.conf key, with its warning', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients='], [])
      ).resolves.toMatchObject({ success: true, warningProblems: [expect.objectContaining({ key: 'max_clients', code: 'EMPTY_VALUE' })] });
    });

    it('refuses broker.conf with no [broker] section', async () => {
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[%broker1]', 'BROKER_PORT=30000', 'APPL_SERVER_SHM_ID=30000'], [])
      ).rejects.toMatchObject({ additionalData: { reason: 'INVALID_CONF_TEXT', message: expect.stringContaining('[broker]') } });
      expect(written('broker_setparam')).toBe(false);
    });

    it('refuses a broker without BROKER_PORT, and two brokers on one port', async () => {
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[broker]', 'MASTER_SHM_ID=30001', '[%b1]', 'APPL_SERVER_SHM_ID=30000'], [])
      ).rejects.toMatchObject({ additionalData: { problems: expect.arrayContaining([expect.objectContaining({ key: 'BROKER_PORT', code: 'REQUIRED' })]) } });
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, [
          '[broker]', 'MASTER_SHM_ID=30001',
          '[%b1]', 'BROKER_PORT=30000', 'APPL_SERVER_SHM_ID=30000',
          '[%b2]', 'BROKER_PORT=30000', 'APPL_SERVER_SHM_ID=33000',
        ], [])
      ).rejects.toMatchObject({ additionalData: { problems: expect.arrayContaining([expect.objectContaining({ key: 'BROKER_PORT', code: 'BROKER_PORT_DUPLICATE' })]) } });
      expect(written('broker_setparam')).toBe(false);
    });

    it('refuses a port or shared memory id the broker reads as 0: not a number, or 0', async () => {
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[broker]', 'MASTER_SHM_ID=30001', '[%b1]', 'BROKER_PORT=abc', 'APPL_SERVER_SHM_ID=30000'], [])
      ).rejects.toMatchObject({ additionalData: { reason: 'INVALID_CONF_TEXT', problems: expect.arrayContaining([expect.objectContaining({ key: 'BROKER_PORT', code: 'NOT_INT32' })]) } });
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[broker]', 'MASTER_SHM_ID=0', '[%b1]', 'BROKER_PORT=30000', 'APPL_SERVER_SHM_ID=30000'], [])
      ).rejects.toMatchObject({ additionalData: { reason: 'INVALID_CONF_TEXT', problems: expect.arrayContaining([expect.objectContaining({ key: 'MASTER_SHM_ID', code: 'MIN' })]) } });
      expect(written('broker_setparam')).toBe(false);
    });

    it('saves a key the host\'s engine (11.4.5, catalogued exactly) does not know, with its warning', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_client=100'], [])
      ).resolves.toMatchObject({ success: true, warnings: [expect.stringContaining('max_client')] });
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[broker]', 'MASTER_SHM_ID=30001', '[%b1]', 'BROKER_PORT=30000', 'APPL_SERVER_SHM_ID=30000', 'BROKR_PORT=1'], [])
      ).resolves.toMatchObject({ success: true, warnings: expect.arrayContaining([expect.stringContaining('BROKR_PORT')]) });
    });

    it('accepts the cm.conf template CMS ships (11.4.5 pin), including keys CMS reads in its own space-separated form', async () => {
      const template = [
        '# cm.conf', '[cm]', 'cm_port=8001', 'cm_process_monitor_interval=5', 'allow_user_multi_connection=YES',
        '#execute_diag=ON', 'server_long_query_time=10', 'auto_job_timeout=43200', '#token_active_time=7200',
        'support_mon_statistic=NO', 'max_log_files=10', 'cm_port 8001',
      ];
      const result = await service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', template, []);
      expect(result).toMatchObject({ success: true, warnings: [expect.stringContaining('server_long_query_time')] });
      expect(postAuthenticated.mock.calls.some(([, req]) => req.task === 'setsysparam')).toBe(true);
    });
  });

  describe('getEnv — schemas resolved for the host\'s engine version', () => {
    it('sends database/broker/cm schemas plus the engine key list for 11.4.5', async () => {
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task)));
      const { paramSchemas } = await service.getEnv(mockUserId, mockHostUid);
      expect(paramSchemas.knownKeys).toMatchObject({ strict: true, catalogVersion: '11.4.5' });
      expect(paramSchemas.cm.map((e) => e.key)).toContain('cm_port');
      expect(paramSchemas.cm.map((e) => e.key)).not.toContain('async_job_ttl_sec');
      expect(paramSchemas.broker.map((e) => e.key)).toContain('ACCESS_CONTROL_DEFAULT_POLICY');
      // Default comes from the engine catalog (HB_DEFAULT_HA_PORT_ID).
      expect(paramSchemas.database.find((e) => e.key === 'ha_port_id')).toMatchObject({ default: '59901', scope: 'CLIENT' });
    });
  });

  describe('cm.conf and request shape', () => {
    beforeEach(() => postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task))));
    const writes = () => postAuthenticated.mock.calls.filter(([, req]) => req.task === 'setsysparam');

    it('saves out-of-range / mistyped / unknown cm.conf values and lists each line as a warning', async () => {
      const result = await service
        .setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', ['[cm]', 'cm_port=8001', 'auto_job_timeout=abc', 'cm_prot=8001', 'max_log_files=0'], []);
      expect(result.warningProblems).toEqual([
        { lineNo: 3, key: 'auto_job_timeout', code: 'NOT_INT32', message: expect.stringContaining('32-bit integer') },
        { lineNo: 4, key: 'cm_prot', code: 'CM_UNKNOWN_KEY', severity: 'warning', message: expect.stringContaining('not a cm.conf parameter') },
        expect.objectContaining({ lineNo: 5, key: 'max_log_files', code: 'MIN' }),
      ]);
      expect(result.warnings).toHaveLength(3);
      expect(writes()).toHaveLength(1);
    });

    it.each([['cm_port=abc', 'NOT_INT32'], ['cm_port=70000', 'MAX'], ['cm_port=0', 'MIN']])(
      'refuses %s: CMS would bind no usable port and the host could not be reached to fix it',
      async (line, code) => {
        await expect(
          service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', ['[cm]', line], [])
        ).rejects.toMatchObject({ additionalData: { reason: 'INVALID_CONF_TEXT', problems: [expect.objectContaining({ key: 'cm_port', code })] } });
        expect(writes()).toHaveLength(0);
      }
    );

    it('refuses a max_sessions_per_user CMS 11.5.0 does not start with, and saves it on a CMS that does not read the key', async () => {
      const save = (value: string) => service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', ['[cm]', 'cm_port=8001', `max_sessions_per_user=${value}`], []);
      await expect(save('0')).resolves.toMatchObject({ success: true, warningProblems: [expect.objectContaining({ code: 'CM_NOT_READ_BY_VERSION' })] });
      expect(writes()).toHaveLength(1);

      postAuthenticated.mockClear();
      postAuthenticated.mockImplementation((_url, req) => Promise.resolve(
        req.task === 'getenv' ? { ...getEnvCmsResponse, CUBRIDVER: 'CUBRID 11.5.0 (11.5.0.0384-6ec6ac9) (64bit release build for Linux)' } : cmsResponseFor(req.task)
      ));
      // Another host, so an environment kept for the first one is not used.
      const save115 = (value: string) => service.setSystemParamFromRawEdit(mockUserId, 'host-uid-115', 'cmconf', ['[cm]', 'cm_port=8001', `max_sessions_per_user=${value}`], []);
      for (const [value, code] of [['0', 'MIN'], ['65', 'MAX'], ['8x', 'NOT_INT32']]) {
        await expect(save115(value)).rejects.toMatchObject({
          additionalData: { reason: 'INVALID_CONF_TEXT', problems: [expect.objectContaining({ lineNo: 3, key: 'max_sessions_per_user', code })] },
        });
      }
      expect(writes()).toHaveLength(0);
      await expect(save115('64')).resolves.toEqual({ success: true });
      expect(writes()).toHaveLength(1);
    });

    it('accepts CMS aliases case-insensitively', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', ['MonitorInterval=10', 'HTTPTIMEOUT=60'], [])
      ).resolves.toEqual({ success: true });
    });

    it('saves a file with a key CMS does not know (CMS ignores it), with a warning', async () => {
      const result = await service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', ['cm_port=8001', 'cm_prot=8001'], []);
      expect(result).toMatchObject({ success: true, warnings: [expect.stringContaining('not a cm.conf parameter')] });
      expect(writes()).toHaveLength(1);
    });

    it('only warns for the develop-only async keys (not in any released engine pin)', async () => {
      const result = await service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cmconf', ['async_job_ttl_sec=10'], []);
      expect(result).toMatchObject({ success: true, warnings: [expect.stringContaining('async_job_ttl_sec')] });
    });

    it('refuses any confname other than cubridconf/cmconf (CMS would write it as a raw file name)', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubrid_broker.conf', ['[broker]', 'MASTER_SHM_ID=0'], [])
      ).rejects.toMatchObject({ additionalData: { confname: 'cubrid_broker.conf' } });
      expect(writes()).toHaveLength(0);
    });

    it('returns structured problems for cubrid.conf too, and warnings for deprecated keys', async () => {
      const result = await service
        .setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients=5000'], []);
      expect(result.warningProblems).toEqual([{
        lineNo: 2,
        key: 'max_clients',
        section: 'common',
        code: 'MAX',
        params: { max: 4000 },
        message: expect.stringContaining('≤ 4000'),
      }]);
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'data_buffer_pages=32768'], [])
      ).resolves.toMatchObject({
        warnings: [expect.stringContaining('use data_buffer_size')],
        warningProblems: [expect.objectContaining({
          code: 'DEPRECATED_KEY',
          key: 'data_buffer_pages',
          section: 'common',
          params: { replacedBy: 'data_buffer_size' },
        })],
      });
    });
  });
  describe('getParamDump — client parameters', () => {
    beforeEach(() => postAuthenticated.mockImplementation((_url, req) => Promise.resolve(cmsResponseFor(req.task))));
    const paramdumpRequest = () => postAuthenticated.mock.calls.find(([, req]) => req.task === 'paramdump')?.[1];

    it('asks CMS for client parameters too when both is set', async () => {
      await service.getParamDump(mockUserId, mockHostUid, 'demodb', true);
      expect(paramdumpRequest()).toMatchObject({ task: 'paramdump', dbname: 'demodb', both: 'y' });
    });

    it('asks for server parameters only by default', async () => {
      await service.getParamDump(mockUserId, mockHostUid, 'demodb');
      expect(paramdumpRequest()).toMatchObject({ both: 'n' });
    });
  });

  describe('raw save when the file changed since the editor loaded it', () => {
    let onHost: string[];
    beforeEach(() => {
      onHost = ['[common]', 'max_clients=100'];
      postAuthenticated.mockImplementation((_url, req) => {
        if (req.task === 'getallsysparam' || req.task === 'getaddbrokerinfo') {
          return Promise.resolve({ ...cmsResponseFor(req.task), conflist: [{ confdata: onHost }] });
        }
        return Promise.resolve(cmsResponseFor(req.task));
      });
    });
    const writes = (task: string) => postAuthenticated.mock.calls.filter(([, req]) => req.task === task);

    it('writes when the file on the host is still what the editor loaded', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients=200'], ['[common]', 'max_clients=100'])
      ).resolves.toEqual({ success: true });
      expect(writes('setsysparam')).toHaveLength(1);
    });

    it('refuses with 409 and writes nothing when the file changed on the host', async () => {
      const error = await service
        .setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients=200'], ['[common]', 'max_clients=50'])
        .catch((e) => e);
      expect(error.code).toBe('CHANGED_SINCE_LOADED');
      expect(error.toProblemDetails().status).toBe(409);
      expect(writes('setsysparam')).toHaveLength(0);
    });

    it('compares lines as CMS reads them back (no trailing CR), and an empty file as [\'\']', async () => {
      await expect(
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]'], ['[common]\r', 'max_clients=100\r'])
      ).resolves.toEqual({ success: true });
      onHost = [];
      await expect(
        service.setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[broker]', 'MASTER_SHM_ID=30001'], [''])
      ).resolves.toEqual({ success: true });
    });

    it('checks broker.conf the same way', async () => {
      onHost = ['[broker]', 'MASTER_SHM_ID=30001'];
      const error = await service
        .setBrokerParamFromRawEdit(mockUserId, mockHostUid, ['[broker]', 'MASTER_SHM_ID=30002'], ['[broker]', 'MASTER_SHM_ID=30009'])
        .catch((e) => e);
      expect(error.code).toBe('CHANGED_SINCE_LOADED');
      expect(writes('broker_setparam')).toHaveLength(0);
    });

    it('lets a second save of the same tab through only after the first one wrote (one host queue)', async () => {
      postAuthenticated.mockImplementation((_url, req) => {
        if (req.task === 'getallsysparam') return Promise.resolve({ ...cmsResponseFor(req.task), conflist: [{ confdata: onHost }] });
        if (req.task === 'setsysparam') onHost = req.confdata;
        return Promise.resolve(cmsResponseFor(req.task));
      });
      const loaded = ['[common]', 'max_clients=100'];
      const results = await Promise.allSettled([
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients=200'], loaded),
        service.setSystemParamFromRawEdit(mockUserId, mockHostUid, 'cubridconf', ['[common]', 'max_clients=300'], loaded),
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(onHost).toEqual(['[common]', 'max_clients=200']);
    });
  });
});
