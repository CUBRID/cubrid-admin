import { CmsJobService } from './cms-job.service';
import type { CmsJobRecord } from './cms-job.types';

jest.mock('@common', () => ({
  ...jest.requireActual('@common'),
  pollCmsAsyncJob: jest.fn(),
}));

import { pollCmsAsyncJob } from '@common';
import { onDbAuthFailure } from '@common/db-auth-failure';

// The lock a work function gets from withLock; its writes check it is still held.
const HELD_LOCK = { assertHeld: () => undefined } as any;

const renameJob = (patch: Partial<CmsJobRecord> = {}): CmsJobRecord => ({
  jobId: 'job-1', userId: 'user-1', hostUid: 'host-1', dbname: 'olddb',
  type: 'rename', status: 'running', createdAt: '2026-10-26T01:00:00Z', cmsUuid: 'uuid-1',
  payload: { rename: 'newdb', exvolpath: 'none', advanced: 'off', forcedel: 'n' }, ...patch,
});

describe('CmsJobService rename alias-cache cleanup', () => {
  let service: CmsJobService;
  let store: Record<string, jest.Mock>;
  let managementService: Record<string, jest.Mock>;
  let cmsClient: { postAuthenticated: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    store = {
      getJob: jest.fn(),
      saveJob: jest.fn().mockResolvedValue(undefined),
      readGlobalOperations: jest.fn().mockResolvedValue({}),
      writeGlobalOperations: jest.fn().mockResolvedValue(undefined),
      finalizeOrphanedJob: jest.fn().mockResolvedValue(undefined),
    };
    managementService = {
      renameDatabaseCmsResponse: jest.fn().mockResolvedValue({ status: 'success' }),
      getDatabaseStartInfo: jest.fn().mockResolvedValue({ dblist: { dbs: [] } }),
      clearDbAliasCachesAfterRename: jest.fn().mockResolvedValue(undefined),
      updateAutoStartAfterRename: jest.fn().mockResolvedValue([]),
    };
    cmsClient = { postAuthenticated: jest.fn().mockResolvedValue({ status: 'success' }) };
    const lockService = { withLock: jest.fn((_file: string, fn: (lock: unknown) => Promise<unknown>) => fn(HELD_LOCK)) };
    const hostService = { findHostInternal: jest.fn().mockResolvedValue({ address: 'h', port: 8001, token: 't' }) };

    service = new CmsJobService(
      store as any,
      lockService as any,
      {} as any,
      hostService as any,
      managementService as any,
      {} as any,
      {} as any,
      cmsClient as any
    );
  });

  it('clears old/new name caches even when the post-rename startinfo lookup fails', async () => {
    const job = renameJob();
    store.getJob.mockResolvedValue(job);
    managementService.getDatabaseStartInfo.mockRejectedValue(new Error('CMS unreachable'));

    await (service as any).runJob('ukey', 'job-1', 'op-key');

    expect(managementService.clearDbAliasCachesAfterRename).toHaveBeenCalledWith(
      'user-1', 'host-1', 'olddb', 'newdb'
    );
  });

  it('ends a copy as succeeded with warnings when its follow-up or the list refresh fails', async () => {
    const job = renameJob({ type: 'copy', dbname: 'newdb', payload: { srcdbname: 'olddb', destdbname: 'newdb', move: 'y' } as any });
    store.getJob.mockResolvedValue(job);
    managementService.copyDbCmsResponse = jest.fn().mockResolvedValue({ status: 'success' });
    managementService.finishCopy = jest.fn().mockResolvedValue([{ code: 'RENAME_AUTOSTART_NOT_UPDATED', oldName: 'srcdb', newName: 'newdb', message: 'autostart not updated' }]);
    managementService.getDatabaseStartInfo.mockRejectedValue(new Error('CMS unreachable'));

    await (service as any).runJob('ukey', 'job-1', 'op-key');

    expect(job.status).toBe('succeeded');
    expect(job.warnings).toEqual(['autostart not updated', expect.stringContaining('could not be refreshed')]);
    expect(job.warningDetails).toEqual([
      { code: 'RENAME_AUTOSTART_NOT_UPDATED', oldName: 'srcdb', newName: 'newdb' },
      { code: 'DB_LIST_NOT_REFRESHED', jobType: 'copy' },
    ]);
  });

  it('ends an unload that CMS failed only on the OBJECT-type warning as succeeded, with the warning', async () => {
    const job = renameJob({ type: 'unload', dbname: 'refdb', payload: {} as any });
    store.getJob.mockResolvedValue(job);
    managementService.unloadDatabaseCmsResponse = jest.fn().mockResolvedValue({
      status: 'failure', task: 'unloaddb', 'job-status': 'error',
      note: "warning: [dba.tb] has object type.<end>So for class [dba.tb], '--thread-count' option is ignored.<end>",
    });

    await (service as any).runJob('ukey', 'job-1', 'op-key');

    expect(job.status).toBe('succeeded');
    expect(job.error).toBeUndefined();
    expect(job.result).toEqual([]);
    expect(job.warnings).toEqual([
      "warning: [dba.tb] has object type. So for class [dba.tb], '--thread-count' option is ignored.",
      expect.stringContaining('table counts'),
    ]);
    expect(job.warningDetails).toEqual([
      { code: 'UNLOAD_OBJECT_TYPE_THREAD_COUNT_IGNORED', class: 'dba.tb' },
      { code: 'UNLOAD_RESULT_NOT_RECORDED' },
    ]);
  });

  it('still fails an unload whose note has another line besides the warning', async () => {
    const job = renameJob({ type: 'unload', dbname: 'refdb', payload: {} as any });
    store.getJob.mockResolvedValue(job);
    managementService.unloadDatabaseCmsResponse = jest.fn().mockResolvedValue({
      status: 'failure', task: 'unloaddb',
      note: "warning: [dba.tb] has object type.<end>So for class [dba.tb], '--thread-count' option is ignored.<end>ERROR: out of disk<end>",
    });

    await (service as any).runJob('ukey', 'job-1', 'op-key');

    expect(job.status).toBe('failed');
    expect(job.warnings).toBeUndefined();
  });

  it('clears old/new name caches when an orphaned rename reconciles as succeeded after restart', async () => {
    (pollCmsAsyncJob as jest.Mock).mockResolvedValue({ response: { status: 'success' } });
    const job = renameJob();

    await expect((service as any).tryReconcileOrphanedJob('ukey', job)).resolves.toBe(true);

    expect(job.status).toBe('succeeded');
    expect(managementService.clearDbAliasCachesAfterRename).toHaveBeenCalledWith(
      'user-1', 'host-1', 'olddb', 'newdb'
    );
    expect(store.finalizeOrphanedJob).toHaveBeenCalledWith('ukey', job, expect.any(Function));
  });

  it('does not clear caches when an orphaned rename reconciles as failed', async () => {
    (pollCmsAsyncJob as jest.Mock).mockResolvedValue({
      response: { status: 'failure', note: 'renamedb failed' },
    });
    const job = renameJob();

    await (service as any).tryReconcileOrphanedJob('ukey', job);

    expect(job.status).toBe('failed');
    expect(managementService.clearDbAliasCachesAfterRename).not.toHaveBeenCalled();
    expect(managementService.updateAutoStartAfterRename).not.toHaveBeenCalled();
  });

  it('still finalizes a reconciled rename as succeeded if the cache cleanup throws', async () => {
    (pollCmsAsyncJob as jest.Mock).mockResolvedValue({ response: { status: 'success' } });
    managementService.clearDbAliasCachesAfterRename.mockRejectedValue(new Error('disk write failed'));
    const job = renameJob();

    await expect((service as any).tryReconcileOrphanedJob('ukey', job)).resolves.toBe(true);

    expect(job.status).toBe('succeeded');
    expect(store.finalizeOrphanedJob).toHaveBeenCalledWith('ukey', job, expect.any(Function));
  });
  it('updates autostart for a normal rename, preserving success if list refresh fails', async () => {
    const job = renameJob();
    store.getJob.mockResolvedValue(job);
    managementService.getDatabaseStartInfo.mockRejectedValue(new Error('unavailable'));
    await (service as any).runJob('ukey', job.jobId, 'op-key');
    expect(managementService.updateAutoStartAfterRename).toHaveBeenCalledWith('user-1', 'host-1', 'olddb', 'newdb');
    expect(job.status).toBe('succeeded');
    expect(job.warnings?.[0]).toContain('could not be refreshed');
    expect(managementService.renameDatabaseCmsResponse).toHaveBeenCalledTimes(1);
  });

  it('persists and exposes config warnings on a completed job', async () => {
    const job = renameJob();
    store.getJob.mockResolvedValue(job);
    managementService.updateAutoStartAfterRename.mockResolvedValue(['Rename succeeded; autostart needs attention.']);
    await (service as any).runJob('ukey', job.jobId, 'op-key');
    expect(job.status).toBe('succeeded');
    expect(store.saveJob).toHaveBeenLastCalledWith('ukey', expect.objectContaining({ warnings: job.warnings }));
    expect((service as any).toStatusResponse(job).warnings).toEqual(job.warnings);
  });

  it('updates autostart during reconciliation without resubmitting the physical rename', async () => {
    (pollCmsAsyncJob as jest.Mock).mockResolvedValue({ response: { status: 'success' } });
    const job = renameJob();
    await (service as any).tryReconcileOrphanedJob('ukey', job);
    expect(managementService.updateAutoStartAfterRename).toHaveBeenCalledWith('user-1', 'host-1', 'olddb', 'newdb');
    expect(managementService.renameDatabaseCmsResponse).not.toHaveBeenCalled();
  });

});

