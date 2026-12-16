import { useEffect } from 'react';
import { useSelector } from 'react-redux';
import { acquireStatdumpWatcher, restartFrozenStatdumpWatcher, setStatdumpWatcherPaused } from './statdumpWatcher';
import { dbKey } from './dbKey';
import { isDatabaseStopped } from './dbStopped';
import { useAnyModalOpen } from '../../infrastructure/hooks/useAnyModalOpen';
import { useLatestRef } from '../../infrastructure/hooks/useLatestRef';

/**
 * Keeps a statdump watcher attached to host+db while the calling dashboard
 * is mounted (DB dashboard tabs stay mounted while hidden, so this spans the
 * tab's lifetime), and restarts it when the performance counters stopped
 * moving. See statdumpWatcher.js.
 *
 * Only while the database is logged in: the watcher is a per-db request the
 * server refuses without a DB login, so a logout (or an expired login)
 * releases it, as does a stop of the database: a start after the database
 * starts again attaches a new watcher. Its periodic start pauses as the dashboard's own polling
 * does: while the host waits in the reconnect window, and while a modal
 * covers the screen.
 *
 * @param {object|undefined} perfSample the dashboard entry's statdump sample
 */
export function useStatdumpWatcher(hostUid, dbname, perfSample) {
  const isAuthorized = useSelector((state) => Boolean(hostUid) && state.host.authorizedHosts.includes(hostUid));
  const isLoggedIn = useSelector((state) => Boolean(hostUid && dbname) && state.database.loggedInDatabases.includes(dbKey(hostUid, dbname)));
  const isStopped = useSelector((state) => isDatabaseStopped(state, hostUid, dbname));
  const isPendingReconnect = useSelector((state) => Boolean(hostUid) && (state.host.reconnectQueue ?? []).includes(hostUid));
  const anyModalOpen = useAnyModalOpen();
  const canWatch = isAuthorized && isLoggedIn && !isStopped;
  const paused = isPendingReconnect || anyModalOpen;
  // Read at acquire time only; later changes go through the effect below.
  const pausedRef = useLatestRef(paused);

  useEffect(() => {
    if (!canWatch) return undefined;
    return acquireStatdumpWatcher(hostUid, dbname, undefined, { paused: pausedRef.current });
  }, [canWatch, hostUid, dbname, pausedRef]);

  useEffect(() => {
    if (!canWatch) return;
    setStatdumpWatcherPaused(hostUid, dbname, paused);
  }, [canWatch, hostUid, dbname, paused]);

  const sampleTime = perfSample?.time;
  const unchangedSince = perfSample?.unchangedSince;
  useEffect(() => {
    if (!canWatch || !sampleTime) return;
    restartFrozenStatdumpWatcher(hostUid, dbname, unchangedSince, sampleTime);
  }, [canWatch, hostUid, dbname, sampleTime, unchangedSince]);
}
