import { Test, TestingModule } from '@nestjs/testing';
import { LogService } from './log.service';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { HostService } from '@host';
import { DatabaseUserService } from '@database/user/database-user.service';
import { UserRepositoryService } from '@repository';
import { ValidationError } from '@error/validation/validation-error';
import { engineLogDbOf } from '@api-interfaces';
import { clearAllHostConfCache, clearHostConfCache } from '@util';

describe('LogService', () => {
  let service: LogService;
  const postAuthenticated = jest.fn();
  const findHostInternal = jest.fn();
  const ensureDbLogin = jest.fn();
  const isDbLoginActive = jest.fn();
  const isDbLoginRestoring = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    clearAllHostConfCache();
    findHostInternal.mockResolvedValue({ address: 'localhost', port: 8001, token: 'cms-token' });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LogService,
        { provide: CmsHttpsClientService, useValue: { postAuthenticated } },
        { provide: HostService, useValue: { findHostInternal } },
        { provide: DatabaseUserService, useValue: { ensureDbLogin, isDbLoginActive, isDbLoginRestoring } },
      ],
    }).compile();

    service = module.get<LogService>(LogService);
  });

  it('preserves access-log metadata from CMS', async () => {
    const logfileinfo = [{ logfile: [{ type: 'access', path: '/cubrid/log/broker/query_editor.access' }] }];
    postAuthenticated.mockResolvedValue({ status: 'success', broker: 'query_editor', logfileinfo });
    await expect(service.getBrokerLogList('user', 'host', 'query_editor'))
      .resolves.toEqual({ broker: 'query_editor', logfileinfo });
  });

  it.each([[['client connected']], [[]]])('returns access-log lines without the CMS envelope: %j', async (line) => {
    const path = '/cubrid/log/broker/query_editor.access';
    const data = { path, log: [{ line }], start: '1', end: String(line.length), total: String(line.length) };
    postAuthenticated.mockResolvedValue({ ...data, status: 'success', note: 'none', task: 'viewlog', __EXEC_TIME: '0 ms' });
    await expect(service.viewLog('user', 'host', path, '1', '100')).resolves.toEqual(data);
    expect(postAuthenticated).toHaveBeenCalledWith('https://localhost:8001/cm_api', {
      task: 'viewlog', path, start: '1', end: '100', token: 'cms-token',
    });
  });

  it('rejects a CMS file-open failure rather than treating it as log content', async () => {
    postAuthenticated.mockResolvedValue({ status: 'failure', note: 'Cannot open file', err: 'not log content' });
    await expect(service.viewLog('user', 'host', '/missing.access', '1', '100')).rejects.toBeDefined();
  });
  it('captures all lines with exactly one bounded CMS request', async () => {
    const lines = Array(1003).fill('log line');
    postAuthenticated.mockResolvedValue({ status: 'success', note: 'none', task: 'viewlog', total: '1003', log: [{ line: lines }] });
    await expect(service.captureLogSnapshot('user', 'host', '/broker.sql.log')).resolves.toEqual({
      path: '/broker.sql.log', start: '1', end: '1003', total: '1003', log: [{ line: lines }],
    });
    expect(postAuthenticated).toHaveBeenCalledTimes(1);
    expect(postAuthenticated).toHaveBeenCalledWith('https://localhost:8001/cm_api', {
      task: 'viewlog', path: '/broker.sql.log', start: '1', end: '200000', token: 'cms-token',
    }, { timeoutMs: 30_000, maxResponseBytes: 16 * 1024 * 1024 });
  });

  it.each([200001, 700001])('rejects logs with %i lines without reading another range, saying the limits', async total => {
    postAuthenticated.mockResolvedValue({ status: 'success', total: String(total), log: [] });
    const refused = service.captureLogSnapshot('user', 'host', '/broker.sql.log');
    await expect(refused).rejects.toMatchObject({ status: 413 });
    await expect(refused).rejects.toMatchObject({ response: expect.objectContaining({
      code: 'LOG_TOO_LARGE', maxLines: 200_000, maxBytes: 16 * 1024 * 1024,
      message: 'Log exceeds the analysis limit (200,000 lines or 16 MiB). Select a smaller archived log.',
    }) });
    expect(postAuthenticated).toHaveBeenCalledTimes(1);
  });

  it('rejects an oversized byte payload', async () => {
    postAuthenticated.mockResolvedValue({ status: 'success', total: '1', log: [{ line: ['x'.repeat(16 * 1024 * 1024)] }] });
    await expect(service.captureLogSnapshot('user', 'host', '/broker.sql.log')).rejects.toMatchObject({ status: 413 });
  });

  describe('cwm.conf TOPSQL_MAX_LOG_LINES / TOPSQL_MAX_LOG_MB', () => {
    afterEach(() => {
      delete process.env.TOPSQL_MAX_LOG_LINES;
      delete process.env.TOPSQL_MAX_LOG_MB;
    });

    it('reads up to the set limits, with a time limit that grows with the size', async () => {
      process.env.TOPSQL_MAX_LOG_LINES = '700000';
      process.env.TOPSQL_MAX_LOG_MB = '64';
      postAuthenticated.mockResolvedValue({ status: 'success', total: '0', log: [] });
      await service.captureLogSnapshot('user', 'host', '/broker.sql.log');
      expect(postAuthenticated).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ end: '700000' }),
        { timeoutMs: 120_000, maxResponseBytes: 64 * 1024 * 1024 });
    });

    it('says the set limits when refusing', async () => {
      process.env.TOPSQL_MAX_LOG_LINES = '100000';
      process.env.TOPSQL_MAX_LOG_MB = '16';
      postAuthenticated.mockResolvedValue({ status: 'success', total: '100001', log: [] });
      await expect(service.captureLogSnapshot('user', 'host', '/broker.sql.log')).rejects.toMatchObject({
        response: expect.objectContaining({ maxLines: 100_000, maxBytes: 16 * 1024 * 1024,
          message: 'Log exceeds the analysis limit (100,000 lines or 16 MiB). Select a smaller archived log.' }),
      });
    });

    it.each([['0', '0'], ['700001', '65'], ['many', '-1']])('uses the defaults for %p lines / %p MiB', async (lines, mb) => {
      process.env.TOPSQL_MAX_LOG_LINES = lines;
      process.env.TOPSQL_MAX_LOG_MB = mb;
      postAuthenticated.mockResolvedValue({ status: 'success', total: '0', log: [] });
      await service.captureLogSnapshot('user', 'host', '/broker.sql.log');
      expect(postAuthenticated).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ end: '200000' }),
        { timeoutMs: 30_000, maxResponseBytes: 16 * 1024 * 1024 });
    });
  });

  it('rejects an incomplete capture', async () => {
    postAuthenticated.mockResolvedValue({ status: 'success', total: '1003', log: [{ line: ['one line'] }] });
    await expect(service.captureLogSnapshot('user', 'host', '/broker.sql.log')).rejects.toMatchObject({ status: 409 });
  });

  it('accepts an empty capture', async () => {
    postAuthenticated.mockResolvedValue({ status: 'success', total: '0', log: [] });
    expect((await service.captureLogSnapshot('user', 'host', '/broker.sql.log')).total).toBe('0');
  });

  it('reads no database log list for a database the user is not logged in to', async () => {
    ensureDbLogin.mockRejectedValue(new Error('MISSING_DB_CREDENTIALS'));

    await expect(service.getDatabaseLogList('u1', 'h1', 'demodb')).rejects.toThrow('MISSING_DB_CREDENTIALS');
    expect(postAuthenticated).not.toHaveBeenCalled();
  });

  it('reads the database log list once the user is logged in', async () => {
    ensureDbLogin.mockResolvedValue(undefined);
    postAuthenticated.mockResolvedValue({ task: 'getloginfo', status: 'success', note: 'none', dbname: 'demodb', loginfo: [] });

    await expect(service.getDatabaseLogList('u1', 'h1', 'demodb')).resolves.toEqual({ dbname: 'demodb', loginfo: [] });
    expect(ensureDbLogin).toHaveBeenCalledWith('u1', 'h1', 'demodb');
  });

  describe('engine logs (copylogdb, applylogdb, cub_master, DDL audit, utilities)', () => {
    const LOG_FILES = [
      'hadb@hanew_copylogdb.err', 'hadb@localhost_applylogdb_hadb_haslave.err', 'hamaster_master.err', 'hamaster_master.err.bak',
      'cub_client.err', 'cub_server.access', 'hadb@localhost_backupdb.err', 'cubrid_utility.log', 'hadb_createdb.access',
    ];
    const answer = (ddlAudit: string[] | null) => (_url: string, req: { task: string; path?: string }) => {
      if (req.task === 'getenv') return Promise.resolve({ status: 'success', note: 'none', task: 'getenv', CUBRID: '/home/cubrid/CUBRID/' });
      if (req.task === 'list_dir' && req.path === 'log') return Promise.resolve({ status: 'success', note: 'none', task: 'list_dir', path: 'log/', dir: [{ group: ['server'] }], file: [{ group: LOG_FILES }] });
      if (req.task === 'list_dir' && req.path === 'log/ddl_audit') {
        return Promise.resolve(ddlAudit
          ? { status: 'success', note: 'none', task: 'list_dir', path: 'log/ddl_audit/', file: [{ group: ddlAudit }] }
          : { status: 'failure', note: 'open directory log/ddl_audit/ failed!', task: 'list_dir' });
      }
      return Promise.reject(new Error(`unexpected ${req.task}`));
    };
    const names = (files: { name: string }[]) => files.map((f) => f.name);
    const viewlogs = () => postAuthenticated.mock.calls.filter(([, req]) => req.task === 'viewlog');
    // CMS answering getenv with `cubridDir` as $CUBRID, and viewlog with `viewlog` (none: not expected).
    const withCubrid = (cubridDir: string, viewlog?: unknown) => postAuthenticated.mockImplementation((_url: string, req: { task: string }) => {
      if (req.task === 'getenv') return Promise.resolve({ status: 'success', note: 'none', task: 'getenv', CUBRID: cubridDir });
      if (req.task === 'viewlog' && viewlog !== undefined) return Promise.resolve(viewlog);
      return Promise.reject(new Error(`unexpected ${req.task}`));
    });

    it('groups the files of $CUBRID/log by the names the engine gives them, with full paths', async () => {
      postAuthenticated.mockImplementation(answer(null));
      isDbLoginActive.mockReturnValue(true);
      const list = await service.getEngineLogList('user', 'host');
      expect(names(list.copylogdb)).toEqual(['hadb@hanew_copylogdb.err']);
      expect(names(list.applylogdb)).toEqual(['hadb@localhost_applylogdb_hadb_haslave.err']);
      expect(names(list.master)).toEqual(['hamaster_master.err', 'hamaster_master.err.bak']);
      expect(names(list.client)).toEqual(['cub_client.err', 'cubrid_utility.log', 'hadb@localhost_backupdb.err']);
      // No DDL audit folder (ddl_audit_log never on): an empty group, not a failure.
      expect(list.ddlAudit).toEqual([]);
      expect(list.master[0].path).toBe('/home/cubrid/CUBRID/log/hamaster_master.err');
    });

    it('lists $CUBRID/log/ddl_audit when it exists', async () => {
      postAuthenticated.mockImplementation(answer(['csql_hadb_ddl.log', 'ha_broker_1_ddl.log']));
      isDbLoginActive.mockReturnValue(true);
      const list = await service.getEngineLogList('user', 'host');
      expect(list.ddlAudit).toEqual([
        { name: 'csql_hadb_ddl.log', path: '/home/cubrid/CUBRID/log/ddl_audit/csql_hadb_ddl.log', db: 'hadb' },
        { name: 'ha_broker_1_ddl.log', path: '/home/cubrid/CUBRID/log/ddl_audit/ha_broker_1_ddl.log' },
      ]);
    });

    it('reads an engine log only in pages: a whole-file or too long range is refused before viewlog is asked', async () => {
      const path = '/home/cubrid/CUBRID/log/hamaster_master.err';
      withCubrid('/home/cubrid/CUBRID/');
      // viewlog answers with the whole file when start or end is missing, so both are required here.
      for (const [start, end] of [['1', '1001'], ['-1', '-1'], ['10', '5'], ['abc', '100'], [undefined, '100'], ['1', undefined], ['', '']]) {
        await expect(service.viewLog('user', 'host', path, start as string, end as string)).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE', maxLines: 1000 } });
      }
      await expect(service.viewLog('user', 'host', '/home/cubrid/CUBRID/log/ddl_audit/csql_hadb_ddl.log', '1', '5000')).rejects.toBeDefined();
      expect(viewlogs()).toEqual([]);
      withCubrid('/home/cubrid/CUBRID/', { status: 'success', note: 'none', task: 'viewlog', path, log: [{ line: ['x'] }], start: '901', end: '1000', total: '1000' });
      await expect(service.viewLog('user', 'host', path, '901', '1000')).resolves.toMatchObject({ total: '1000' });
      // Other logs keep their whole-file view.
      withCubrid('/home/cubrid/CUBRID/', { status: 'success', note: 'none', task: 'viewlog', log: [{ line: [] }], total: '0' });
      await expect(service.viewLog('user', 'host', '/home/cubrid/CUBRID/log/server/hadb_20261207.err', '1', '500000')).resolves.toBeDefined();
    });

    it('lists a database\'s own logs only while the user is logged in to it; host-wide files always', async () => {
      postAuthenticated.mockImplementation(answer(['csql_hadb_ddl.log', 'loaddb_demodb_ddl.log', 'broker1_1_ddl.log']));
      isDbLoginActive.mockImplementation((_u, _h, db, token) => db === 'demodb' && token === 'cms-token');
      const list = await service.getEngineLogList('user', 'host');
      expect(names(list.copylogdb)).toEqual([]);
      expect(names(list.applylogdb)).toEqual([]);
      expect(names(list.master)).toEqual(['hamaster_master.err', 'hamaster_master.err.bak']);
      expect(names(list.client)).toEqual(['cub_client.err', 'cubrid_utility.log']);
      expect(list.ddlAudit).toEqual([
        { name: 'broker1_1_ddl.log', path: '/home/cubrid/CUBRID/log/ddl_audit/broker1_1_ddl.log' },
        { name: 'loaddb_demodb_ddl.log', path: '/home/cubrid/CUBRID/log/ddl_audit/loaddb_demodb_ddl.log', db: 'demodb' },
      ]);
      expect(isDbLoginActive.mock.calls.map(([, , db]) => db).sort()).toEqual(['demodb', 'hadb']);
      expect(ensureDbLogin).not.toHaveBeenCalled();
    });

    it('waits for a database login being restored after a host login, as every other database read does', async () => {
      postAuthenticated.mockImplementation(answer(['csql_hadb_ddl.log', 'loaddb_demodb_ddl.log']));
      isDbLoginRestoring.mockImplementation((_u, _h, db) => db === 'hadb');
      expect(names((await service.getEngineLogList('user', 'host')).ddlAudit)).toEqual(['csql_hadb_ddl.log']);
      // The restore failed: not logged in.
      ensureDbLogin.mockRejectedValue(new Error('not logged in to hadb'));
      expect(names((await service.getEngineLogList('user', 'host')).ddlAudit)).toEqual([]);
      expect(ensureDbLogin.mock.calls.map(([, , db]) => db)).toEqual(['hadb', 'hadb']);
    });

    it('reads the user\'s hosts no more often for many databases\' logs than for one', async () => {
      // The real login check, over the mocked host read it goes through.
      const module = await Test.createTestingModule({
        providers: [
          LogService,
          DatabaseUserService,
          { provide: CmsHttpsClientService, useValue: { postAuthenticated } },
          { provide: HostService, useValue: { findHostInternal } },
          { provide: UserRepositoryService, useValue: {} },
        ],
      }).compile();
      jest.spyOn(module.get(DatabaseUserService), 'isDbLoginActive').mockImplementation((_u, _h, db, token) => db === 'db1' && token === 'cms-token');
      const hostReads = async (dbs: string[]) => {
        clearAllHostConfCache();
        findHostInternal.mockClear();
        postAuthenticated.mockImplementation((_url: string, req: { task: string; path?: string }) => {
          if (req.task === 'getenv') return Promise.resolve({ status: 'success', note: 'none', task: 'getenv', CUBRID: '/home/cubrid/CUBRID' });
          return Promise.resolve({ status: 'success', note: 'none', task: 'list_dir', file: req.path === 'log' ? [{ group: dbs.map((db) => `${db}_backupdb.err`) }] : [] });
        });
        expect(names((await module.get(LogService).getEngineLogList('user', 'host')).client)).toEqual(['db1_backupdb.err']);
        return findHostInternal.mock.calls.length;
      };
      expect(await hostReads(['db1', 'db2', 'db3', 'db4', 'db5', 'db6'])).toBe(await hostReads(['db1']));
    });

    it('fails the list when the DDL audit folder cannot be read for another reason than not being there', async () => {
      postAuthenticated.mockImplementation((url: string, req: { task: string; path?: string }) => (req.task === 'list_dir' && req.path === 'log/ddl_audit'
        ? Promise.resolve({ status: 'failure', note: 'path is not authorized: log/ddl_audit', task: 'list_dir' })
        : answer(null)(url, req)));
      await expect(service.getEngineLogList('user', 'host')).rejects.toBeDefined();
    });

    it('sends only plain digits within an int (CMS reads them with atoi), and reads a database\'s log only while logged in to it', async () => {
      const path = '/home/cubrid/CUBRID/log/hamaster_master.err';
      withCubrid('/home/cubrid/CUBRID');
      for (const [start, end] of [['1', '4294967295'], ['4294967295', '4294967296'], ['+1', '100'], ['1e2', '150'], [' 1', '100'], ['1.0', '100']]) {
        await expect(service.viewLog('user', 'host', path, start, end)).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE' } });
      }
      ensureDbLogin.mockRejectedValue(ValidationError.MissingDBCredentials('hadb', ['id', 'password'], { reason: 'notLoggedIn', message: 'Not logged in to database hadb.' }));
      for (const dbPath of ['/home/cubrid/CUBRID/log/hadb@localhost_backupdb.err', '/home/cubrid/CUBRID/log/ddl_audit/csql_hadb_ddl.log', '/home/cubrid/CUBRID/log/hadb@haslave_copylogdb.err']) {
        await expect(service.viewLog('user', 'host', dbPath, '1', '100')).rejects.toMatchObject({ additionalData: { reason: 'notLoggedIn' } });
      }
      expect(ensureDbLogin.mock.calls.map(([, , db]) => db)).toEqual(['hadb', 'hadb', 'hadb']);
      expect(viewlogs()).toEqual([]);
      // A host-wide file needs no database login.
      withCubrid('/home/cubrid/CUBRID', { status: 'success', note: 'none', task: 'viewlog', log: [{ line: [] }], total: '0' });
      await expect(service.viewLog('user', 'host', path, '2147483547', '2147483647')).resolves.toBeDefined();
    });

    it('sees through repeated separators, "." and "..", and refuses a whole capture of an engine log', async () => {
      withCubrid('/home/cubrid/CUBRID');
      for (const path of ['/home/cubrid/CUBRID/log//./hamaster_master.err', '/home/cubrid/CUBRID/log/server/../hamaster_master.err', '/home/cubrid//CUBRID/./log/cub_client.err']) {
        await expect(service.viewLog('user', 'host', path, '1', '5000')).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE' } });
      }
      await expect(service.captureLogSnapshot('user', 'host', '/home/cubrid/CUBRID/log/cubrid_utility.log')).rejects.toMatchObject({ additionalData: { reason: 'ENGINE_LOG_PAGES_ONLY' } });
      expect(viewlogs()).toEqual([]);
    });

    it('sees a Windows path as the file system does: "\\" for "/", any case', async () => {
      withCubrid('C:\\CUBRID');
      for (const path of ['C:\\CUBRID\\LOG\\cub_client.err', 'c:\\cubrid\\log\\ddl_audit\\broker1_1_ddl.log']) {
        await expect(service.viewLog('user', 'host', path, '1', '5000')).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE' } });
      }
      expect(viewlogs()).toEqual([]);
    });

    it('takes a file in another "log" folder (a broker\'s ERROR_LOG_DIR moved there) as the broker log it is', async () => {
      withCubrid('/home/cubrid/CUBRID', { status: 'success', note: 'none', task: 'viewlog', log: [{ line: [] }], start: '1', end: '0', total: '0' });
      await expect(service.viewLog('user', 'host', '/data/cubrid/log/query_editor_1.err', '1', '500000')).resolves.toBeDefined();
      await expect(service.captureLogSnapshot('user', 'host', '/data/cubrid/log/query_editor_1.sql.log')).resolves.toBeDefined();
      expect(ensureDbLogin).not.toHaveBeenCalled();
      expect(viewlogs()).toHaveLength(2);
      // $CUBRID is asked once for the host, and not at all for a path in no "log" folder.
      await service.viewLog('user', 'host', '/home/cubrid/CUBRID/log/broker/sql_log/query_editor_1_1.sql.log', '1', '500000');
      expect(postAuthenticated.mock.calls.filter(([, req]) => req.task === 'getenv')).toHaveLength(1);
    });

    it('asks $CUBRID again once the host\'s kept reads are dropped (a new CMS login, a deleted host), so another server\'s engine logs keep their limits', async () => {
      const whole = { status: 'success', note: 'none', task: 'viewlog', log: [{ line: [] }], start: '1', end: '0', total: '0' };
      withCubrid('/home/cubrid/CUBRID', whole);
      await expect(service.viewLog('user', 'host', '/data/cubrid/log/query_editor_1.err', '1', '500000')).resolves.toBeDefined();
      // The host now is a server whose $CUBRID is /data/cubrid.
      clearHostConfCache('host');
      withCubrid('/data/cubrid', whole);
      ensureDbLogin.mockRejectedValue(ValidationError.MissingDBCredentials('hadb', ['id', 'password'], { reason: 'notLoggedIn', message: 'Not logged in to database hadb.' }));
      await expect(service.viewLog('user', 'host', '/data/cubrid/log/cub_client.err', '1', '500000')).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE' } });
      await expect(service.viewLog('user', 'host', '/data/cubrid/log/ddl_audit/csql_hadb_ddl.log', '1', '100')).rejects.toMatchObject({ additionalData: { reason: 'notLoggedIn' } });
      expect(viewlogs()).toHaveLength(1);
    });

    it('keeps the engine log limits when getenv answers without $CUBRID, and does not ask it again for the next page', async () => {
      postAuthenticated.mockImplementation((_url: string, req: { task: string }) => (req.task === 'getenv'
        ? Promise.resolve({ status: 'success', note: 'none', task: 'getenv' })
        : Promise.reject(new Error(`unexpected ${req.task}`))));
      for (const end of ['5000', '6000']) {
        await expect(service.viewLog('user', 'host', '/data/cubrid/log/query_editor_1.err', '1', end)).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE' } });
      }
      expect(postAuthenticated.mock.calls.filter(([, req]) => req.task === 'getenv')).toHaveLength(1);
    });

    it('keeps the engine log limits on a file in a "log" folder when $CUBRID cannot be read', async () => {
      postAuthenticated.mockRejectedValue(new Error('CMS is not reachable'));
      await expect(service.viewLog('user', 'host', '/data/cubrid/log/query_editor_1.err', '1', '5000')).rejects.toMatchObject({ additionalData: { reason: 'LOG_RANGE_TOO_LARGE' } });
      expect(viewlogs()).toEqual([]);
    });

    it('takes the database from a file name as the engine writes it, also for commands with a "_"', () => {
      expect([
        'hadb_createdb.err', 'e2e_main_createdb.err', 'hadb@localhost_backupdb.err', 'hadb@127.0.0.1_changemode.err',
        'hadb_gen_tz.err', 'e2e_main_emergency_patchlog.err', 'e2e_main_emergency_patchlog.err.bak',
        'hadb@haslave_copylogdb.err', 'e2e_main@localhost_applylogdb_e2e_main_haslave.err',
        'cub_client.err', 'cubrid_utility.log', 'hamaster_master.err', 'noseparator.err',
      ].map((name) => engineLogDbOf(name))).toEqual([
        'hadb', 'e2e_main', 'hadb', 'hadb', 'hadb', 'e2e_main', 'e2e_main', 'hadb', 'e2e_main', null, null, null, null,
      ]);
      expect(['csql_e2e_main_ddl.log', 'loaddb_hadb_ddl.log', 'broker1_1_ddl.log'].map((name) => engineLogDbOf(name, true)))
        .toEqual(['e2e_main', 'hadb', null]);
    });

    it('takes gen_tz.err (gen_tz run without a database) as a host-wide file, listed and read without a database login', async () => {
      expect(['gen_tz.err', 'gen_tz.err.bak', 'GEN_TZ.ERR', 'gen_gen_tz.err'].map((name) => engineLogDbOf(name))).toEqual([null, null, null, 'gen']);
      ensureDbLogin.mockRejectedValue(new Error('not logged in'));
      postAuthenticated.mockImplementation((_url: string, req: { task: string; path?: string }) => {
        if (req.task === 'getenv') return Promise.resolve({ status: 'success', note: 'none', task: 'getenv', CUBRID: '/home/cubrid/CUBRID' });
        if (req.task === 'list_dir' && req.path === 'log') return Promise.resolve({ status: 'success', note: 'none', task: 'list_dir', file: [{ group: ['gen_tz.err', 'hadb_gen_tz.err'] }] });
        if (req.task === 'list_dir') return Promise.resolve({ status: 'success', note: 'none', task: 'list_dir', file: [] });
        return Promise.resolve({ status: 'success', note: 'none', task: 'viewlog', log: [{ line: [] }], total: '0' });
      });
      expect((await service.getEngineLogList('user', 'host')).client).toEqual([{ name: 'gen_tz.err', path: '/home/cubrid/CUBRID/log/gen_tz.err' }]);
      await expect(service.viewLog('user', 'host', '/home/cubrid/CUBRID/log/gen_tz.err', '1', '100')).resolves.toBeDefined();
      expect(isDbLoginActive.mock.calls.map(([, , db]) => db)).toEqual(['hadb']);
      expect(ensureDbLogin).not.toHaveBeenCalled();
    });

    it('takes the database from a name in any case, as a Windows file system opens it, and keeps the case of the database', () => {
      expect([
        'hadb_createdb.ERR', 'hadb_createdb.Err.BAK', 'hadb@localhost_BACKUPDB.err', 'hadb_GEN_TZ.ERR', 'hadb_Emergency_Patchlog.err',
        'hadb@haslave_COPYLOGDB.ERR', 'hadb@localhost_APPLYLOGDB_hadb_haslave.ERR', 'HADB_createdb.err',
        'CUB_CLIENT.ERR', 'Cub_Server.err.Bak', 'CUBRID_UTILITY.LOG', 'HAMASTER_MASTER.ERR',
      ].map((name) => engineLogDbOf(name))).toEqual([
        'hadb', 'hadb', 'hadb', 'hadb', 'hadb', 'hadb', 'hadb', 'HADB', null, null, null, null,
      ]);
      expect(['csql_hadb_ddl.LOG', 'CSQL_hadb_DDL.LOG', 'Loaddb_hadb_Ddl.Log.BAK', 'BROKER1_1_DDL.LOG'].map((name) => engineLogDbOf(name, true)))
        .toEqual(['hadb', 'hadb', 'hadb', null]);
    });

    it('asks for the database login before reading its log named in another case', async () => {
      withCubrid('C:\\CUBRID');
      ensureDbLogin.mockRejectedValue(ValidationError.MissingDBCredentials('hadb', ['id', 'password'], { reason: 'notLoggedIn', message: 'Not logged in to database hadb.' }));
      const paths = [
        'C:\\CUBRID\\LOG\\DDL_AUDIT\\CSQL_hadb_DDL.LOG',
        'C:\\CUBRID\\log\\ddl_audit\\loaddb_hadb_ddl.log.BAK',
        'C:\\CUBRID\\LOG\\hadb@haslave_COPYLOGDB.ERR',
        'C:\\CUBRID\\LOG\\hadb@localhost_APPLYLOGDB_hadb_haslave.ERR',
        'C:\\CUBRID\\LOG\\hadb_CREATEDB.ERR',
        'C:\\CUBRID\\LOG\\hadb_GEN_TZ.ERR.BAK',
      ];
      for (const path of paths) {
        await expect(service.viewLog('user', 'host', path, '1', '100')).rejects.toMatchObject({ additionalData: { reason: 'notLoggedIn' } });
      }
      expect(ensureDbLogin.mock.calls.map(([, , db]) => db)).toEqual(paths.map(() => 'hadb'));
      expect(viewlogs()).toEqual([]);
    });
  });
});
