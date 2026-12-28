import React, { useEffect, useRef, useState } from 'react';
import { hostApi } from '../../hostApi';
import { monitoringApi } from '../../../server/monitoringApi';
import { extractHaHeartbeatNodes } from '../../haPeerUtils';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { Steps } from '../../../../components/ds/layout/Steps';
import { useCM } from '../../../../constants/useCM';
import { useLatestRef } from '../../../../infrastructure/hooks/useLatestRef';
import SshTargetCard from '../haPoc/SshTargetCard';
import BulkSshTools from '../haPoc/BulkSshTools';
import SshProblem, { NodeLoginFailure } from '../haPoc/SshProblem';
import HaJobProgress from '../haPoc/HaJobProgress';
import { useHaJobPolling } from '../haPoc/useHaJobPolling';
import { LATE_LOOKUP_MS, LATE_LOOKUP_STEP_MS, NOT_WATCHED, causeOnlyText, errorText, findRecentEnded, isAnswerLate, lateStartedJob, isJobGone, isJobLive, isSshConfirmed, isUnfinishedJob, jobNotes, unfinishedFromHeld, newSshNode, nodeIpOk } from '../haPoc/haPocShared';
import UnfinishedJobs from '../haPoc/UnfinishedJobs';
import BusyOwner from '../haPoc/BusyOwner';
import { useHaJobOpener } from '../haPoc/haJobOpener';
import { buildAddNodesRequest } from '../haPoc/addNodesRequest';
import DiffTable from '../haPoc/DiffTable';
import RestartChecks from './RestartChecks';
import { checkRowsOf } from './planCheckRows';
import RestartAgreements from './RestartAgreements';

// POC (HA group restart, CMS ha_task job restart): the logins of the other nodes, the check of every node
// (the plan changes nothing), the agreements, and the progress with the replication check. Every node stops,
// then the old Master starts first; what the settings files hold is the user's: the restart only reads them.
// A wizard: the logins, the check with the agreements, progress, result. Once a run is shown, its state picks
// the step: progress while it (or its undo) goes on, the result once it ends, where the progress can be looked
// at again. The steps before it are not gone back to.

const STEP_LOGINS = 0;
const STEP_CHECK = 1;
const STEP_PROGRESS = 2;
const STEP_RESULT = 3;

const FULL_RESTART = 'confirm_full_restart';
const LOCK_KEYS = ['clear_stale_locks', 'take_over_lost_owner'];
const RESTART_API = { status: hostApi.haRestartStatus, cancel: hostApi.haRestartCancel, rollback: hostApi.haRestartRollback, forceUnlock: hostApi.haRestartForceUnlock, forceUnlockLine: hostApi.haRestartForceUnlockLine };
// How many of this host's latest restart runs are looked at for one still going or to undo.
const RESUME_LOOKUP = 5;
// registryError: the run started but this server could not keep it (the API server's registry_error).
const newJob = (res) => ({ uuid: res?.uuid, job_status: res?.job_status ?? 'running', steps: [], log: '', offset: 0, registryError: res?.registry_error || null });
const roleOf = (state) => {
  const s = (state || '').trim().toLowerCase();
  return s === 'replica' || s === 'master' ? s : 'slave';
};

/**
 * `onRunChange(uuid | null, { stillRunning }?)`: its run goes on or ended (changes are refused meanwhile).
 * `resumeUuid`: a run found going on when the app opened, shown at once.
 */
