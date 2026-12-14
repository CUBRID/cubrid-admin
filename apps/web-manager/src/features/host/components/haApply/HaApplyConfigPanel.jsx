import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { hostApi } from '../../hostApi';
import { monitoringApi } from '../../../server/monitoringApi';
import { extractHaHeartbeatNodes } from '../../haPeerUtils';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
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
import ApplyPlanView from './ApplyPlanView';
import DiffTable from '../haPoc/DiffTable';
import { confChangedKeys } from './confChangedKeys';

// POC (HA settings apply, CMS ha_apply_config): after cubrid_ha.conf or databases.txt is saved on a node of
// a running HA group, the logins of the other nodes, the plan (what each value that differs needs), the
// choice to apply now or later by hand, and the progress with the replication check.

const LOCK_KEYS = ['clear_stale_locks', 'take_over_lost_owner'];
const APPLY_API = { status: hostApi.haApplyConfigStatus, cancel: hostApi.haApplyConfigCancel, rollback: hostApi.haApplyConfigRollback, forceUnlock: hostApi.haApplyConfigForceUnlock, forceUnlockLine: hostApi.haApplyConfigForceUnlockLine };
// How many of this host's latest apply runs are looked at for one still going or to undo.
const RESUME_LOOKUP = 5;
const newJob = (res) => ({ uuid: res?.uuid, job_status: res?.job_status ?? 'running', steps: [], log: '', offset: 0 });
const roleOf = (node) => {
  const state = (node.state || '').trim().toLowerCase();
  return state === 'replica' || state === 'master' ? state : 'slave';
};

/**
 * `saves`: the files saved while this window is open ({ file: cubrid_ha.conf or databases.txt, before,
 * after }: its text as loaded and as saved), whose changed keys go with the plan (none when it is opened
 * without a save); another save asks for the plan again. `warnings`: the last save's.
 * `onRunChange(uuid | null, { stillRunning }?)`: its run goes on or ended (changes are refused meanwhile).
 * `resumeUuid`: a run found going on when the app opened, shown at once.
 */
