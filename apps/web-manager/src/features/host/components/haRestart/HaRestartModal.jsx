import React, { useCallback, useContext, useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';
import { setHaRunLock } from '../../../../infrastructure/haRunLock';
import { ToastContext } from '../../../../infrastructure/context/toastContextValue';
import { closeHaRestart, haRestartRunChanged, haRestartRunResumed, minimizeHaRestart, openHaRestart } from '../../haRestartSlice';
import { hostApi } from '../../hostApi';
import { useHaRunHint } from '../haPoc/useHaRunHint';
import HaRestartPanel from './HaRestartPanel';

// The run going on, kept in this browser (see useHaRunHint): { hostUid, uuid }.
export const HA_RESTART_HINT_KEY = 'cwm-ha-restart-run';

/**
 * POC (HA group restart): the restart in a window over the app, as the node add's (HaAddNodesModal):
 * while its run goes on the window cannot be closed and changes on any host are refused (haRunLock);
 * it can be put aside (a bar brings it back); a run kept in this browser (useHaRunHint: opened again,
 * another tab, stopped watching) is locked until CMS says it ended, with a bar to look again.
 */
export default function HaRestartModal() {
  const CM = useCM();
  const dispatch = useDispatch();
  const session = useSelector((state) => state.haRestart?.session);
  const running = useSelector((state) => state.haRestart?.running);
  const minimized = useSelector((state) => Boolean(state.haRestart?.minimized));
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === session?.hostUid));

  const onLive = useCallback((hint) => dispatch(haRestartRunResumed(hint)), [dispatch]);
  // A kept run CMS no longer has: dropped (the lock goes with it), told once.
  const toast = useContext(ToastContext);
  const hosts = useSelector((state) => state.host.hosts);
  const onGone = useCallback(({ hostUid: goneHost }) => {
    const h = (hosts ?? []).find((x) => x.uid === goneHost);
    toast?.warning(CM.haAddSlave.goneToast(h?.alias || h?.address || goneHost));
  }, [toast, hosts, CM]);
  const { pending, checking, failed, remember, recheck } = useHaRunHint({
    key: HA_RESTART_HINT_KEY, running, fetchStatus: hostApi.haRestartStatus, onLive, onGone,
  });
  const pendingHost = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === pending?.hostUid));

  useEffect(() => { setHaRunLock(running ?? pending, 'restart'); }, [running, pending]);

  const runAtMount = useRef(running);
  useEffect(() => {
    if (runAtMount.current) dispatch(haRestartRunResumed(runAtMount.current));
  }, [dispatch]);

  const hostUid = session?.hostUid;
  const onRunChange = useCallback((uuid, { stillRunning = false } = {}) => {
    if (uuid) remember({ hostUid, uuid });
    else if (!stillRunning) remember(null);
    dispatch(haRestartRunChanged(uuid ? { hostUid, uuid } : null));
  }, [dispatch, hostUid, remember]);
  const onClose = useCallback(() => dispatch(closeHaRestart()), [dispatch]);

  const A = CM.haRestart;
  const W = CM.haAddSlave;
  // A run kept but not watched here: locked, with a way to look again (and show it if it goes on).
  const pendingBar = pending && (
    <div
      className="fixed bottom-28 left-1/2 -translate-x-1/2 z-1900 flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13"
      role="status"
      data-testid="ha-restart-pending"
    >
      <span className="text-amber-700 dark:text-amber-300">
        {W.pendingBar(pendingHost?.alias || pendingHost?.address || pending.hostUid)}
        {failed ? ` ${W.pendingUnknown}` : ''}
      </span>
      <Button size="sm" onClick={recheck} disabled={checking} data-testid="ha-restart-pending-check">{W.pendingCheck}</Button>
    </div>
  );
  if (!session) return pendingBar || null;
  const hostName = host?.alias || host?.address || hostUid;
  return (
    <>
      {pendingBar}
      <Modal
        isOpen
        hidden={minimized}
        onClose={onClose}
        title={A.title(hostName)}
        icon="restart_alt"
        maxWidth="max-w-5xl"
        showCloseButton={!running}
        footer={running ? <Button variant="secondary" onClick={() => dispatch(minimizeHaRestart())}>{W.minimize}</Button> : null}
        testId="ha-restart"
      >
        <HaRestartPanel
          key={`${hostUid}:${session.seq}`}
          hostUid={hostUid}
          resumeUuid={session.resumeUuid}
          onRunChange={onRunChange}
        />
      </Modal>
      {minimized && (
        <div
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-1900 flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13"
          role="status"
          data-testid="ha-restart-bar"
        >
          <span className="text-amber-700 dark:text-amber-300">{A.runningBar(hostName)}</span>
          <Button size="sm" onClick={() => dispatch(openHaRestart({ hostUid }))}>{W.showRun}</Button>
        </div>
      )}
    </>
  );
}
