import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';
import { ToastContext } from '../../../../infrastructure/context/toastContextValue';
import { closeHaAddNodes, haRunChanged, haRunResumed, minimizeHaAddNodes, openHaAddNodes, openHaResult } from '../../haAddNodesSlice';
import { hostApi } from '../../hostApi';
import HaAddNodesWizard from './HaAddNodesWizard';
import { STATE_STYLE, isJobGone, isPlanJob } from './haPocShared';
import { useHaRunHint } from './useHaRunHint';

// The runs going on, kept in this browser so that a reload, the app opened again or another tab finds them:
// { hostUid: uuid }, one per host.
export const HA_RUN_HINT_KEY = 'cwm-ha-add-nodes-run';
// Each host's last ended job, kept in this browser until the user clears it: { [hostUid]: job }, the job as CMS's
// status gave it at its end with the end of its log (nothing of the request: no node login).
export const HA_RESULT_KEY = 'cwm-ha-add-nodes-result';
export const RESULT_LOG_KEPT = 20000;

const readResults = () => {
  try {
    const kept = JSON.parse(localStorage.getItem(HA_RESULT_KEY));
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
  } catch {
    return {};
  }
};

const BAR_PLACE = 'fixed bottom-4 left-1/2 -translate-x-1/2 z-1900';
const BAR = 'flex items-center gap-3 px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-bk-side dark:border-amber-500/40 shadow-lg text-13';

/**
 * POC (HA node add): the wizard in a window over the app. While its run goes
 * on, or its start is on its way, the window cannot be closed. It can be put aside meanwhile: the wizard
 * stays mounted (its polling goes on) and a bar at the bottom, which says the
 * run goes on on its host, brings it back. A run kept in this browser
 * (useHaRunHint: opened again, another tab, stopped watching) has a bar that
 * says it may still run, to look again, until CMS says it ended; one found
 * going on when the app opens is shown. A job's end is kept in this browser,
 * the last one per host, and told by a bar that shows it again as its result,
 * until the user clears it (shown while no window is open and no run is told).
 */
