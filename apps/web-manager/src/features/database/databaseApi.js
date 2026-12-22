import apiClient, { appSessionKey } from '../../api/apiClient';
import { createSharedReads, createSingleFlight } from '../../infrastructure/utils/singleFlight';

const volumeReads = createSingleFlight();
const startInfoReads = createSharedReads();

// Database start/stop answers only when the database is up or down — an HA
// start alone waits 10 s, a large database can take minutes to recover, and
// Start/Stop All and service start/stop wait for every database — so the
// default 60 s timeout would report a failure while the server is still
// working (and holding the database against a retry).
const BULK_DATABASE_ACTION_TIMEOUT_MS = 30 * 60 * 1000;

export const databaseApi = {
  getStartInfo: (hostUid) => {
    return apiClient.get(`/${hostUid}/database/start-info`);
  },
  // Shares the request with other start-info reads of the host; resolves to
  // `{ ok, value|error, seq }` (see createSharedReads).
  readStartInfo: (hostUid, { fresh = false } = {}) => {
    const url = `/${hostUid}/database/start-info`;
    // Do not share a response across login sessions.
    const key = JSON.stringify([appSessionKey(), url]);
    return startInfoReads(key, () => apiClient.get(url), { fresh });
  },
  startDatabase: (hostUid, dbname) => {
    return apiClient.post(`/${hostUid}/database/start/${encodeURIComponent(dbname)}`, {}, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  stopDatabase: (hostUid, dbname) => {
    return apiClient.post(`/${hostUid}/database/stop/${encodeURIComponent(dbname)}`, {}, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  startAllDatabases: (hostUid, dbnames) => {
    return apiClient.post(`/${hostUid}/database/start-all`, { dbnames }, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  stopAllDatabases: (hostUid, dbnames) => {
    return apiClient.post(`/${hostUid}/database/stop-all`, { dbnames }, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  // Start/stop/restart exactly these databases (multi-select).
  runSelectedDatabasesAction: (hostUid, action, dbnames) => {
    return apiClient.post(`/${hostUid}/database/bulk`, { action, dbnames }, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  startWholeService: (hostUid) => {
    return apiClient.post(`/${hostUid}/database/service/start`, {}, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  stopWholeService: (hostUid) => {
    return apiClient.post(`/${hostUid}/database/service/stop`, {}, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  // HA on this one node: heartbeat stop, wait, start (Master only with the failover agreed).
  restartHaNode: (hostUid, agreeMasterFailover) => {
    return apiClient.post(`/${hostUid}/database/ha-node/restart`, { agreeMasterFailover }, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  restartWholeService: (hostUid) => {
    return apiClient.post(`/${hostUid}/database/service/restart`, {}, { timeout: BULK_DATABASE_ACTION_TIMEOUT_MS });
  },
  getVolumeInfo: (hostUid, dbname) => {
    const url = `/${hostUid}/database/volume-info/${encodeURIComponent(dbname)}`;
    // Do not share a response across login sessions.
    const key = JSON.stringify([appSessionKey(), url]);
    return volumeReads(key, () => apiClient.get(url));
  },
  getClassInfo: (hostUid, dbname, dbstatus) => {
    return apiClient.post(`/${hostUid}/database/class-info/${dbname}`, { dbstatus });
  },
  unloadDatabase: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/unload/${dbname}`, payload);
  },
  getUnloadInfo: (hostUid) => {
    return apiClient.get(`/${hostUid}/database/unload-info`);
  },
  loadDatabase: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/load/${dbname}`, payload);
  },
  checkDatabase: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/check/${dbname}`, payload);
  },
  compactDatabase: (hostUid, dbname, payload) =>
    apiClient.post(`/${hostUid}/database/compact/${dbname}`, payload),
  optimizeDatabase: (hostUid, dbname, payload) =>
    apiClient.post(`/${hostUid}/database/optimize/${encodeURIComponent(dbname)}`, payload),

  // { summary: true } returns locks grouped per transaction, table and mode
  // instead of the raw lock table (one entry per locked row).
  getLockInfo: (hostUid, dbname, body = {}) =>
    apiClient.post(`/${hostUid}/database/lock/${encodeURIComponent(dbname)}`, body),

  getTransactionInfo: (hostUid, dbname, payload) =>
    apiClient.post(`/${hostUid}/database/transaction-info/${encodeURIComponent(dbname)}`, payload),

  killTransaction: (hostUid, dbname, payload) =>
    apiClient.post(`/${hostUid}/database/kill-transaction/${encodeURIComponent(dbname)}`, payload),

  setAutoStart: (hostUid, payload) => {
    return apiClient.post(`/${hostUid}/database/auto-start/set`, payload);
  },

  removeAutoStart: (hostUid, payload) => {
    return apiClient.post(`/${hostUid}/database/auto-start/remove`, payload);
  },

  loginDatabase: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/users/login/${encodeURIComponent(dbname)}`, payload);
  },
  loginDatabaseWithProfile: (hostUid, dbname) => {
    return apiClient.post(`/${hostUid}/database/users/login-with-profile/${encodeURIComponent(dbname)}`, {});
  },
  logoutDatabase: (hostUid, dbname) => {
    return apiClient.post(`/${hostUid}/database/users/logout/${encodeURIComponent(dbname)}`, {});
  },
  registerDatabase: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/register/${encodeURIComponent(dbname)}`, payload);
  },
  deleteDatabaseProfile: (hostUid, dbname) => {
    return apiClient.delete(`/${hostUid}/database/register/${encodeURIComponent(dbname)}`);
  },
  addBackupSchedule: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/backup-schedule/${dbname}`, payload);
  },
  editBackupSchedule: (hostUid, dbname, payload) => {
    return apiClient.put(`/${hostUid}/database/backup-schedule/${dbname}`, payload);
  },
  getBackupSchedule: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/database/backup-schedule/${dbname}`);
  },
  deleteBackupSchedule: (hostUid, dbname, payload) => {
    return apiClient.delete(`/${hostUid}/database/backup-schedule/${dbname}`, { data: payload });
  },
  renameDatabase: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/rename/${encodeURIComponent(dbname)}`, payload);
  },
  getAddVolStatus: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/database/add-vol-status/${encodeURIComponent(dbname)}`);
  },
  addVolume: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/add-vol/${encodeURIComponent(dbname)}`, payload);
  },
  getAutoBackupLog: (hostUid) => {
    return apiClient.post(`/${hostUid}/database/auto-backup-db-err-log`, {});
  },
  getQueryPlan: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/database/auto-exec-query/${encodeURIComponent(dbname)}`);
  },
  setAutoExecQuery: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/auto-exec-query/${encodeURIComponent(dbname)}`, payload);
  },
  appendAutoExecQueryPlan: (hostUid, dbname, plan) => {
    return apiClient.post(`/${hostUid}/database/auto-exec-query/${encodeURIComponent(dbname)}/append`, { plan });
  },
  updateAutoExecQueryPlan: (hostUid, dbname, plan) => {
    return apiClient.post(`/${hostUid}/database/auto-exec-query/${encodeURIComponent(dbname)}/update`, { plan });
  },
  removeAutoExecQueryPlan: (hostUid, dbname, queryId) => {
    return apiClient.post(`/${hostUid}/database/auto-exec-query/${encodeURIComponent(dbname)}/remove`, { query_id: queryId });
  },
  getQueryPlanLog: (hostUid) => {
    return apiClient.post(`/${hostUid}/database/auto-exec-query-err-log`, {});
  },
  getStatDump: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/cms-config/stat-dump/${encodeURIComponent(dbname)}`);
  },
  // statdump counters only advance while a watcher is attached (see statdumpWatcher.js).
  startStatDumpWatcher: (hostUid, dbname) =>
    apiClient.post(`/${hostUid}/cms-config/stat-dump/${encodeURIComponent(dbname)}/watcher/start`, {}),
  // keepalive: sent while the page is closing (pagehide), so it must outlive it.
  stopStatDumpWatcher: (hostUid, dbname, { keepalive = false } = {}) =>
    apiClient.post(
      `/${hostUid}/cms-config/stat-dump/${encodeURIComponent(dbname)}/watcher/stop`,
      {},
      keepalive ? { adapter: 'fetch', fetchOptions: { keepalive: true } } : undefined
    ),
  getParamDump: (hostUid, dbname, both = 'n') => {
    return apiClient.get(`/${hostUid}/cms-config/param-dump/${encodeURIComponent(dbname)}?both=${both}`);
  },
  getPlanDump: (hostUid, dbname, plandrop = 'n') => {
    return apiClient.get(`/${hostUid}/cms-config/plan-dump/${encodeURIComponent(dbname)}?plandrop=${plandrop}`);
  },
  getAutoVolumeConfig: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/database/auto-add-vol/${encodeURIComponent(dbname)}`);
  },
  setAutoVolumeConfig: (hostUid, dbname, payload) => {
    return apiClient.post(`/${hostUid}/database/auto-add-vol/${encodeURIComponent(dbname)}`, payload);
  },
  getAutoVolumeLog: (hostUid) => {
    return apiClient.get(`/${hostUid}/database/auto-add-vol-log`, {});
  },
  copyDatabase: (hostUid, payload) => {
    return apiClient.post(`/${hostUid}/database/copy`, payload);
  },
  createDatabase: (hostUid, payload) => {
    return apiClient.post(`/${hostUid}/database/create`, payload);
  },
  getCreateInfo: (hostUid) => {
    return apiClient.get(`/${hostUid}/database/create-info`);
  },
  getBackupDbInfo: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/database/backup-db-info/${encodeURIComponent(dbname)}`);
  },
  getBackupList: (hostUid, dbname) => {
    return apiClient.get(`/${hostUid}/database/backup-db-list/${encodeURIComponent(dbname)}`);
  },
};
