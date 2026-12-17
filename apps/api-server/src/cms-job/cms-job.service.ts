import { Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import {
  AddVolDbRequest,
  BackupDbClientRequest,
  CheckDatabaseRequest,
  CompactDatabaseRequest,
  CopyDbRequest,
  CreateDatabaseWithConfigRequest,
  CreateDatabaseWithConfigResponse,
  CmsJobStatusResponse,
  CmsJobType,
  CreateCmsJobResponse,
  DeleteDatabaseRequest,
  LoadDatabaseRequest,
  OptimizeDatabaseRequest,
  RenameDatabaseRequest,
  RestoreDbClientRequest,
  UnloadDatabaseRequest,
} from '@api-interfaces';
import { Warning, extractCmsLongJobFailureMessage, isCmsLongJobFailure, pollCmsAsyncJob, warningFields } from '@common';
import { cmsFieldsFromPayload, failureDetails } from '@error';
import { forgetRefusedDbLogin } from '@common/db-auth-failure';
import { busyDatabase } from '@database/lifecycle/database-action-lock';
import { DatabaseError } from '@error/database/database-error';
import { DatabaseManagementService } from '@database/management/database-management.service';
import { unloadObjectTypeWarningClasses, unloadObjectTypeWarnings } from '@database/management/unload-object-type-warning';
import { DatabaseLifecycleService } from '@database/lifecycle/database-lifecycle.service';
import { DatabaseBackupService } from '@database/backup/database-backup.service';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { EncryptionService } from '@security';
import { HostService } from '@host';
import { LockService } from '@lock/lock.service';
import {
  buildOperationKey,
  CmsJobPayload,
  CmsJobRecord,
  resolveJobDbname,
} from './cms-job.types';
import { CmsJobStore } from './cms-job.store';
import { CMS_JOB_CLEANUP_INTERVAL_MS, isTerminalJobStatus } from './cms-job.cleanup';
import { CMS_JOB_RECENT_LIST_LIMIT } from './cms-job.constants';
import { getLoadResult, getMaintenanceResult, getMaintenanceSummary, redactMaintenanceText } from './maintenance-job';

@Injectable()
export class CmsJobService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CmsJobService.name);
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  // Fixed name, not per-user — every user's createJob call serializes
  // through this SAME lock file, since the operations it guards
  // (readGlobalOperations/writeGlobalOperations) are shared across accounts.
  private static readonly GLOBAL_OPS_LOCK_FILE = 'jobs-ops-global';

  constructor(
    private readonly store: CmsJobStore,
    private readonly lockService: LockService,
    private readonly encryptionService: EncryptionService,
    private readonly hostService: HostService,
    private readonly managementService: DatabaseManagementService,
    private readonly lifecycleService: DatabaseLifecycleService,
    private readonly backupService: DatabaseBackupService,
    private readonly cmsClient: CmsHttpsClientService
  ) {}

  private userKey(userId: string): string {
    return this.encryptionService.getHashedValue(userId);
  }

  // The physical CMS host, not the per-user hostUid (each user registers
  // "the same" host under their own uid) — this is what actually identifies
  // a shared target for the global operation lock.
  private async hostKey(userId: string, hostUid: string): Promise<string> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    return `${host.address}:${host.port}`;
  }

  onModuleInit(): void {
    void this.recoverOrphanedJobsOnStartup();
    void this.runJobCleanup('startup');
    this.cleanupTimer = setInterval(
      () => void this.runJobCleanup('interval'),
      CMS_JOB_CLEANUP_INTERVAL_MS
    );
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * Restart drops in-process workers (and their poll loops) but the job files
   * may still say queued/running, and CMS itself doesn't know or care that
   * our process restarted — it keeps a still-running async task alive
   * independent of us. For any orphan with a persisted `cmsUuid`, try
   * re-attaching to that real CMS task (same `pollCmsAsyncJob` used by a live
   * job, just starting from a fresh `gettaskstatus` instead of a fresh
   * submission) before giving up and marking it failed — a job that actually
   * finished (or is still going) overnight shouldn't be reported as
   * "interrupted" just because our own process happened to restart.
   *
   * A `create` job follows its createdb the same way and then runs the
   * follow-up steps (HA mode off, start, dba password, auto add volume, auto
   * start) as a live job does (resumeCreateDatabase). Its lock is kept until
   * then, so the same name can't be created again meanwhile. Orphans are
   * followed side by side, so one long createdb doesn't hold the others.
   *
   * A job with no uuid (the server restarted before CMS answered) or whose
   * CMS task can't be read ends as "interrupted"; for a `create` the result
   * says whether the database is on the host now (start-info).
   */
  private async recoverOrphanedJobsOnStartup(): Promise<void> {
    if (process.env.CMS_JOB_RECOVER_ON_STARTUP === 'false') {
      return;
    }

    try {
      const orphans = await this.store.listOrphanedActiveJobs();
      let reconciled = 0;
      let failed = 0;

      await Promise.all(orphans.map(async ({ userKey, job }) => {
        if (await this.tryReconcileOrphanedJob(userKey, job)) {
          reconciled += 1;
        } else {
          job.status = 'failed';
          job.error = await this.interruptedJobError(job);
          job.finishedAt = job.finishedAt ?? new Date().toISOString();
          await this.finalizeOrphan(userKey, job);
          failed += 1;
        }
      }));

      if (reconciled > 0) {
        this.logger.warn(`Reconciled ${reconciled} orphaned CMS job(s) against their real CMS outcome after startup`);
      }
      if (failed > 0) {
        this.logger.warn(`Marked ${failed} orphaned CMS job(s) as failed after startup`);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `CMS job orphan recovery failed: ${err instanceof Error ? err.message : err}`
      );
    }
  }

  /** Ends an orphaned job and drops its lock under the global operations lock. */
  private finalizeOrphan(userKey: string, job: CmsJobRecord): Promise<void> {
    return this.store.finalizeOrphanedJob(userKey, job,
      (fn) => this.lockService.withLock(CmsJobService.GLOBAL_OPS_LOCK_FILE, fn));
  }

  /**
   * "Interrupted by the restart"; for a create, whether the database is on
   * the host now (reason DATABASE_EXISTS / DATABASE_NOT_FOUND), or nothing
   * more when start-info can't be read.
   */
  private async interruptedJobError(job: CmsJobRecord): Promise<NonNullable<CmsJobRecord['error']>> {
    const base = {
      message: 'Job interrupted because the API server restarted.',
      code: 'JOB_INTERRUPTED',
      type: '/errors/job/job_interrupted',
    };
    if (job.type !== 'create') return base;
    try {
      const info = await this.managementService.getDatabaseStartInfo(job.userId, job.hostUid);
      const exists = (info?.dblist?.dbs ?? []).some((db: { dbname?: string }) => db?.dbname === job.dbname);
      return exists
        ? { ...base, reason: 'DATABASE_EXISTS', dbname: job.dbname,
          message: `Job interrupted because the API server restarted. Database ${job.dbname} was created; its remaining steps (start, dba password, auto add volume, auto start) did not run.` }
        : { ...base, reason: 'DATABASE_NOT_FOUND', dbname: job.dbname,
          message: `Job interrupted because the API server restarted. Database ${job.dbname} was not created.` };
    } catch {
      return base;
    }
  }

  /** Returns true if the job was resolved (success or a real CMS failure) and finalized. */
  private async tryReconcileOrphanedJob(userKey: string, job: CmsJobRecord): Promise<boolean> {
    if (!job.cmsUuid) {
      return false;
    }

    if (job.type === 'create') {
      try {
        const response = await this.lifecycleService.resumeCreateDatabase(
          job.userId, job.hostUid, job.payload as CreateDatabaseWithConfigRequest, job.cmsUuid
        );
        this.applyCmsOutcome(job, response);
      } catch (err: unknown) {
        // CMS answered that createdb failed: its reason, as a live job reports
        // it. Anything else (CMS not reachable, the session gone, or CMS
        // restarted too and no longer knows the task: "uuid not found") leaves
        // the outcome unknown: "interrupted", saying whether the database is
        // there.
        const said = this.jobError(err, '');
        const taskUnknown = /uuid not found|invalid uuid/i.test(`${said?.cmsNote ?? ''} ${said?.message ?? ''}`);
        if ((err as { code?: string })?.code !== 'REQUEST_FAILED' || taskUnknown) {
          this.logger.warn(`Could not follow create job ${job.jobId} (uuid ${job.cmsUuid}) after restart: ${
            err instanceof Error ? err.message : err}`);
          return false;
        }
        job.status = 'failed';
        job.error = this.jobError(err, 'Create database failed');
      }
      job.finishedAt = job.finishedAt ?? new Date().toISOString();
      await this.finalizeOrphan(userKey, job);
      return true;
    }

    try {
      const host = await this.hostService.findHostInternal(job.userId, job.hostUid);
      const url = `https://${host.address}:${host.port}/cm_api`;
      const initialResponse = await this.cmsClient.postAuthenticated<
        { task: string; token: string; uuid: string },
        any
      >(url, { task: 'gettaskstatus', token: host.token || '', uuid: job.cmsUuid });

      const { response } = await pollCmsAsyncJob(
        { hostService: this.hostService, cmsClient: this.cmsClient },
        job.userId,
        job.hostUid,
        job.type,
        initialResponse
      );

      const succeeded = this.applyCmsOutcome(job, response);
      if (succeeded) {
        await this.followUpAfterSuccess(job);
      }
      job.finishedAt = job.finishedAt ?? new Date().toISOString();
      await this.finalizeOrphan(userKey, job);
      return true;
    } catch (err: unknown) {
      this.logger.warn(
        `Could not reconcile orphaned job ${job.jobId} (uuid ${job.cmsUuid}) against CMS: ${
          err instanceof Error ? err.message : err
        }`
      );
      return false;
    }
  }

  private async runJobCleanup(reason: string): Promise<void> {
    try {
      const removed = await this.store.purgeExpiredJobs(undefined, undefined,
        (fn) => this.lockService.withLock(CmsJobService.GLOBAL_OPS_LOCK_FILE, fn));
      if (removed > 0) {
        this.logger.log(`Purged ${removed} CMS job file(s) (${reason})`);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `CMS job cleanup failed (${reason}): ${err instanceof Error ? err.message : err}`
      );
    }
  }

  async createJob(
    userId: string,
    hostUid: string,
    type: CmsJobType,
    dbname: string,
    payload: CmsJobPayload
  ): Promise<CreateCmsJobResponse> {
    const uKey = this.userKey(userId);
    const lockDbname = resolveJobDbname(type, dbname, payload);
    const hKey = await this.hostKey(userId, hostUid);
    const operationKey = buildOperationKey(hKey, lockDbname);
    const jobId = uuidv4();

    // A start/stop/restart still running on this database (CMS doesn't turn
    // away a backup or unload under an ha_stop) — see database-action-lock.ts.
    const busy = busyDatabase(hKey, [lockDbname]);
    if (busy) {
      throw DatabaseError.DatabaseActionInProgress({ hostUid, dbname: busy.dbname });
    }

    await this.lockService.withLock(CmsJobService.GLOBAL_OPS_LOCK_FILE, async (lock) => {
      const ops = await this.store.readGlobalOperations();
      const existing = ops[operationKey];
      if (existing) {
        // Stale lock check: the referenced job may have finished or been deleted without
        // releasing the lock (e.g. server crash before finally block ran).
        // Without this check a dead lock blocks the same DB operation for up to 1 hour.
        const existingJob = await this.store.getJob(existing.userKey, existing.jobId);
        const isStale = !existingJob || isTerminalJobStatus(existingJob.status);
        if (isStale) {
          this.logger.warn(
            `Clearing stale operation lock for ${operationKey} (job ${existing.jobId} is ${existingJob?.status ?? 'missing'})`
          );
          delete ops[operationKey];
        } else {
          throw DatabaseError.OperationInProgress({
            hostUid,
            dbname: lockDbname,
            existingJobId: existing.jobId,
          });
        }
      }
      ops[operationKey] = { jobId, userKey: uKey };
      lock.assertHeld();
      await this.store.writeGlobalOperations(ops);
    });

    const record: CmsJobRecord = {
      jobId,
      userId,
      hostUid,
      dbname: lockDbname,
      type,
      status: 'queued',
      createdAt: new Date().toISOString(),
      payload,
    };
    await this.store.saveJob(uKey, record);

    setImmediate(() => {
      void this.runJob(uKey, jobId, operationKey).catch((err) => {
        this.logger.error(`Job ${jobId} crashed: ${err?.message || err}`, err?.stack);
      });
    });

    return { jobId };
  }

  createUnloadJob(
    userId: string,
    hostUid: string,
    dbname: string,
    payload: UnloadDatabaseRequest
  ): Promise<CreateCmsJobResponse> {
    return this.createJob(userId, hostUid, 'unload', dbname, payload);
  }

  createLoadJob(
    userId: string,
    hostUid: string,
    dbname: string,
    payload: LoadDatabaseRequest
  ): Promise<CreateCmsJobResponse> {
    return this.createJob(userId, hostUid, 'load', dbname, payload);
  }

  private applyCmsOutcome(job: CmsJobRecord, cmsResponse: unknown): boolean {
    if (job.type === 'create') {
      const res = cmsResponse as CreateDatabaseWithConfigResponse;

      // The database itself is the artifact the job is about — a later
      // follow-up step failing (auto-start, dba password, auto-add-vol
      // config) doesn't mean creation failed, it means the database now
      // exists but needs manual follow-up. Reporting the whole job as
      // "failed" in that case hid a database that actually got created.
      // Each step's own success/error is still on job.result either way.
      if (res?.createDatabase?.success !== true) {
        job.status = 'failed';
        const { details: _details, ...createError } = res?.createDatabase?.error ?? { message: '' };
        job.error = { ...createError, message: createError.message || 'Create database failed' };
        job.result = res;
        return false;
      }

      job.status = 'succeeded';
      job.result = res;
      return true;
    }

    // The unload's files are written; CMS failed it only on the engine's
    // OBJECT-type warning (unloadObjectTypeWarningClasses).
    const objectTypeClasses = job.type === 'unload' ? unloadObjectTypeWarningClasses(cmsResponse) : null;
    if (objectTypeClasses) {
      job.status = 'succeeded';
      job.result = [];
      addWarnings(job, unloadObjectTypeWarnings(objectTypeClasses));
      return true;
    }

    if (isCmsLongJobFailure(cmsResponse)) {
      job.status = 'failed';
      job.error = {
        message: extractCmsLongJobFailureMessage(cmsResponse),
        cmsStatus: String((cmsResponse as { status?: string }).status ?? ''),
        code: 'REQUEST_FAILED',
        type: '/errors/cms/request_failed',
        ...cmsFieldsFromPayload({ response: cmsResponse }),
      };
      if (getMaintenanceSummary(job)) {
        redactJobError(job, cmsResponse);
        job.result = getMaintenanceResult(job, cmsResponse, false);
      } else if (job.type === 'load') {
        job.result = getLoadResult(cmsResponse, false);
      }
      // The job sends its request without the usual status check, so a database that refused the login is
      // forgotten here, and the job's error says so for the screen that shows the result.
      if (forgetRefusedDbLogin(extractCmsLongJobFailureMessage(cmsResponse), job.userId, job.hostUid, job.dbname)) {
        job.error = { ...job.error, dbname: job.dbname, dbLoginCleared: true };
      }
      return false;
    }

    job.status = 'succeeded';
    job.result = this.mapJobResult(job, cmsResponse);
    return true;
  }

  private mapJobResult(job: CmsJobRecord, cmsResponse: unknown): unknown {
    if (getMaintenanceSummary(job)) {
      return getMaintenanceResult(job, cmsResponse, true);
    }
    if (!cmsResponse || typeof cmsResponse !== 'object') {
      return { success: true };
    }

    const response = cmsResponse as Record<string, unknown>;

    switch (job.type) {
      case 'unload':
        return response.result ?? {};
      case 'load':
        return getLoadResult(response, true);
      case 'compact':
        return response.log
          ? { success: true, log: response.log }
          : { success: true };
      case 'addvol':
        return {
          dbname: response.dbname,
          purpose: response.purpose,
        };
      default:
        return { success: true };
    }
  }

  private cmsResponseFromError(err: unknown): unknown | undefined {
    if (!err || typeof err !== 'object') {
      return undefined;
    }
    const additional = (err as { additionalData?: { response?: unknown } }).additionalData;
    return additional?.response;
  }

  private async executeCmsForJob(uKey: string, job: CmsJobRecord): Promise<unknown> {
    const { userId, hostUid, type, payload } = job;

    // Persisted as soon as CMS returns it, not just held in the poll loop's
    // local variable — otherwise a mid-job failure (e.g. the host token
    // going invalid on a long job) loses it for good, with no way to check
    // what actually happened to that CMS-side task afterward.
    const onUuid = async (uuid: string) => {
      if (job.cmsUuid === uuid) return;
      job.cmsUuid = uuid;
      await this.store.saveJob(uKey, job);
    };

    switch (type) {
      case 'create':
        return this.lifecycleService.createDatabase(
          userId,
          hostUid,
          payload as CreateDatabaseWithConfigRequest,
          onUuid
        );
      case 'unload':
        return this.managementService.unloadDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as UnloadDatabaseRequest,
          onUuid
        );
      case 'load':
        return this.managementService.loadDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as LoadDatabaseRequest,
          onUuid
        );
      case 'optimize':
        return this.managementService.optimizeDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as OptimizeDatabaseRequest,
          onUuid
        );
      case 'check':
        return this.managementService.checkDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as CheckDatabaseRequest,
          onUuid
        );
      case 'compact':
        return this.managementService.compactDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as CompactDatabaseRequest,
          onUuid
        );
      case 'copy':
        return this.managementService.copyDbCmsResponse(
          userId,
          hostUid,
          payload as CopyDbRequest,
          onUuid
        );
      case 'addvol':
        return this.managementService.addVolDbCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as AddVolDbRequest,
          onUuid
        );
      case 'rename':
        return this.managementService.renameDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as RenameDatabaseRequest,
          onUuid
        );
      case 'delete':
        return this.lifecycleService.deleteDatabaseCmsResponse(
          userId,
          hostUid,
          job.dbname,
          payload as DeleteDatabaseRequest,
          onUuid
        );
      case 'backupdb':
        return this.backupService.backupDb(
          userId,
          hostUid,
          job.dbname,
          payload as BackupDbClientRequest,
          onUuid
        );
      case 'restore':
        return this.backupService.restoreDb(
          userId,
          hostUid,
          job.dbname,
          payload as RestoreDbClientRequest,
          onUuid
        );
      default:
        throw new Error(`Unsupported job type: ${type}`);
    }
  }

  private async runJob(uKey: string, jobId: string, operationKey: string): Promise<void> {
    const job = await this.store.getJob(uKey, jobId);
    if (!job) return;

    job.status = 'running';
    job.startedAt = new Date().toISOString();
    await this.store.saveJob(uKey, job);

    try {
      const cmsResponse = await this.executeCmsForJob(uKey, job);
      const succeeded = this.applyCmsOutcome(job, cmsResponse);

      // Before the startinfo lookup below: the rename/copy/delete already
      // happened on CMS, so a failure of that separate lookup must not skip this.
      if (succeeded) {
        await this.followUpAfterSuccess(job);
      }

      if (succeeded && (job.type === 'rename' || job.type === 'copy')) {
        try {
          job.result = await this.managementService.getDatabaseStartInfo(job.userId, job.hostUid);
        } catch (error: unknown) {
          // The rename or copy did happen: a failed list refresh is a warning,
          // not a failed job the user might run again.
          const done = job.type === 'rename' ? 'renamed' : 'copied';
          addWarnings(job, [{
            code: 'DB_LIST_NOT_REFRESHED',
            jobType: job.type,
            message: `The database was ${done}, but the database list could not be refreshed. Refresh the list manually; do not repeat the ${job.type}.`,
          }]);
          this.logger.warn(`Could not refresh database list after ${job.type}: ${String(error)}`);
        }
      }
    } catch (err: unknown) {
      if (job.type === 'create') {
        job.status = 'failed';
        job.error = this.jobError(err, 'Create database failed');
      } else {
        const cmsFromError = this.cmsResponseFromError(err);
        if (cmsFromError && isCmsLongJobFailure(cmsFromError)) {
          this.applyCmsOutcome(job, cmsFromError);
        } else {
          job.status = 'failed';
          job.error = this.jobError(err, 'CMS operation failed');
          if (getMaintenanceSummary(job)) {
            redactJobError(job, cmsFromError);
            job.result = getMaintenanceResult(job, cmsFromError, false);
          }
        }
      }
    } finally {
      job.finishedAt = new Date().toISOString();
      await this.store.saveJob(uKey, job);
      try {
        await this.lockService.withLock(CmsJobService.GLOBAL_OPS_LOCK_FILE, async (lock) => {
          const ops = await this.store.readGlobalOperations();
          if (ops[operationKey]?.jobId === jobId) {
            delete ops[operationKey];
            lock.assertHeld();
            await this.store.writeGlobalOperations(ops);
          }
        });
      } catch (err) {
        // The job itself is finished and saved. Its operation lock entry
        // stays (e.g. the file lock was compromised before the write) and is
        // cleared as stale by the next job on this database.
        this.logger.warn(
          `Job ${jobId}: its operation lock entry was not cleared (${err instanceof Error ? err.message : err}); it is cleared as stale later`
        );
      }
    }
  }

  /**
   * What CMS leaves behind after a successful job, put right. It never fails
   * the job (CMS did the work); what could not be done is added to
   * job.warnings, which the job result shows:
   * - rename: the database's name in cubrid.conf and both names' stored
   *   login (finishRename);
   * - copy: with move=y the source is gone, so the same as a rename; on an
   *   HA host the copy gets ha_mode=off (DatabaseManagementService.finishCopy);
   * - delete: the database's stored login and cubrid.conf entries
   *   (DatabaseLifecycleService.forgetDeletedDatabase).
   */
  private async followUpAfterSuccess(job: CmsJobRecord): Promise<void> {
    if (job.type === 'rename') {
      await this.finishRename(job);
    } else if (job.type === 'copy') {
      addWarnings(job, await this.managementService.finishCopy(job.userId, job.hostUid, job.payload as CopyDbRequest));
    } else if (job.type === 'delete') {
      addWarnings(job, await this.lifecycleService.forgetDeletedDatabase(job.userId, job.hostUid, job.dbname));
    }
  }

  private async finishRename(job: CmsJobRecord): Promise<void> {
    addWarnings(job, await this.managementService.updateAutoStartAfterRename(
      job.userId, job.hostUid, job.dbname, (job.payload as RenameDatabaseRequest).rename
    ));
    await this.clearRenameAliasCaches(job);
  }

  private async clearRenameAliasCaches(job: CmsJobRecord): Promise<void> {
    try {
      const renameTo = (job.payload as RenameDatabaseRequest)?.rename;
      await this.managementService.clearDbAliasCachesAfterRename(
        job.userId,
        job.hostUid,
        job.dbname,
        renameTo
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to clear stale login profile/cache after renaming database ${job.dbname}: ` +
        `${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * A job's error from what it threw. AppError#message is the internal error
   * code (e.g. 'REQUEST_FAILED'), not the human-readable CMS detail — that
   * only exists via toProblemDetails().detail, which failureDetails takes,
   * with the fields a client maps the error by.
   */
  private jobError(err: unknown, fallback: string): CmsJobRecord['error'] {
    const { error: message, ...fields } = failureDetails(err);
    return { ...fields, message: message || fallback };
  }

  async getJob(userId: string, jobId: string): Promise<CmsJobStatusResponse> {
    const record = await this.store.getJob(this.userKey(userId), jobId);
    if (!record || record.userId !== userId) {
      throw new NotFoundException({ message: `Job not found: ${jobId}`, code: 'JOB_NOT_FOUND', jobId });
    }
    return this.toStatusResponse(record);
  }

  async listActiveJobs(userId: string): Promise<CmsJobStatusResponse[]> {
    const jobs = await this.store.listJobsForUser(this.userKey(userId));
    return jobs
      .filter((j) => j.userId === userId && (j.status === 'queued' || j.status === 'running'))
      .map((j) => this.toStatusResponse(j));
  }

  /**
   * Active jobs plus recently-finished ones (bounded by the same retention
   * window `purgeExpiredJobs` enforces), most recent first. Lets a client
   * reconnecting after a while (browser closed, tab reloaded) learn about a
   * job that finished while it was gone — `listActiveJobs` alone only shows
   * jobs still queued/running, so a completed job's result was otherwise
   * unrecoverable even though its record is still sitting on disk.
   */
  async listRecentJobs(userId: string): Promise<CmsJobStatusResponse[]> {
    const jobs = await this.store.listJobsForUser(this.userKey(userId));
    return jobs
      .filter((j) => j.userId === userId)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, CMS_JOB_RECENT_LIST_LIMIT)
      .map((j) => this.toStatusResponse(j));
  }

  private toStatusResponse(record: CmsJobRecord): CmsJobStatusResponse {
    const maintenanceSummary = getMaintenanceSummary(record);
    return {
      jobId: record.jobId,
      type: record.type,
      jobStatus: record.status,
      hostUid: record.hostUid,
      dbname: record.dbname,
      createdAt: record.createdAt,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      maintenanceSummary,
      result: record.result,
      ...(record.warnings?.length ? { warnings: record.warnings } : {}),
      ...(record.warningDetails?.length ? { warningDetails: record.warningDetails } : {}),
      error: maintenanceSummary && record.error
        ? redactedJobError(record, undefined, record.error)
        : record.error,
    };
  }
}

/** A maintenance job's error with the secrets its texts may echo hidden. */
function redactedJobError(job: CmsJobRecord, response: unknown, error: NonNullable<CmsJobRecord['error']>) {
  return {
    ...error,
    message: redactMaintenanceText(job, response, error.message),
    ...(typeof error.cmsNote === 'string' ? { cmsNote: redactMaintenanceText(job, response, error.cmsNote) } : {}),
  };
}

function redactJobError(job: CmsJobRecord, response: unknown): void {
  if (job.error) job.error = redactedJobError(job, response, job.error);
}

/** Appends `warnings` (texts and codes) to the job's, keeping any it already has. */
function addWarnings(job: CmsJobRecord, warnings: Warning[]): void {
  const { warnings: texts, warningDetails } = warningFields(warnings);
  if (!texts || !warningDetails) return;
  job.warnings = [...(job.warnings ?? []), ...texts];
  job.warningDetails = [...(job.warningDetails ?? []), ...warningDetails];
}
