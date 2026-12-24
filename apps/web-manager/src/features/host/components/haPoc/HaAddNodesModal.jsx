import React, { useCallback, useContext, useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';
import { setHaRunLock } from '../../../../infrastructure/haRunLock';
import { ToastContext } from '../../../../infrastructure/context/toastContextValue';
import { closeHaAddNodes, haRunChanged, haRunResumed, minimizeHaAddNodes, openHaAddNodes } from '../../haAddNodesSlice';
import { hostApi } from '../../hostApi';
import HaAddNodesWizard from './HaAddNodesWizard';
import { useHaRunHint } from './useHaRunHint';

// The run going on, kept in this browser so that a reload, the app opened again or another tab finds it: { hostUid, uuid }.
export const HA_RUN_HINT_KEY = 'cwm-ha-add-nodes-run';

/**
 * POC (HA node add): the wizard in a window over the app. While its run goes
 * on the window cannot be closed and requests that change anything, on any
 * host, are refused (haRunLock). It can be put aside meanwhile: the wizard
 * stays mounted (its polling goes on), a bar at the bottom brings it back,
 * and the app can be read. A run kept in this browser (useHaRunHint: opened
 * again, another tab, stopped watching) is locked until CMS says it ended,
 * with a bar to look again; one found going on when the app opens is shown.
 */
export default function HaAddNodesModal() {
  const CM = useCM();
  const dispatch = useDispatch();
  const session = useSelector((state) => state.haAddNodes?.session);
  const running = useSelector((state) => state.haAddNodes?.running);
  const minimized = useSelector((state) => Boolean(state.haAddNodes?.minimized));
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === session?.hostUid));

  const onLive = useCallback((hint) => dispatch(haRunResumed(hint)), [dispatch]);
  // A kept run CMS no longer has: dropped (the lock goes with it), told once.
  const toast = useContext(ToastContext);
  const hosts = useSelector((state) => state.host.hosts);
  const onGone = useCallback(({ hostUid: goneHost }) => {
    const h = (hosts ?? []).find((x) => x.uid === goneHost);
    toast?.warning(CM.haAddSlave.goneToast(h?.alias || h?.address || goneHost));
  }, [toast, hosts, CM]);
  const { pending, checking, failed, remember, recheck } = useHaRunHint({
    key: HA_RUN_HINT_KEY, running, fetchStatus: hostApi.haAddNodesStatus, onLive, onGone,
  });
  const pendingHost = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === pending?.hostUid));

  // The lock follows the store, also while this window is not mounted (another page of the app): it is
  // dropped only when the run ends or the store is cleared (logout, then this mounts again without one).
  // A run kept in this browser and not watched here locks too, until CMS says it ended.
  useEffect(() => { setHaRunLock(running ?? pending); }, [running, pending]);

  // Mounted again while a run goes on (back from another page): its wizard was gone with its polling, so
  // a new one picks the run up again.
  const runAtMount = useRef(running);
  useEffect(() => {
    if (runAtMount.current) dispatch(haRunResumed(runAtMount.current));
  }, [dispatch]);

  const hostUid = session?.hostUid;
  // A run that ended is forgotten; one only no longer watched ({ stillRunning }) stays kept, and locked.
  const onRunChange = useCallback((uuid, { stillRunning = false } = {}) => {
    if (uuid) remember({ hostUid, uuid });
    else if (!stillRunning) remember(null);
    dispatch(haRunChanged(uuid ? { hostUid, uuid } : null));
  }, [dispatch, hostUid, remember]);
  const onClose = useCallback(() => dispatch(closeHaAddNodes()), [dispatch]);

  const W = CM.haAddSlave;
  // A run kept but not watched here: locked, with a way to look again (and show it if it goes on).
  const pendingBar = pending && (
    <div
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-1900 flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13"
      role="status"
      data-testid="ha-add-nodes-pending"
    >
      <span className="text-amber-700 dark:text-amber-300">
        {W.pendingBar(pendingHost?.alias || pendingHost?.address || pending.hostUid)}
        {failed ? ` ${W.pendingUnknown}` : ''}
      </span>
      <Button size="sm" onClick={recheck} disabled={checking} data-testid="ha-add-nodes-pending-check">{W.pendingCheck}</Button>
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
        title={W.tab(hostName)}
        icon="content_copy"
        maxWidth="max-w-5xl"
        showCloseButton={!running}
        footer={running ? <Button variant="secondary" onClick={() => dispatch(minimizeHaAddNodes())}>{W.minimize}</Button> : null}
        testId="ha-add-nodes"
      >
        <HaAddNodesWizard key={`${hostUid}:${session.seq}`} hostUid={hostUid} onRunChange={onRunChange} resumeUuid={session.resumeUuid} />
      </Modal>
      {minimized && (
        <div
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-1900 flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13"
          role="status"
          data-testid="ha-add-nodes-bar"
        >
          <span className="text-amber-700 dark:text-amber-300">{W.runningBar(hostName)}</span>
          <Button size="sm" onClick={() => dispatch(openHaAddNodes(hostUid))}>{W.showRun}</Button>
        </div>
      )}
    </>
  );
}