export default function HaRestartPanel({ hostUid, onRunChange, resumeUuid }) {
  const CM = useCM();
  const A = CM.haRestart;
  const W = CM.haAddSlave;
  const L = CM.haSlavePoc;
  const [step, setStep] = useState(STEP_LOGINS);
  const [ha, setHa] = useState({ done: false, self: '', selfRole: 'slave', nodes: [], error: null });
  const [peers, setPeers] = useState([]);
  const [planJob, setPlanJob] = useState(null);
  const [runJob, setRunJob] = useState(null);
  const [agreed, setAgreed] = useState([]);
  // On a failure or cancel the run starts again the nodes it stopped (off by default); kept across checks.
  const [autoRollback, setAutoRollback] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  // A run whose start answer came late: looked for in CMS's list of HA jobs ({ action }).
  const [startLate, setStartLate] = useState(null);
  const [loginFailure, setLoginFailure] = useState(null);
  // A start refused because another job holds the group: that job, to open.
  const [busy, setBusy] = useState(null);
  // A start CMS refused for a cause on this server (its job scripts, its job folder): { error, message, error_action }.
  const [startRefused, setStartRefused] = useState(null);
  // This host's restart runs still going on or waiting for an undo: { record, status }.
  const [unfinished, setUnfinished] = useState([]);
  // This host's restart runs that ended unwell without holding the lock in the last day (forced off, undone with
  // warnings): CMS no longer lists them, so their result is offered here.
  const [recentEnded, setRecentEnded] = useState([]);
  // The HA group lock on this host held by a job of another node.
  const [groupLock, setGroupLock] = useState(null);
  // Runs of this host's restart records CMS no longer has, found by the list (told once: their records are marked so).
  const [goneDropped, setGoneDropped] = useState(0);
  // CMS could not give its list of held jobs (its jobs folder unreadable): its words, not an empty list.
  const [heldError, setHeldError] = useState(null);
  // NCA's records of this host's runs could not be read (shown, not taken as none).
  const [recordsError, setRecordsError] = useState(null);
  const opener = useHaJobOpener();
  // A run opened again after the browser closed: its nodes' logins from this host's list, no password.
  const [resumed, setResumed] = useState(null);
  useHaJobPolling(hostUid, planJob, setPlanJob, RESTART_API.status);

  // The window learns when the run (or its undo) goes on and ends, as the node add's does.
  const runLiveUuid = isJobLive(runJob) ? runJob.uuid : null;
  const notWatched = runJob?.job_status === NOT_WATCHED;
  // An ended run is shown as its result; its progress (steps, log) can be looked at again, until its state changes
  // (an undo started, its end told again otherwise). One no longer watched has not ended (CMS may still run it):
  // it stays on its progress.
  const endKey = runJob && !runLiveUuid && !notWatched ? `${runJob.uuid}|${runJob.action ?? ''}|${runJob.job_status ?? ''}` : null;
  const [progressViewOf, setProgressViewOf] = useState(null);
  // Going on again (an undo): its next end is shown as a result, also when it ends as the last one did.
  if (runLiveUuid && progressViewOf !== null) setProgressViewOf(null);
  const shownStep = !runJob ? step
    : !endKey || progressViewOf === endKey ? STEP_PROGRESS : STEP_RESULT;
  const reportedRun = useRef(null);
  useEffect(() => {
    if (runLiveUuid === reportedRun.current) return;
    reportedRun.current = runLiveUuid;
    onRunChange?.(runLiveUuid, !runLiveUuid && notWatched ? { stillRunning: true } : undefined);
  }, [runLiveUuid, notWatched, onRunChange]);

  useEffect(() => {
    if (!resumeUuid) return undefined;
    let cancelled = false;
    const show = (status, record) => {
      reportedRun.current = resumeUuid;
      setResumed(record ?? { uuid: resumeUuid, newNodes: [], existingNodes: [] });
      setRunJob({ job_status: 'running', ...status, uuid: resumeUuid, steps: Array.isArray(status?.steps) ? status.steps : [], log: '', offset: 0 });
    };
    Promise.all([
      hostApi.haRestartStatus(hostUid, resumeUuid, Number.MAX_SAFE_INTEGER),
      hostApi.haRestartJobs(hostUid).catch((err) => {
        if (!cancelled) setRecordsError(errorText(err));
        return [];
      }),
    ])
      .then(([status, records]) => {
        if (cancelled) return;
        // CMS no longer has it: shown ended (its note), and told ended (never live here).
        if (isJobGone(status)) {
          show(status, (Array.isArray(records) ? records : []).find((r) => r?.uuid === resumeUuid));
          reportedRun.current = null;
          onRunChange?.(null);
          return;
        }
        if (!isJobLive({ ...status, uuid: resumeUuid })) {
          onRunChange?.(null);
          return;
        }
        show(status, (Array.isArray(records) ? records : []).find((r) => r?.uuid === resumeUuid));
      })
      .catch((err) => { if (!cancelled) show({ pollFailures: 1, pollError: causeOnlyText(err) }); });
    return () => { cancelled = true; };
  }, [hostUid, resumeUuid, onRunChange]);

  useEffect(() => {
    let cancelled = false;
    // The nodes only: no `cubrid changemode` per database.
    monitoringApi.getHaHeartbeatList(hostUid, { nodesOnly: true })
      .then((res) => {
        if (cancelled) return;
        const self = (res?.currentnode || '').trim();
        const nameOf = (node) => (node.hostname || node.ip || '').trim();
        const all = extractHaHeartbeatNodes(res);
        const others = all
          .filter((node) => nameOf(node) && nameOf(node) !== self)
          .map((node) => ({ name: nameOf(node), role: roleOf(node.state) }));
        // This host's role from its own row in the node list, as the other nodes', else from currentnodestate.
        const own = all.find((node) => nameOf(node) === self);
        setHa({ done: true, self, selfRole: roleOf(own?.state ?? res?.currentnodestate), nodes: others, error: null });
        setPeers(others.map(({ name, role }) => ({ ...newSshNode(name), role, locked: true })));
      })
      .catch((err) => { if (!cancelled) setHa({ done: true, self: '', selfRole: 'slave', nodes: [], error: errorText(err) }); });
    return () => { cancelled = true; };
  }, [hostUid]);

  const live = isJobLive(planJob) || isJobLive(runJob);
  const isHa = ha.done && !ha.error && Boolean(ha.self) && ha.nodes.length > 0;

  // This host's restart runs still going on or waiting for an undo, when opened without one to show.
  useEffect(() => {
    if (resumeUuid) return undefined;
    let cancelled = false;
    // CMS's list of the jobs that hold the HA lock first (either kind, and another node's group lock), NCA's
    // records for their nodes; without CMS's list, this host's restart records and each one's state.
    const fromRecords = (records) => {
      // A run CMS no longer has (marked gone) is not asked again.
      const recent = (Array.isArray(records) ? records : []).filter((r) => r && !r.gone).slice(0, RESUME_LOOKUP);
      return Promise.all(recent.map((record) => hostApi.haRestartStatus(hostUid, record.uuid, Number.MAX_SAFE_INTEGER)
        .then((status) => ({ record, status }))
        .catch(() => null)))
        .then((found) => {
          const gone = found.filter((f) => f && isJobGone(f.status)).length;
          if (gone > 0 && !cancelled) setGoneDropped(gone);
          return found.filter((f) => f && isUnfinishedJob(f.status));
        });
    };
    Promise.all([
      hostApi.haHeldJobs(hostUid).catch((err) => {
        if (!cancelled) setHeldError(causeOnlyText(err));
        return null;
      }),
      // NCA's records of this host's runs: a failure is said, not taken as none.
      hostApi.haRestartJobs(hostUid).catch((err) => {
        if (!cancelled) setRecordsError(errorText(err));
        return [];
      }),
      hostApi.haAddNodesJobs(hostUid).catch((err) => {
        if (!cancelled) setRecordsError(errorText(err));
        return [];
      }),
    ])
      .then(async ([held, restartRecords, addRecords]) => {
        const fromCms = held && Array.isArray(held.jobs);
        const records = [...(Array.isArray(restartRecords) ? restartRecords : []), ...(Array.isArray(addRecords) ? addRecords : [])];
        const items = fromCms ? unfinishedFromHeld(held, records) : await fromRecords(restartRecords);
        if (cancelled) return;
        setUnfinished(items);
        const lock = held?.group_lock;
        setGroupLock(lock && typeof lock.uuid === 'string' && lock.uuid && !items.some((u) => u.record.uuid === lock.uuid) ? lock : null);
        const ended = await findRecentEnded(restartRecords, items, (uuid) => hostApi.haRestartStatus(hostUid, uuid, Number.MAX_SAFE_INTEGER), RESUME_LOOKUP);
        if (!cancelled) setRecentEnded(ended);
      })
      .catch(() => { /* none to show */ });
    return () => { cancelled = true; };
  }, [hostUid, resumeUuid]);

  // A node add job opens in its own window; a restart job here.
  const otherKind = (u) => Boolean(u.job) && u.job !== 'restart';
  const openerOf = (u) => opener({ hostUid, uuid: u.record.uuid, job: u.job, status: u.status?.job_status });
  const openUnfinished = async ({ record }) => {
    setStartError(null);
    try {
      const res = await hostApi.haRestartStatus(hostUid, record.uuid, 0);
      const log = typeof res?.output === 'string' ? res.output : '';
      setResumed(record);
      setRunJob({ ...res, uuid: record.uuid, steps: Array.isArray(res?.steps) ? res.steps : [], log, offset: Number(res?.next_offset) || log.length });
    } catch (err) {
      setStartError(errorText(err));
    }
  };
  const loginsOk = peers.every((node) => isSshConfirmed(node) && nodeIpOk(node));
  const planDone = Boolean(planJob) && !isJobLive(planJob);
  const plan = planDone && planJob.plan && typeof planJob.plan === 'object' ? planJob.plan : {};
  // The check of every node (node_checks) and what was tried and failed (preflight_failures), passed or not.
  const checks = planDone ? checkRowsOf(planJob) : [];
  const failedChecks = checks.some((c) => c.result === 'fail');
  const planOk = planDone && planJob.job_status === 'success' && !failedChecks;
  // The full stop is always agreed; the old group locks only when the plan asks for them.
  const lockKeys = planOk && Array.isArray(plan.confirm_required) ? plan.confirm_required.filter((key) => LOCK_KEYS.includes(key)) : [];
  const required = [FULL_RESTART, ...lockKeys];
  const canRun = planOk && required.every((key) => agreed.includes(key)) && !runJob;
  // Nodes whose account or paths differ from this server (node_env_mismatch): the refusal's table.
  const envMismatch = planDone && !planOk && Array.isArray(plan.env_mismatch) ? plan.env_mismatch : [];

  // A started plan or run (its uuid): watched from here.
  const started = (action, res) => {
    if (action === 'plan') {
      setAgreed([]);
      setPlanJob(newJob(res));
    } else {
      setRunJob(newJob(res));
    }
  };
  const startedRef = useLatestRef(started);
  const start = async (action) => {
    setStarting(true);
    setStartError(null);
    setLoginFailure(null);
    setBusy(null);
    setStartRefused(null);
    try {
      const { existingNodes } = buildAddNodesRequest({ newNodes: [], peers, options: {} });
      const body = { action, existingNodes, autoRollback };
      if (action === 'run') {
        body.confirmFullRestart = true;
        if (agreed.includes('clear_stale_locks')) body.clearStaleLocks = true;
        if (agreed.includes('take_over_lost_owner')) body.takeOverLostOwner = true;
      }
      const res = await hostApi.haRestartStart(hostUid, body);
      if (res?.busy) {
        setBusy(res);
        if (action === 'plan') setPlanJob(null);
        return;
      }
      if (res?.login_failed) {
        setLoginFailure(res);
        return;
      }
      if (res?.refused) {
        setStartRefused(res);
        if (action === 'plan') setPlanJob(null);
        return;
      }
      started(action, res);
    } catch (err) {
      // A check changes nothing: asked again by the user. A run is looked for.
      if (isAnswerLate(err)) {
        if (action === 'plan') setStartError(A.checkLate);
        else setStartLate({ action });
      } else {
        setStartError(errorText(err));
      }
    } finally {
      setStarting(false);
    }
  };
  // The answer came late: the job is looked for in CMS's list (its running job of this action), not asked again.
  useEffect(() => {
    if (!startLate) return undefined;
    let stopped = false;
    let timer;
    const end = Date.now() + LATE_LOOKUP_MS;
    const look = async () => {
      const held = await hostApi.haHeldJobs(hostUid).catch(() => null);
      if (stopped) return;
      const found = lateStartedJob(held, 'restart', startLate.action);
      if (found) {
        setStartLate(null);
        startedRef.current(startLate.action, { uuid: found.uuid, job_status: 'running' });
      } else if (Date.now() >= end) {
        setStartLate(null);
        setStartError(W.startLateNotFound);
      } else {
        timer = setTimeout(look, LATE_LOOKUP_STEP_MS);
      }
    };
    look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [startLate, hostUid, W, startedRef]);
  const waiting = starting || Boolean(startLate);
  const patch = (id) => (p) => setPeers((prev) => prev.map((node) => (node.id === id ? { ...node, ...p } : node)));
  const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  const sshLabels = {
    host: W.peerHost, sshPort: L.sshPort, osUser: L.osUser, osPassword: L.osPassword, acceptFingerprint: W.acceptNodeFingerprint,
    ip: W.nodeIp, ipHint: W.nodeIpHint, ipInvalid: W.ipInvalid,
  };
  const onAgree = (key, on) => setAgreed((prev) => (on ? [...prev.filter((k) => k !== key), key] : prev.filter((k) => k !== key)));
  // The logins may change on the way back: the check no longer applies. The nodes that could not be logged in to
  // stay told there, where their logins are fixed, until the next check.
  const back = () => {
    setPlanJob(null);
    setAgreed([]);
    setStartError(null);
    setBusy(null);
    setStartRefused(null);
    setStep(STEP_LOGINS);
  };
  const stepNames = [A.loginsTitle, A.stepCheck, W.stepProgress, W.stepResult];
  const stepsBar = (
    <div className="pb-6">
      <Steps steps={stepNames} currentStep={shownStep} />
    </div>
  );

  if (runJob) {
    const { existingNodes } = buildAddNodesRequest({ newNodes: [], peers, options: {} });
    return (
      <div className="flex flex-col gap-3" data-testid="ha-restart-progress">
        {stepsBar}
        <Typography variant="h3">
          {shownStep === STEP_RESULT ? W.stepResult : runJob.phase === 'rollback' || runJob.action === 'rollback' ? W.stepUndoProgress : W.stepProgress}
        </Typography>
        {resumed?.noRecord && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-restart-no-record">{W.unfinishedNoRecordNote}</span>}
        {resumed && recordsError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-restart-records-error-progress">{W.recordsFailed(recordsError)}</span>}
        <HaJobProgress
          hostUid={hostUid}
          job={runJob}
          setJob={setRunJob}
          L={L}
          causes={W.sshCauses}
          sshLabels={W.sshLabels}
          W={W}
          rollbackNodes={resumed ? (resumed.noRecord ? null : { newNodes: [], existingNodes: resumed.existingNodes ?? [] }) : { newNodes: [], existingNodes }}
          passwordsKnown={!resumed}
          api={RESTART_API}
          stalledNote={A.stalledNote}
          view={shownStep === STEP_RESULT ? 'result' : 'progress'}
        />
        {shownStep === STEP_RESULT && (
          <div>
            <Button variant="secondary" onClick={() => setProgressViewOf(endKey)} data-testid="ha-restart-view-progress">{W.viewProgress}</Button>
          </div>
        )}
        {shownStep === STEP_PROGRESS && endKey && (
          <div>
            <Button variant="secondary" onClick={() => setProgressViewOf(null)} data-testid="ha-restart-view-result">{W.viewResult}</Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 text-13" data-testid="ha-restart">
      {stepsBar}
      {step === STEP_LOGINS && (
        <>
          <UnfinishedJobs
            items={unfinished}
            onOpen={(u) => (otherKind(u) ? openerOf(u)?.() : openUnfinished(u))}
            canOpen={(u) => !otherKind(u) || Boolean(openerOf(u))}
            W={W}
            L={L}
            nodesOf={(r) => (r.newNodes?.length ? r.newNodes : r.existingNodes)}
            testId="ha-restart-unfinished"
          />
          <UnfinishedJobs
            items={recentEnded} onOpen={openUnfinished} W={W} L={L} nodesOf={(r) => r.existingNodes} testId="ha-restart-recent-ended"
            title={A.recentEndedTitle} note={W.recentEndedNote} openLabel={W.recentEndedOpen}
          />
          {heldError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-restart-held-error">{W.heldJobsFailed(heldError)}</span>}
          {recordsError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-restart-records-error">{W.recordsFailed(recordsError)}</span>}
          {goneDropped > 0 && <span className="text-13 text-slate-500" data-testid="ha-restart-unfinished-gone">{W.goneDropped(goneDropped)}</span>}
          {groupLock && <BusyOwner busy={{ lock_owner: { ...groupLock, status: '' }, message: '' }} W={W} testId="ha-restart-group-lock" />}
          {!ha.done && <span className="text-slate-500">{A.readingHa}</span>}
          {ha.error && <span className="text-rose-500">{ha.error}</span>}
          {ha.done && !ha.error && !isHa && <span className="text-slate-500" data-testid="ha-restart-not-ha">{A.notHa}</span>}
          {isHa && (
            <>
              <Typography variant="h3">{A.loginsTitle}</Typography>
              <span className="text-slate-500">{A.loginsNote}</span>
              {peers.length > 1 && <BulkSshTools hostUid={hostUid} nodes={peers} setNodes={setPeers} W={W} L={L} testId="ha-restart-bulk" />}
              {peers.map((node) => (
                <SshTargetCard
                  key={node.id}
                  hostUid={hostUid}
                  title={A.peerTitle(roleName[node.role])}
                  node={node}
                  onChange={patch(node.id)}
                  hostLocked={node.locked}
                  L={L}
                  labels={sshLabels}
                  causes={W.sshCauses}
                  sshLabels={W.sshLabels}
                />
              ))}
            </>
          )}
          {isHa && loginFailure && <NodeLoginFailure failure={loginFailure} causes={W.sshCauses} labels={W.sshLabels} title={W.loginFailedTitle} testId="ha-restart-login-failed" />}
          {isHa && startError && <span className="text-rose-500">{startError}</span>}
          {isHa && (
            <div className="flex gap-2">
              <Button onClick={() => setStep(STEP_CHECK)} disabled={!loginsOk} data-testid="ha-restart-next">{W.next}</Button>
            </div>
          )}
        </>
      )}
      {step === STEP_CHECK && (
        <>
          <Typography variant="h3">{A.stepCheck}</Typography>
          {planJob && isJobLive(planJob) && <span className="text-amber-600" data-testid="ha-restart-plan-running">{A.checking}</span>}
          {planDone && planJob.job_status !== 'success' && (
            <div className="flex flex-col gap-2" data-testid="ha-restart-plan-failed">
              <span className="text-rose-500">
                {A.checkFailed}: {W.sshCauses[planJob.error]?.cause ?? planJob.error ?? planJob.job_status}
                {envMismatch.length === 0 && planJob.message ? `: ${planJob.message}` : ''}
              </span>
              <DiffTable rows={envMismatch} title={W.envMismatchTitle} keyLabel={W.colItem} note={W.envMismatchNote} W={W} tone="rose" testId="ha-restart-env-mismatch" />
              {planJob.error === 'busy' && <BusyOwner busy={planJob} W={W} testId="ha-restart-plan-busy" />}
              {jobNotes(planJob).saUtilities.length > 0 && (
                <div className="flex flex-col gap-0.5" data-testid="ha-restart-plan-sa-utilities">
                  <span className="font-medium">{L.saUtilitiesTitle}</span>
                  {jobNotes(planJob).saUtilities.map((x) => <span key={x} className="font-mono break-all">{x}</span>)}
                </div>
              )}
            </div>
          )}
          <RestartChecks rows={checks} A={A} W={W} />
          <BusyOwner busy={busy} W={W} testId="ha-restart-busy" />
          {loginFailure && <NodeLoginFailure failure={loginFailure} causes={W.sshCauses} labels={W.sshLabels} title={W.loginFailedTitle} testId="ha-restart-login-failed" />}
          {startRefused && (
            <div className="p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid="ha-restart-start-refused">
              <SshProblem code={startRefused.error} message={startRefused.message} hint={startRefused.error_action} causes={W.sshCauses} labels={W.sshLabels} />
            </div>
          )}
          {planOk && (
            <RestartAgreements
              plan={plan}
              self={{ name: ha.self, role: ha.selfRole }}
              peers={ha.nodes}
              staleLocks={plan.stale_locks}
              lockKeys={lockKeys}
              A={A}
              W={W}
              agreed={agreed}
              onAgree={onAgree}
              autoRollback={autoRollback}
              onAutoRollback={setAutoRollback}
            />
          )}
          {startLate && <span className="text-amber-700 dark:text-amber-300" data-testid="ha-restart-start-late">{W.startLate}</span>}
          {startError && <span className="text-rose-500">{startError}</span>}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={back} disabled={waiting || isJobLive(planJob)} data-testid="ha-restart-prev">{W.prev}</Button>
            <Button variant="secondary" onClick={() => start('plan')} disabled={waiting || live || !loginsOk} data-testid="ha-restart-check">{planJob ? A.checkAgain : A.check}</Button>
            <Button onClick={() => start('run')} disabled={waiting || !canRun} data-testid="ha-restart-start">{A.start}</Button>
          </div>
        </>
      )}
    </div>
  );
}