describe('CmsJobService delete job', () => {
  let service: CmsJobService;
  let store: Record<string, jest.Mock>;
  let lifecycleService: Record<string, jest.Mock>;
  let cmsClient: { postAuthenticated: jest.Mock };

  const deleteJob = (patch: Partial<CmsJobRecord> = {}): CmsJobRecord => ({
    jobId: 'job-2', userId: 'user-1', hostUid: 'host-1', dbname: 'gonedb',
    type: 'delete', status: 'queued', createdAt: '2026-11-02T01:00:00Z',
    payload: { delbackup: 'y' }, ...patch,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    store = {
      getJob: jest.fn(),
      saveJob: jest.fn().mockResolvedValue(undefined),
      readGlobalOperations: jest.fn().mockResolvedValue({}),
      writeGlobalOperations: jest.fn().mockResolvedValue(undefined),
      finalizeOrphanedJob: jest.fn().mockResolvedValue(undefined),
    };
    lifecycleService = {
      deleteDatabaseCmsResponse: jest.fn().mockResolvedValue({ status: 'success', task: 'deletedb' }),
      forgetDeletedDatabase: jest.fn().mockResolvedValue([]),
    };
    cmsClient = { postAuthenticated: jest.fn().mockResolvedValue({ status: 'success' }) };
    const lockService = { withLock: jest.fn((_file: string, fn: (lock: unknown) => Promise<unknown>) => fn(HELD_LOCK)) };
    const hostService = { findHostInternal: jest.fn().mockResolvedValue({ address: 'h', port: 8001, token: 't' }) };

    service = new CmsJobService(
      store as any,
      lockService as any,
      {} as any,
      hostService as any,
      {} as any,
      lifecycleService as any,
      {} as any,
      cmsClient as any
    );
  });

  it('runs deletedb with the job payload, then forgets the database', async () => {
    const job = deleteJob();
    store.getJob.mockResolvedValue(job);

    await (service as any).runJob('ukey', 'job-2', 'op-key');

    expect(lifecycleService.deleteDatabaseCmsResponse).toHaveBeenCalledWith(
      'user-1', 'host-1', 'gonedb', { delbackup: 'y' }, expect.any(Function)
    );
    expect(job.status).toBe('succeeded');
    expect(lifecycleService.forgetDeletedDatabase).toHaveBeenCalledWith('user-1', 'host-1', 'gonedb');
  });

  it('ends the job and only warns when the operation lock cannot be cleared under a compromised file lock', async () => {
    const job = deleteJob();
    store.getJob.mockResolvedValue(job);
    store.readGlobalOperations.mockResolvedValue({ 'op-key': { jobId: 'job-2', userKey: 'ukey' } });
    const brokenLock = { assertHeld: () => { throw new Error('Lock compromised'); } };
    (service as any).lockService.withLock.mockImplementation((_f: string, fn: (lock: unknown) => Promise<unknown>) => fn(brokenLock));
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

    await expect((service as any).runJob('ukey', 'job-2', 'op-key')).resolves.toBeUndefined();

    expect(job.status).toBe('succeeded');
    expect(store.saveJob).toHaveBeenCalledWith('ukey', expect.objectContaining({ jobId: 'job-2', status: 'succeeded' }));
    // Nothing was written under the compromised lock, and the job is not reported as crashed.
    expect(store.writeGlobalOperations).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Job job-2: its operation lock entry was not cleared \(Lock compromised\)/));
    expect(error).not.toHaveBeenCalled();
  });

  it('shows what the cleanup after a delete could not do as job warnings, the job still succeeded', async () => {
    const job = deleteJob();
    store.getJob.mockResolvedValue(job);
    lifecycleService.forgetDeletedDatabase.mockResolvedValue([{ code: 'DELETE_CONF_NOT_UPDATED', dbname: 'demodb', message: 'cubrid.conf could not be updated' }]);

    await (service as any).runJob('ukey', 'job-2', 'op-key');

    expect(job.status).toBe('succeeded');
    expect(job.warnings).toEqual(['cubrid.conf could not be updated']);
    expect(job.warningDetails).toEqual([{ code: 'DELETE_CONF_NOT_UPDATED', dbname: 'demodb' }]);
  });

  it('keeps the stored login and cubrid.conf entry when deletedb fails', async () => {
    const job = deleteJob();
    store.getJob.mockResolvedValue(job);
    lifecycleService.deleteDatabaseCmsResponse.mockResolvedValue({ status: 'failure', note: 'database is running' });

    await (service as any).runJob('ukey', 'job-2', 'op-key');

    expect(job.status).toBe('failed');
    expect(job.error?.message).toContain('database is running');
    expect(lifecycleService.forgetDeletedDatabase).not.toHaveBeenCalled();
  });

  it('gives a failed job CMS\'s own text apart from the message, without CMS\'s end marker', async () => {
    const job = deleteJob();
    store.getJob.mockResolvedValue(job);
    lifecycleService.deleteDatabaseCmsResponse.mockResolvedValue({
      task: 'deletedb',
      status: 'failure',
      note: 'Unable to mount disk volume "/db/gonedb". The database is in use.<end>',
    });

    await (service as any).runJob('ukey', 'job-2', 'op-key');

    expect(job.error).toMatchObject({
      code: 'REQUEST_FAILED',
      type: '/errors/cms/request_failed',
      cmsNote: 'Unable to mount disk volume "/db/gonedb". The database is in use.',
      cmsTask: 'deletedb',
    });
  });

  it('hides a password a maintenance job\'s CMS text echoes in its CMS note too', async () => {
    const status = (service as any).toStatusResponse({
      jobId: 'job-3', userId: 'user-1', hostUid: 'host-1', dbname: 'demodb',
      type: 'optimize', status: 'failed', createdAt: '2026-11-02T01:00:00Z',
      payload: { dbname: 'demodb', dbuser: 'dba', dbpasswd: 's3cret' },
      error: { message: 'optimizedb failed for dba/s3cret', cmsNote: 'optimizedb failed for dba/s3cret', code: 'REQUEST_FAILED' },
    });

    expect(status.error?.message).not.toContain('s3cret');
    expect(status.error?.cmsNote).toBe('optimizedb failed for dba/[redacted]');
  });

  it('reports a refused delete (e.g. an HA database) as a failed job', async () => {
    const job = deleteJob();
    store.getJob.mockResolvedValue(job);
    lifecycleService.deleteDatabaseCmsResponse.mockRejectedValue(new Error('Cannot delete databases on hosts configured for HA.'));

    await (service as any).runJob('ukey', 'job-2', 'op-key');

    expect(job.status).toBe('failed');
    expect(job.error?.message).toContain('HA');
    expect(lifecycleService.forgetDeletedDatabase).not.toHaveBeenCalled();
  });

  it('forgets the database when an orphaned delete reconciles as succeeded after restart', async () => {
    (pollCmsAsyncJob as jest.Mock).mockResolvedValue({ response: { status: 'success' } });
    const job = deleteJob({ status: 'running', cmsUuid: 'uuid-2' });

    await expect((service as any).tryReconcileOrphanedJob('ukey', job)).resolves.toBe(true);

    expect(job.status).toBe('succeeded');
    expect(lifecycleService.forgetDeletedDatabase).toHaveBeenCalledWith('user-1', 'host-1', 'gonedb');
  });
});