export default function HaApplyConfigPanel({ hostUid, saves = [], warnings = [], onRunChange, resumeUuid }) {
  const CM = useCM();
  const A = CM.haApplyConfig;
  const W = CM.haAddSlave;
  const L = CM.haSlavePoc;
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === hostUid));
  const [ha, setHa] = useState({ done: false, self: '', nodes: [], error: null });
  const [peers, setPeers] = useState([]);
  const [planJob, setPlanJob] = useState(null);
  const [runJob, setRunJob] = useState(null);
  const [later, setLater] = useState(false);
  const [agreed, setAgreed] = useState([]);
  // On a failure or cancel the run undoes what it changed (off by default); kept across plans.
  const [autoRollback, setAutoRollback] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  // A run whose start answer came late: looked for in CMS's list of HA jobs ({ action, laterNow }).
  const [startLate, setStartLate] = useState(null);
  const [loginFailure, setLoginFailure] = useState(null);
  // A start refused because another job holds the group: that job, to open.
  const [busy, setBusy] = useState(null);
  // A start CMS refused for a cause on this server (its job scripts, its job folder): { error, message, error_action }.
  const [startRefused, setStartRefused] = useState(null);
  // Whether the plan shown was asked with later (restart_later): the run must go as it was planned.
  const [plannedLater, setPlannedLater] = useState(false);
  // This host's apply runs still going on or waiting for an undo: { record, status }.
  const [unfinished, setUnfinished] = useState([]);
  // This host's apply runs that ended unwell without holding the lock in the last day (forced off, undone with
  // warnings): CMS no longer lists them, so their result is offered here.
  const [recentEnded, setRecentEnded] = useState([]);
  // The HA group lock on this host held by a job of another node.
  const [groupLock, setGroupLock] = useState(null);
  // Runs of this host's apply records CMS no longer has, found by the list (told once: their records are marked so).
  const [goneDropped, setGoneDropped] = useState(0);
  // CMS could not give its list of held jobs (its jobs folder unreadable): its words, not an empty list.
  const [heldError, setHeldError] = useState(null);
  // NCA's records of this host's runs could not be read (shown, not taken as none).
  const [recordsError, setRecordsError] = useState(null);
  const opener = useHaJobOpener();
  const saved = Array.isArray(saves) && saves.length > 0;
  // A run opened again after the browser closed: its nodes' logins from this host's list, no password.
  const [resumed, setResumed] = useState(null);
  useHaJobPolling(hostUid, planJob, setPlanJob, APPLY_API.status);

  // The window learns when the run (or its undo) goes on and ends, as the node add's does.
  const runLiveUuid = isJobLive(runJob) ? runJob.uuid : null;
  const notWatched = runJob?.job_status === NOT_WATCHED;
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
      hostApi.haApplyConfigStatus(hostUid, resumeUuid, Number.MAX_SAFE_INTEGER),
      hostApi.haApplyConfigJobs(hostUid).catch((err) => {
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
        const others = extractHaHeartbeatNodes(res)
          .filter((node) => nameOf(node) && nameOf(node) !== self)
          .map((node) => ({ name: nameOf(node), role: roleOf(node) }));
        setHa({ done: true, self, nodes: others, error: null });
        setPeers(others.map(({ name, role }) => ({ ...newSshNode(name), role, locked: true })));
      })
      .catch((err) => { if (!cancelled) setHa({ done: true, self: '', nodes: [], error: errorText(err) }); });
    return () => { cancelled = true; };
  }, [hostUid]);

  const live = isJobLive(planJob) || isJobLive(runJob);

  const isHa = ha.done && !ha.error && Boolean(ha.self) && ha.nodes.length > 0;
  // The keys every save changed, each once.
  const changedKeys = useMemo(() => {
    const seen = new Map();
    for (const s of (Array.isArray(saves) ? saves : []).filter(Boolean)) {
      for (const k of confChangedKeys({ before: s.before, after: s.after, host: ha.self || host?.address || '', file: s.file })) {
        seen.set(`${k.host}|${k.file}|${k.key}`, k);
      }
    }
    return [...seen.values()];
  }, [saves, ha.self, host?.address]);
  // Another save while the window is open: the plan no longer matches the files.
  const savesSeen = useRef(saves.length);
  useEffect(() => {
    if (savesSeen.current === saves.length) return;
    savesSeen.current = saves.length;
    setPlanJob(null);
    setAgreed([]);
    setLater(false);
    setPlannedLater(false);
  }, [saves.length]);

  // This host's apply runs still going on or waiting for an undo, when opened without one to show.
  useEffect(() => {
    if (resumeUuid) return undefined;
    let cancelled = false;
    // CMS's list of the jobs that hold the HA lock first (either kind, and another node's group lock), NCA's
    // records for their nodes; without CMS's list, this host's apply records and each one's state.
    const fromRecords = (records) => {
      // A run CMS no longer has (marked gone) is not asked again.
      const recent = (Array.isArray(records) ? records : []).filter((r) => r && !r.gone).slice(0, RESUME_LOOKUP);
      return Promise.all(recent.map((record) => hostApi.haApplyConfigStatus(hostUid, record.uuid, Number.MAX_SAFE_INTEGER)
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
      hostApi.haApplyConfigJobs(hostUid).catch((err) => {
        if (!cancelled) setRecordsError(errorText(err));
        return [];
      }),
      hostApi.haAddNodesJobs(hostUid).catch((err) => {
        if (!cancelled) setRecordsError(errorText(err));
        return [];
      }),
    ])
      .then(async ([held, applyRecords, addRecords]) => {
        const fromCms = held && Array.isArray(held.jobs);
        const records = [...(Array.isArray(applyRecords) ? applyRecords : []), ...(Array.isArray(addRecords) ? addRecords : [])];
        const items = fromCms ? unfinishedFromHeld(held, records) : await fromRecords(applyRecords);
        if (cancelled) return;
        setUnfinished(items);
        const lock = held?.group_lock;
        setGroupLock(lock && typeof lock.uuid === 'string' && lock.uuid && !items.some((u) => u.record.uuid === lock.uuid) ? lock : null);
        const ended = await findRecentEnded(applyRecords, items, (uuid) => hostApi.haApplyConfigStatus(hostUid, uuid, Number.MAX_SAFE_INTEGER), RESUME_LOOKUP);
        if (!cancelled) setRecentEnded(ended);
      })
      .catch(() => { /* none to show */ });
    return () => { cancelled = true; };
  }, [hostUid, resumeUuid]);

  // A node add job opens in its own window; an apply job here.
  const otherKind = (u) => Boolean(u.task) && u.task !== 'ha_apply_config';
  const openerOf = (u) => opener({ hostUid, uuid: u.record.uuid, task: u.task, status: u.status?.job_status });
  const openUnfinished = async ({ record }) => {
    setStartError(null);
    try {
      const res = await hostApi.haApplyConfigStatus(hostUid, record.uuid, 0);
      const log = typeof res?.output === 'string' ? res.output : '';
      setResumed(record);
      setRunJob({ ...res, uuid: record.uuid, steps: Array.isArray(res?.steps) ? res.steps : [], log, offset: Number(res?.next_offset) || log.length });
    } catch (err) {
      setStartError(errorText(err));
    }
  };
  const loginsOk = peers.every((node) => isSshConfirmed(node) && nodeIpOk(node));
  const plan = planJob && !isJobLive(planJob) ? planJob.plan : null;
  const planReady = Boolean(plan) && (planJob.job_status === 'success' || planJob.error === 'config_change_refused');
  const required = planReady && Array.isArray(plan.confirm_required) ? plan.confirm_required : [];
  // Nodes whose account or paths differ from this server (node_env_mismatch): the refusal's table.
  const envMismatch = planJob && !isJobLive(planJob) && !planReady && Array.isArray(planJob.plan?.env_mismatch) ? planJob.plan.env_mismatch : [];
  // Nothing to restart: still a run when some value differs from the copies of the applied settings (it keeps the
  // copies only and ends well); with no change at all there is nothing to run.
  const runnable = planReady && (plan.overall === 'none' ? Array.isArray(plan.changes) && plan.changes.length > 0 : plan.overall !== 'refused');
  const canRun = planReady && planJob.job_status === 'success' && runnable
    // Later needs no restart agreed, but the old group locks (of ended jobs, of a lost host's job) are taken over in either case.
    && (later ? required.filter((key) => LOCK_KEYS.includes(key)) : required).every((key) => agreed.includes(key))
    && later === plannedLater && !runJob;

  // A started plan or run (its uuid): watched from here.
  const started = (action, res, laterNow) => {
    if (action === 'plan') {
      setAgreed([]);
      setLater(laterNow);
      setPlannedLater(laterNow);
      setPlanJob(newJob(res));
    } else {
      setRunJob(newJob(res));
    }
  };
  const startedRef = useLatestRef(started);
  // later: the run restarts nothing and only records the restarts; the plan is asked with it, so its order is the run's.
  const start = async (action, laterNow = later) => {
    setStarting(true);
    setStartError(null);
    setLoginFailure(null);
    setBusy(null);
    setStartRefused(null);
    try {
      const { existingNodes } = buildAddNodesRequest({ newNodes: [], peers, options: {} });
      // The automatic undo goes with the plan too (it says what an undo does); not with later, which restarts nothing.
      const body = { action, existingNodes, changedKeys, autoRollback: action === 'run' ? !laterNow && autoRollback : autoRollback };
      if (laterNow) body.restartLater = true;
      // The run is held to the plan shown: CMS refuses it (plan_changed) when the nodes to restart differ now.
      if (action === 'run' && planJob?.uuid) body.planUuid = planJob.uuid;
      if (action === 'run' && agreed.includes('clear_stale_locks')) body.clearStaleLocks = true;
      if (action === 'run' && agreed.includes('take_over_lost_owner')) body.takeOverLostOwner = true;
      if (action === 'run') {
        if (!laterNow) {
          // Node restart (off for now): if (agreed.includes('confirm_node_restart')) body.confirmNodeRestart = true;
          if (agreed.includes('confirm_full_restart')) body.confirmFullRestart = true;
        }
      }
      const res = await hostApi.haApplyConfigStart(hostUid, body);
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
      started(action, res, laterNow);
    } catch (err) {
      // A plan changes nothing: asked again by the user. A run is looked for.
      if (isAnswerLate(err)) {
        if (action === 'plan') setStartError(W.planLate);
        else setStartLate({ action, laterNow });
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
      const found = lateStartedJob(held, 'ha_apply_config', startLate.action);
      if (found) {
        setStartLate(null);
        startedRef.current(startLate.action, { uuid: found.uuid, job_status: 'running' }, startLate.laterNow);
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

  if (runJob) {
    const { existingNodes } = buildAddNodesRequest({ newNodes: [], peers, options: {} });
    return (
      <div className="flex flex-col gap-3" data-testid="ha-apply-progress">
        {resumed?.noRecord && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-apply-no-record">{W.unfinishedNoRecordNote}</span>}
        {resumed && recordsError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-apply-records-error-progress">{W.recordsFailed(recordsError)}</span>}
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
          api={APPLY_API}
          stalledNote={A.stalledNote}
          pendingTitle={A.restartPendingTitle}
          pendingNote={A.restartPendingNote}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 text-13" data-testid="ha-apply">
      {!runJob && (
        <>
          <UnfinishedJobs
            items={unfinished}
            onOpen={(u) => (otherKind(u) ? openerOf(u)?.() : openUnfinished(u))}
            canOpen={(u) => !otherKind(u) || Boolean(openerOf(u))}
            W={W}
            L={L}
            nodesOf={(r) => (r.newNodes?.length ? r.newNodes : r.existingNodes)}
            testId="ha-apply-unfinished"
          />
          <UnfinishedJobs
            items={recentEnded} onOpen={openUnfinished} W={W} L={L} nodesOf={(r) => r.existingNodes} testId="ha-apply-recent-ended"
            title={A.recentEndedTitle} note={W.recentEndedNote} openLabel={W.recentEndedOpen}
          />
          {heldError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-apply-held-error">{W.heldJobsFailed(heldError)}</span>}
          {recordsError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-apply-records-error">{W.recordsFailed(recordsError)}</span>}
          {goneDropped > 0 && <span className="text-13 text-slate-500" data-testid="ha-apply-unfinished-gone">{W.goneDropped(goneDropped)}</span>}
          {groupLock && <BusyOwner busy={{ lock_owner: { ...groupLock, status: '' }, message: '' }} W={W} testId="ha-apply-group-lock" />}
        </>
      )}
      {saved && <span>{A.savedNote}</span>}
      {warnings.length > 0 && (
        <div className="flex flex-col gap-0.5 text-amber-700 dark:text-amber-300" data-testid="ha-apply-save-warnings">
          <span className="font-medium">{A.saveWarnings}</span>
          {warnings.map((w) => <span key={w}>{w}</span>)}
        </div>
      )}
      {saved && (
        <div className="flex flex-col gap-1" data-testid="ha-apply-changed-keys">
          <Typography variant="h4">{A.changedKeysTitle}</Typography>
          {changedKeys.length > 0
            ? <span className="font-mono">{changedKeys.map((k) => k.key).join(', ')}</span>
            : <span className="text-slate-500">{A.noChangedKeys}</span>}
        </div>
      )}
      {!ha.done && <span className="text-slate-500">{A.readingHa}</span>}
      {ha.error && <span className="text-rose-500">{ha.error}</span>}
      {ha.done && !ha.error && !isHa && <span className="text-slate-500" data-testid="ha-apply-not-ha">{A.notHa}</span>}
      {isHa && (
        <>
          <Typography variant="h4">{A.loginsTitle}</Typography>
          <span className="text-slate-500">{A.loginsNote}</span>
          {peers.length > 1 && <BulkSshTools hostUid={hostUid} nodes={peers} setNodes={setPeers} W={W} L={L} testId="ha-apply-bulk" />}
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
          {planJob && isJobLive(planJob) && <span className="text-amber-600" data-testid="ha-apply-plan-running">{A.planRunning}</span>}
          {planJob && !isJobLive(planJob) && !planReady && (
            <div className="flex flex-col gap-2" data-testid="ha-apply-plan-failed">
              <span className="text-rose-500">
                {A.planFailed}: {W.sshCauses[planJob.error]?.cause ?? planJob.error ?? planJob.job_status}
                {envMismatch.length === 0 && planJob.message ? `: ${planJob.message}` : ''}
              </span>
              <DiffTable rows={envMismatch} title={W.envMismatchTitle} keyLabel={W.colItem} note={W.envMismatchNote} W={W} tone="rose" testId="ha-apply-env-mismatch" />
              {planJob.error === 'busy' && <BusyOwner busy={planJob} W={W} testId="ha-apply-plan-busy" />}
              {jobNotes(planJob).saUtilities.length > 0 && (
                <div className="flex flex-col gap-0.5" data-testid="ha-apply-plan-sa-utilities">
                  <span className="font-medium">{L.saUtilitiesTitle}</span>
                  {jobNotes(planJob).saUtilities.map((x) => <span key={x} className="font-mono break-all">{x}</span>)}
                </div>
              )}
            </div>
          )}
          <BusyOwner busy={busy} W={W} testId="ha-apply-busy" />
          {loginFailure && <NodeLoginFailure failure={loginFailure} causes={W.sshCauses} labels={W.sshLabels} title={W.loginFailedTitle} testId="ha-apply-login-failed" />}
          {startRefused && (
            <div className="p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid="ha-apply-start-refused">
              <SshProblem code={startRefused.error} message={startRefused.message} hint={startRefused.error_action} causes={W.sshCauses} labels={W.sshLabels} />
            </div>
          )}
          {planReady && (
            <ApplyPlanView
              plan={plan}
              A={A}
              W={W}
              L={L}
              later={later}
              onChoose={(next) => { if (next !== later) start('plan', next); }}
              agreed={agreed}
              onAgree={(key, on) => setAgreed((prev) => (on ? [...prev, key] : prev.filter((k) => k !== key)))}
              autoRollback={autoRollback}
              onAutoRollback={setAutoRollback}
            />
          )}
          {startLate && <span className="text-amber-700 dark:text-amber-300" data-testid="ha-apply-start-late">{W.startLate}</span>}
          {startError && <span className="text-rose-500">{startError}</span>}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => start('plan')} disabled={waiting || live || !loginsOk}>{planJob ? A.planAgain : A.getPlan}</Button>
            <Button onClick={() => start('run')} disabled={waiting || !canRun} data-testid="ha-apply-start">{A.start}</Button>
          </div>
        </>
      )}
    </div>
  );
}