export default function HaAddNodesModal() {
  const CM = useCM();
  const dispatch = useDispatch();
  const session = useSelector((state) => state.haAddNodes?.session);
  const running = useSelector((state) => state.haAddNodes?.running);
  const minimized = useSelector((state) => Boolean(state.haAddNodes?.minimized));
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === session?.hostUid));

  const onLive = useCallback((hint) => dispatch(haRunResumed(hint)), [dispatch]);
  // A kept run CMS no longer has: dropped, told once.
  const toast = useContext(ToastContext);
  const hosts = useSelector((state) => state.host.hosts);
  const onGone = useCallback(({ hostUid: goneHost }) => {
    const h = (hosts ?? []).find((x) => x.uid === goneHost);
    toast?.warning(CM.haAddSlave.goneToast(h?.alias || h?.address || goneHost));
  }, [toast, hosts, CM]);
  const [results, setResults] = useState(readResults);
  // A host's job as it ended (kept over the one before), or null to clear it. One CMS no longer has is not a result,
  // nor is a plan.
  const keepResult = useCallback((uid, job) => {
    if (job && (isJobGone(job) || isPlanJob(job))) return;
    const next = { ...readResults() };
    delete next[uid];
    if (job) {
      next[uid] = { ...job, log: String(job.log ?? '').slice(-RESULT_LOG_KEPT) };
      delete next[uid].output;
    }
    try {
      localStorage.setItem(HA_RESULT_KEY, JSON.stringify(next));
    } catch { /* storage unusable or full: shown until this page goes */ }
    setResults(next);
  }, []);
  const { pending, checking, failed, remember, recheck } = useHaRunHint({
    key: HA_RUN_HINT_KEY, running, fetchStatus: hostApi.haAddNodesStatus, onLive, onGone, onEnded: keepResult,
  });
  const pendingHost = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === pending?.hostUid));

  // Mounted again while a run goes on (back from another page): its wizard was gone with its polling, so
  // a new one picks the run up again.
  const runAtMount = useRef(running);
  useEffect(() => {
    if (runAtMount.current) dispatch(haRunResumed(runAtMount.current));
  }, [dispatch]);

  const hostUid = session?.hostUid;
  // A run that ended is forgotten; one only no longer watched ({ stillRunning }) stays kept.
  const onRunChange = useCallback((uuid, { stillRunning = false, ended } = {}) => {
    if (uuid) remember(hostUid, uuid);
    else if (!stillRunning) remember(hostUid, null);
    if (ended) keepResult(hostUid, ended);
    dispatch(haRunChanged(uuid ? { hostUid, uuid } : null));
  }, [dispatch, hostUid, remember, keepResult]);
  // A run's start on its way (asked, its answer not here yet): the window stays, as during the run.
  const [startingRun, setStartingRun] = useState(false);
  const onClose = useCallback(() => {
    if (!startingRun) dispatch(closeHaAddNodes());
  }, [dispatch, startingRun]);

  const W = CM.haAddSlave;
  // The window's button row: the wizard puts its buttons there.
  const [buttonRow, setButtonRow] = useState(null);
  // A run kept but not watched here: said so, with a way to look again (and show it if it goes on).
  const pendingBar = pending && (
    <div className={`${BAR_PLACE} ${BAR}`} role="status" data-testid="ha-add-nodes-pending">
      <span className="text-amber-700 dark:text-amber-300">
        {W.pendingBar(pendingHost?.alias || pendingHost?.address || pending.hostUid)}
        {failed ? ` ${W.pendingUnknown}` : ''}
      </span>
      <Button size="sm" onClick={recheck} disabled={checking} data-testid="ha-add-nodes-pending-check">{W.pendingCheck}</Button>
    </div>
  );
  // Each host's last ended job (the hosts of this user only), while nothing else is shown.
  const resultBars = !session && !pending && !running
    ? (hosts ?? []).filter((h) => results[h.uid]).map((h) => (
      <div key={h.uid} className={BAR} role="status" data-testid={`ha-add-nodes-result-${h.uid}`}>
        <span className="text-amber-700 dark:text-amber-300">
          {W.lastResultBar(h.alias || h.address || h.uid)} <span className={STATE_STYLE[results[h.uid].job_status] ?? ''}>{results[h.uid].job_status}</span>
        </span>
        <Button size="sm" onClick={() => dispatch(openHaResult(h.uid))} data-testid={`ha-add-nodes-result-${h.uid}-show`}>{W.showRun}</Button>
        <Button size="sm" variant="secondary" onClick={() => keepResult(h.uid, null)} data-testid={`ha-add-nodes-result-${h.uid}-clear`}>{CM.ok}</Button>
      </div>
    ))
    : [];
  if (!session) {
    return pendingBar || (resultBars.length > 0 ? <div className={`${BAR_PLACE} flex flex-col items-center gap-2`}>{resultBars}</div> : null);
  }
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
        maxWidth="max-w-6xl"
        showCloseButton={!running && !startingRun}
        footer={(
          <>
            <div ref={setButtonRow} className="contents" data-testid="ha-add-nodes-buttons" />
            {running && <Button variant="secondary" onClick={() => dispatch(minimizeHaAddNodes())}>{W.minimize}</Button>}
          </>
        )}
        testId="ha-add-nodes"
      >
        <HaAddNodesWizard
          key={`${hostUid}:${session.seq}`}
          hostUid={hostUid}
          onRunChange={onRunChange}
          onStartingRun={setStartingRun}
          resumeUuid={session.resumeUuid}
          savedJob={session.saved ? results[hostUid] : undefined}
          buttonRow={buttonRow}
        />
      </Modal>
      {minimized && (
        <div className={`${BAR_PLACE} ${BAR}`} role="status" data-testid="ha-add-nodes-bar">
          <span className="text-amber-700 dark:text-amber-300">{W.runningBar(hostName)}</span>
          <Button size="sm" onClick={() => dispatch(openHaAddNodes(hostUid))}>{W.showRun}</Button>
        </div>
      )}
    </>
  );
}