describe('CmsJobService: a create job running when the server restarted', () => {
  let service: CmsJobService;
  let store: Record<string, jest.Mock>;
  let managementService: Record<string, jest.Mock>;
  let lifecycleService: { resumeCreateDatabase: jest.Mock };
  const createJob = (patch: Partial<CmsJobRecord> = {}): CmsJobRecord => ({
    jobId: 'job-c', userId: 'user-1', hostUid: 'host-1', dbname: 'newdb', type: 'create', status: 'running',
    createdAt: '2026-11-05T01:00:00Z', cmsUuid: 'uuid-c',
    payload: { dbname: 'newdb', setAutoStart: true, updateUser: { userpass: 'pw' } } as any, ...patch,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    store = {
      saveJob: jest.fn().mockResolvedValue(undefined),
      finalizeOrphanedJob: jest.fn().mockResolvedValue(undefined),
      listOrphanedActiveJobs: jest.fn(),
    };
    managementService = { getDatabaseStartInfo: jest.fn().mockResolvedValue({ dblist: { dbs: [] } }) };
    lifecycleService = { resumeCreateDatabase: jest.fn() };
    service = new CmsJobService(
      store as any,
      { withLock: jest.fn((_f: string, fn: (lock: unknown) => Promise<unknown>) => fn(HELD_LOCK)) } as any,
      {} as any,
      { findHostInternal: jest.fn().mockResolvedValue({ address: 'h', port: 8001, token: 't' }) } as any,
      managementService as any,
      lifecycleService as any,
      {} as any,
      { postAuthenticated: jest.fn() } as any
    );
  });

  it('follows the createdb to its end, runs the remaining steps, and only then releases the lock', async () => {
    let finishCreate!: (v: unknown) => void;
    lifecycleService.resumeCreateDatabase.mockReturnValue(new Promise((r) => { finishCreate = r; }));
    const job = createJob();

    const reconciling = (service as any).tryReconcileOrphanedJob('ukey', job);
    await Promise.resolve();
    // Still running: the lock (released by finalizeOrphanedJob) is kept.
    expect(store.finalizeOrphanedJob).not.toHaveBeenCalled();
    expect(lifecycleService.resumeCreateDatabase).toHaveBeenCalledWith('user-1', 'host-1', job.payload, 'uuid-c');

    finishCreate({ createDatabase: { success: true, data: { success: true } }, startDatabase: { success: true } });
    await expect(reconciling).resolves.toBe(true);
    expect(job.status).toBe('succeeded');
    expect(job.result).toMatchObject({ startDatabase: { success: true } });
    expect(store.finalizeOrphanedJob).toHaveBeenCalledWith('ukey', job, expect.any(Function));
  });

  it("ends as failed with CMS's reason when the createdb failed", async () => {
    lifecycleService.resumeCreateDatabase.mockRejectedValue(Object.assign(new Error('Couldn\'t create database.'), {
      code: 'REQUEST_FAILED', additionalData: { cmsNote: 'Database "newdb" already exists.' },
    }));
    const job = createJob();

    await expect((service as any).tryReconcileOrphanedJob('ukey', job)).resolves.toBe(true);
    expect(job.status).toBe('failed');
    expect(job.error?.message).toContain("Couldn't create database.");
    expect(store.finalizeOrphanedJob).toHaveBeenCalledWith('ukey', job, expect.any(Function));
  });

  it('ends as interrupted, saying whether the database exists, when CMS no longer knows the task (CMS restarted too)', async () => {
    lifecycleService.resumeCreateDatabase.mockRejectedValue(Object.assign(new Error('uuid not found'), {
      code: 'REQUEST_FAILED', additionalData: { cmsNote: 'uuid not found' },
    }));
    managementService.getDatabaseStartInfo.mockResolvedValue({ dblist: { dbs: [] } });
    store.listOrphanedActiveJobs.mockResolvedValue([{ userKey: 'ukey', job: createJob() }]);

    await (service as any).recoverOrphanedJobsOnStartup();

    const [, job] = store.finalizeOrphanedJob.mock.calls[0];
    expect(job.error).toMatchObject({ code: 'JOB_INTERRUPTED', reason: 'DATABASE_NOT_FOUND', dbname: 'newdb' });
  });

  it('says whether the database exists when the create cannot be followed (no CMS task id)', async () => {
    managementService.getDatabaseStartInfo.mockResolvedValue({ dblist: { dbs: [{ dbname: 'newdb' }] } });
    store.listOrphanedActiveJobs.mockResolvedValue([{ userKey: 'ukey', job: createJob({ cmsUuid: undefined }) }]);

    await (service as any).recoverOrphanedJobsOnStartup();

    const [, job] = store.finalizeOrphanedJob.mock.calls[0];
    expect(job.status).toBe('failed');
    expect(job.error).toMatchObject({ code: 'JOB_INTERRUPTED', reason: 'DATABASE_EXISTS', dbname: 'newdb' });
    expect(lifecycleService.resumeCreateDatabase).not.toHaveBeenCalled();
  });
});

