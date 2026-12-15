import React, { useCallback, useContext, useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';
import { setHaRunLock } from '../../../../infrastructure/haRunLock';
import { ToastContext } from '../../../../infrastructure/context/toastContextValue';
import { closeHaApplyConfig, haApplyRunChanged, haApplyRunResumed, minimizeHaApplyConfig, openHaApplyConfig } from '../../haApplyConfigSlice';
import { hostApi } from '../../hostApi';
import { useHaRunHint } from '../haPoc/useHaRunHint';
import HaApplyConfigPanel from './HaApplyConfigPanel';

// The run going on, kept in this browser (see useHaRunHint): { hostUid, uuid }.
export const HA_APPLY_HINT_KEY = 'cwm-ha-apply-config-run';

/**
 * POC (HA settings apply): the apply in a window over the app, as the node add's (HaAddNodesModal):
 * while its run goes on the window cannot be closed and changes on any host are refused (haRunLock);
 * it can be put aside (a bar brings it back); a run kept in this browser (useHaRunHint: opened again,
 * another tab, stopped watching) is locked until CMS says it ended, with a bar to look again.
 */
export default function HaApplyConfigModal() {
  const CM = useCM();
  const dispatch = useDispatch();
  const session = useSelector((state) => state.haApplyConfig?.session);
  const running = useSelector((state) => state.haApplyConfig?.running);
  const minimized = useSelector((state) => Boolean(state.haApplyConfig?.minimized));
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === session?.hostUid));

  const onLive = useCallback((hint) => dispatch(haApplyRunResumed(hint)), [dispatch]);
  // A kept run CMS no longer has: dropped (the lock goes with it), told once.
  const toast = useContext(ToastContext);
  const hosts = useSelector((state) => state.host.hosts);
  const onGone = useCallback(({ hostUid: goneHost }) => {
    const h = (hosts ?? []).find((x) => x.uid === goneHost);
    toast?.warning(CM.haAddSlave.goneToast(h?.alias || h?.address || goneHost));
  }, [toast, hosts, CM]);
  const { pending, checking, failed, remember, recheck } = useHaRunHint({
    key: HA_APPLY_HINT_KEY, running, fetchStatus: hostApi.haApplyConfigStatus, onLive, onGone,
  });
  const pendingHost = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === pending?.hostUid));

  useEffect(() => { setHaRunLock(running ?? pending, 'applyConfig'); }, [running, pending]);

  const runAtMount = useRef(running);
  useEffect(() => {
    if (runAtMount.current) dispatch(haApplyRunResumed(runAtMount.current));
  }, [dispatch]);

  const hostUid = session?.hostUid;
  const onRunChange = useCallback((uuid, { stillRunning = false } = {}) => {
    if (uuid) remember({ hostUid, uuid });
    else if (!stillRunning) remember(null);
    dispatch(haApplyRunChanged(uuid ? { hostUid, uuid } : null));
  }, [dispatch, hostUid, remember]);
  const onClose = useCallback(() => dispatch(closeHaApplyConfig()), [dispatch]);

  const A = CM.haApplyConfig;
  const W = CM.haAddSlave;
  // A run kept but not watched here: locked, with a way to look again (and show it if it goes on).
  const pendingBar = pending && (
    <div
      className="fixed bottom-28 left-1/2 -translate-x-1/2 z-1900 flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13"
      role="status"
      data-testid="ha-apply-config-pending"
    >
      <span className="text-amber-700 dark:text-amber-300">
        {W.pendingBar(pendingHost?.alias || pendingHost?.address || pending.hostUid)}
        {failed ? ` ${W.pendingUnknown}` : ''}
      </span>
      <Button size="sm" onClick={recheck} disabled={checking} data-testid="ha-apply-config-pending-check">{W.pendingCheck}</Button>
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
        icon="published_with_changes"
        maxWidth="max-w-5xl"
        showCloseButton={!running}
        footer={running ? <Button variant="secondary" onClick={() => dispatch(minimizeHaApplyConfig())}>{W.minimize}</Button> : null}
        testId="ha-apply-config"
      >
        <HaApplyConfigPanel
          key={`${hostUid}:${session.seq}`}
          hostUid={hostUid}
          saves={session.saves}
          warnings={session.warnings}
          resumeUuid={session.resumeUuid}
          onRunChange={onRunChange}
        />
      </Modal>
      {minimized && (
        <div
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-1900 flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13"
          role="status"
          data-testid="ha-apply-config-bar"
        >
          <span className="text-amber-700 dark:text-amber-300">{A.runningBar(hostName)}</span>
          <Button size="sm" onClick={() => dispatch(openHaApplyConfig({ hostUid }))}>{W.showRun}</Button>
        </div>
      )}
    </>
  );
}
