// POC (HA node add, HA settings apply): while a run goes on, the app may read but not change
// anything on any host (the run restarts servers and rewrites HA settings on
// nodes the app cannot map to its hosts). apiClient refuses the requests that
// change something; reads go through. Most reads are GET; the few POST reads
// are listed here, so a request not listed is refused (a new route is
// refused until it is added here).

import { CM as CM_EN } from '../constants/cmLabels';
import { CM_KO } from '../constants/cmLabels.ko';

// The running job of each kind (addNodes, applyConfig): { hostUid, uuid } or none. Both restart servers, so
// either one locks; each window sets and clears only its own.
const locks = {};
const active = () => Object.values(locks).filter(Boolean);

/** The problem type of a request refused here (apiClient sets it on the error). */
export const HA_RUN_LOCKED_TYPE = '/errors/ha/job_running';
const LOCKED_TEXTS = new Set([CM_EN.haAddSlave.runLocked, CM_KO.haAddSlave.runLocked]);

/**
 * Whether an error (as a screen holds it: the error, its answer, or only its text, in either language)
 * is a change refused while a run goes on, so that a failure window can say why at once.
 */
export const isHaRunLockedError = (error) => {
  if (!error) return false;
  if (typeof error === 'string') return LOCKED_TEXTS.has(error);
  return Boolean(error.__haRunLock)
    || error.type === HA_RUN_LOCKED_TYPE
    || error.response?.data?.type === HA_RUN_LOCKED_TYPE
    || LOCKED_TEXTS.has(error.message);
};

export const setHaRunLock = (running, kind = 'addNodes') => {
  locks[kind] = running ? { hostUid: running.hostUid, uuid: running.uuid } : null;
};

/** A run that goes on (the first one when both kinds do), or null. */
export const haRunLock = () => active()[0] ?? null;

const HOST = '[^/]+';
const ALLOWED_WHILE_RUNNING = [
  // The app's own session and settings.
  /^auth\//,
  /^user\/preferences$/,
  /^cms-auth\/test$/,
  // A host's login again (reconnect), with its saved settings or changed ones, and its logout (the app's own session).
  new RegExp(`^${HOST}/cms-auth/(login|connect|test|disconnect)$`),
  // Database login and logout (the app's session only).
  new RegExp(`^${HOST}/database/users/(login|login-with-profile|logout)/${HOST}$`),
  new RegExp(`^${HOST}/database/users/verify$`),
  // Reads sent as POST.
  new RegExp(`^${HOST}/database/(class-info|lock|transaction-info)/${HOST}$`),
  new RegExp(`^${HOST}/database/(auto-backup-db-err-log|auto-exec-query-err-log)$`),
  new RegExp(`^${HOST}/broker/status/bulk$`),
  new RegExp(`^${HOST}/log/(view|snapshot)$`),
  new RegExp(`^${HOST}/file/checkfile$`),
  new RegExp(`^${HOST}/ha/heartbeat-list$`),
  new RegExp(`^${HOST}/cms-config/stat-dump/${HOST}/watcher/(start|stop)$`),
  // Reading runs (not a second start).
  new RegExp(`^${HOST}/ha/add-nodes/(check-connection|jobs|held|status)$`),
  new RegExp(`^${HOST}/ha/apply-config/(jobs|status)$`),
];

// What the run itself may do to its own job (on its host, with its uuid): stop it, undo it, clean up after it, let go of its lock.
const RUN_OWN = /^([^/]+)\/ha\/(?:add-nodes|apply-config)\/(cancel|rollback|cleanup|force-unlock)$/;

const pathOf = (url) => (url || '')
  .replace(/^https?:\/\/[^/]+/i, '')
  .split(/[?#]/)[0]
  .replace(/^\/+/, '')
  .replace(/^api\//i, '');

const uuidOf = (data) => {
  if (data && typeof data === 'object') return data.uuid;
  try {
    return JSON.parse(data)?.uuid;
  } catch {
    return undefined;
  }
};

/**
 * Whether this request may go out while `running` ({ hostUid, uuid }; by default each run that goes on)
 * goes on: reads, the listed POSTs, and the run's own cancel, undo and cleanup.
 */
export const allowedWhileRunning = (method, url, data, running) => {
  const m = (method || 'get').toLowerCase();
  if (m === 'get' || m === 'head' || m === 'options') return true;
  const path = pathOf(url);
  const own = RUN_OWN.exec(path);
  if (own) {
    const runs = running === undefined ? active() : [running].filter(Boolean);
    return runs.some((r) => decodeURIComponent(own[1]) === r.hostUid && uuidOf(data) === r.uuid);
  }
  return ALLOWED_WHILE_RUNNING.some((re) => re.test(path));
};