describe('CmsJobService: a job the database refused for its login', () => {
  const service = new CmsJobService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  const unloadJob = (): CmsJobRecord => ({
    jobId: 'job-3', userId: 'user-1', hostUid: 'host-1', dbname: 'demodb',
    type: 'unload', status: 'running', createdAt: '2026-12-17T01:00:00Z', payload: {} as any,
  });
  let forgotten: string[];
  let stop: () => void;
  beforeEach(() => {
    forgotten = [];
    stop = onDbAuthFailure((userId, hostUid, dbname) => forgotten.push(`${userId}:${hostUid}:${dbname}`));
  });
  afterEach(() => stop());

  it('forgets the login and says so in the job error', () => {
    const job = unloadJob();
    expect((service as any).applyCmsOutcome(job, { status: 'failure', note: 'Incorrect or missing password.' })).toBe(false);
    expect(job.status).toBe('failed');
    expect(job.error).toEqual(expect.objectContaining({ dbname: 'demodb', dbLoginCleared: true }));
    expect(forgotten).toEqual(['user-1:host-1:demodb']);
  });

  it('keeps the login for any other failure', () => {
    const job = unloadJob();
    (service as any).applyCmsOutcome(job, { status: 'failure', note: 'Disk is full' });
    expect(job.status).toBe('failed');
    expect(job.error?.dbLoginCleared).toBeUndefined();
    expect(forgotten).toEqual([]);
  });
});
