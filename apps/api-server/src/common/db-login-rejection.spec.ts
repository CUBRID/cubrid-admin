import { HostService } from '@host';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { ValidationError } from '@error/validation/validation-error';
import { BaseService } from './base.service';
import { checkDbLoginRejected, isDbPasswordRejected, onDbLoginRejected } from './db-login-rejection';

class JobService extends BaseService {
  runJob(request: { task: string; dbname?: string; dbpasswd?: string }) {
    return this.executeAsyncCmsJobRequest('user-1', 'host-1', request, { skipStatusCheck: true });
  }
}

describe('db-login-rejection', () => {
  const rejected = { status: 'failure', note: 'Incorrect or missing password.' };
  let notified: Array<[string, string, string, number]>;
  let stopListening: () => void;

  beforeEach(() => {
    notified = [];
    stopListening = onDbLoginRejected((...args) => notified.push(args));
  });

  afterEach(() => stopListening());

  describe('isDbPasswordRejected', () => {
    it('matches CMS rejecting the database password, with or without its ERROR prefix and end marker', () => {
      expect(isDbPasswordRejected(rejected)).toBe(true);
      expect(isDbPasswordRejected({ status: 'failure', note: 'ERROR: Incorrect or missing password.<end>' })).toBe(true);
    });

    it('matches the CUBRID 11.5 text (ER_AU_REJECT_LOGIN)', () => {
      expect(isDbPasswordRejected({ status: 'failure', note: 'Invalid username or password.' })).toBe(true);
      expect(isDbPasswordRejected({ status: 'failure', note: 'ERROR: Invalid username or password.<end>' })).toBe(true);
    });

    it('matches the Korean texts of a CMS running in ko_KR.utf8', () => {
      expect(isDbPasswordRejected({ status: 'failure', note: '패스워드를 확인하십시오.' })).toBe(true);
      expect(isDbPasswordRejected({ status: 'failure', note: '유효하지 않은 사용자명 또는 비밀번호입니다.' })).toBe(true);
    });

    it('does not match a success or another failure', () => {
      expect(isDbPasswordRejected({ status: 'success', note: 'none' })).toBe(false);
      expect(isDbPasswordRejected({ status: 'failure', note: 'Database(demodb) is not active state' })).toBe(false);
      expect(isDbPasswordRejected(undefined)).toBe(false);
    });
  });

  describe('checkDbLoginRejected', () => {
    it('reports the database and throws MISSING_DB_CREDENTIALS (credentialsRejected)', () => {
      let error: unknown;
      try {
        checkDbLoginRejected('user-1', 'host-1', { task: 'userinfo', dbname: 'demodb' }, rejected, 1000);
      } catch (e) {
        error = e;
      }

      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).additionalData).toMatchObject({ dbname: 'demodb', reason: 'credentialsRejected' });
      expect(notified).toEqual([['user-1', 'host-1', 'demodb', 1000]]);
    });

    it('ignores a request that sends its own password or names no database', () => {
      checkDbLoginRejected('user-1', 'host-1', { task: 'userverify', dbname: 'demodb', dbpasswd: 'x' }, rejected, 1000);
      checkDbLoginRejected('user-1', 'host-1', { task: 'killtransaction', dbname: 'demodb', _DBPASSWD: 'x' }, rejected, 1000);
      checkDbLoginRejected('user-1', 'host-1', { task: 'gethoststat' }, rejected, 1000);

      expect(notified).toEqual([]);
    });

    it('ignores a login, password check, load or unload that sends an empty password', () => {
      checkDbLoginRejected('user-1', 'host-1', { task: 'dbmtuserlogin', dbname: 'demodb', dbpasswd: '' }, rejected, 1000);
      checkDbLoginRejected('user-1', 'host-1', { task: 'userverify', dbname: 'demodb', dbpasswd: '' }, rejected, 1000);
      checkDbLoginRejected('user-1', 'host-1', { task: 'loaddb', dbname: 'demodb', _DBPASSWD: '' }, rejected, 1000);
      checkDbLoginRejected('user-1', 'host-1', { task: 'unloaddb', dbname: 'demodb', dbuser: 'dba', dbpasswd: '' }, rejected, 1000);

      expect(notified).toEqual([]);
    });

    it('treats an empty password on another task as relying on the database login', () => {
      expect(() =>
        checkDbLoginRejected('user-1', 'host-1', { task: 'gettransactioninfo', dbname: 'demodb', dbuser: 'dba', dbpasswd: '' }, rejected, 1000)
      ).toThrow(ValidationError);
      expect(notified).toEqual([['user-1', 'host-1', 'demodb', 1000]]);
    });
  });

  describe('a job request', () => {
    const host = { uid: 'host-1', address: 'localhost', port: 8001, token: 'tok' };
    const hostService = { findHostInternal: jest.fn(async () => host) } as unknown as HostService;

    it('fails with MISSING_DB_CREDENTIALS even when the job checks the status itself', async () => {
      const cmsClient = {
        postAuthenticated: jest.fn(async () => ({ ...rejected, task: 'optimizedb' })),
      } as unknown as CmsHttpsClientService;
      const service = new JobService(hostService, cmsClient);

      const error = (await service.runJob({ task: 'optimizedb', dbname: 'demodb' }).catch((e) => e)) as ValidationError;

      expect(error).toBeInstanceOf(ValidationError);
      expect(error.additionalData).toMatchObject({ dbname: 'demodb', reason: 'credentialsRejected' });
      expect(notified).toEqual([['user-1', 'host-1', 'demodb', expect.any(Number)]]);
    });

    it('returns any other failure to the job, as before', async () => {
      const failed = { status: 'failure', note: 'optimizedb failed', task: 'optimizedb' };
      const cmsClient = { postAuthenticated: jest.fn(async () => failed) } as unknown as CmsHttpsClientService;
      const service = new JobService(hostService, cmsClient);

      await expect(service.runJob({ task: 'optimizedb', dbname: 'demodb' })).resolves.toMatchObject(failed);
      expect(notified).toEqual([]);
    });
  });
});
