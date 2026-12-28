import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { hostApi } from '../../hostApi';
import { dbKey } from '../../../database/dbKey';
import { monitoringApi } from '../../../server/monitoringApi';
import { extractHaHeartbeatNodes, getHaDbServerModes } from '../../haPeerUtils';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Input } from '../../../../components/ds/forms/Input';
import { Button } from '../../../../components/ds/foundation/Button';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { Steps } from '../../../../components/ds/layout/Steps';
import { useCM } from '../../../../constants/useCM';
import { useLatestRef } from '../../../../infrastructure/hooks/useLatestRef';
import SshTargetCard from './SshTargetCard';
import SshNodePager from './SshNodePager';
import HaSubViewTabs from './HaSubViewTabs';
import { LATE_LOOKUP_MS, LATE_LOOKUP_STEP_MS, NOT_WATCHED, POC_RECOVERY, STATE_STYLE, causeOnlyText, errorText, isAnswerLate, lateStartedJob, oldRecordsInUse, recordStates, recentEndedOf, isJobGone, isJobLive, isUnfinishedJob, jobNotes, unfinishedFromHeld, isSshConfirmed, jobAfterParts, newSshNode, nodeIpOk, pathProblems, rowsOf, stepTitle } from './haPocShared';
import { PLAN_SECTIONS, planSectionsOf } from './planSections';
import BulkSshTools from './BulkSshTools';
import SshProblem, { NodeLoginFailure } from './SshProblem';
import PlanView from './PlanView';
import AutoRollbackOption from './AutoRollbackOption';
import HostsTable from './HostsTable';
import UnfinishedJobs from './UnfinishedJobs';
import BusyOwner from './BusyOwner';
import DiffTable from './DiffTable';
import OldRecords from './OldRecords';
import HaJobProgress from './HaJobProgress';
import { useHaJobPolling } from './useHaJobPolling';
import { buildAddNodesRequest, convertPlan, hostsEntriesFrom, newNodesProblem, summarizeRequest } from './addNodesRequest';

// POC (HA node add), opened on a host: adds new slaves and replicas, any
// number of each, to its HA group in one go. The host is the group's master,
// one of its slaves, or a single (non-HA) server that first becomes a
// one-node master with the databases the user picks (which restarts every
// running database). Every database in ha_db_list goes to the new nodes, and
// every existing node (slaves, replicas, the master when run on a slave)
// gets the new ones registered. A wizard, one thing per screen: the jobs to
// go on with (only when there are some), target, nodes to add (one node's
// login at a time), existing nodes, options, the request (and getting the
// plan), the plan to read (one part at a time), what to agree before the
// start, progress, result. Each step's checks must pass before Next;
// passwords stay in this state and go only into the requests. Once the run
// starts, the job's state picks the step: progress while it (or its undo)
// goes on, the result once it ends, where the progress can be looked at
// again. The steps before it are not gone back to.
// CMS (ha_task, job add_nodes: a script and the API that runs it) first makes a plan
// (every node checked, the roles, what changes, the databases that restart,
// the steps), changing nothing; it is read, the confirmations it asks for
// are given, and only then the run starts.

const STEP_TARGET = 0;
const STEP_NEW_NODES = 1;
const STEP_EXISTING = 2;
const STEP_OPTIONS = 3;
const STEP_REQUEST = 4;
const STEP_PLAN = 5;
const STEP_AGREE = 6;
const STEP_PROGRESS = 7;
const STEP_RESULT = 8;
// Each step's name in the test ids (ha-wizard-step-<key>; the progress of an undo is 'undo-progress').
const STEP_KEYS = ['target', 'new-nodes', 'existing', 'options', 'request', 'plan', 'agree', 'progress', 'result'];
// How many of this host's latest runs are looked at for one still going or to undo.
const RESUME_LOOKUP = 5;
// registryError: the run started but this server could not keep it (the API server's registry_error).
const newJob = (res) => ({ uuid: res?.uuid, job_status: res?.job_status ?? 'running', steps: [], log: '', offset: 0, registryError: res?.registry_error || null });
const NONE = [];
const ROLES = ['slave', 'replica'];
// How the nodes find IPs by host name (ha_add_nodes name_resolution); the first is CMS's default.
const NAME_RESOLUTIONS = ['cubrid_hosts', 'os_hosts'];
const TRANSFER_LIMIT_DEFAULT = '16';
// heartbeat in cubrid.conf [service] service= on the nodes the job sets up (CMS's default: yes).
const SERVICE_HB = [true, false];
/** The transfer limit as typed: a whole number of MB/s, 0 for none (CMS takes up to five digits). */
const transferLimitOk = (text) => /^\d{1,5}$/.test(String(text).trim());

/** A node's role in the group from its heartbeat state; a node down shows as unknown, so it counts as a slave. */
const roleOf = (node) => {
  const state = (node.state || '').trim().toLowerCase();
  return state === 'replica' || state === 'master' ? state : 'slave';
};

export default function HaAddNodesWizard({ hostUid, recovery = POC_RECOVERY, onRunChange, resumeUuid, savedJob }) {
  const CM = useCM();
  const L = CM.haSlavePoc;
  const W = CM.haAddSlave;
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === hostUid));
  // ha_db_list from cubrid_ha.conf (undefined until this host's start info is read).
  const haDbNames = useSelector((state) => state.database.haDbNamesByHost?.[hostUid]);
  const databases = useSelector((state) => state.database.databasesByHost?.[hostUid] ?? NONE);
  const activeDbs = useSelector((state) => state.database.activeDatabasesByHost?.[hostUid] ?? NONE);
  const loggedIn = useSelector((state) => state.database.loggedInDatabases ?? NONE);
  const haKnown = haDbNames !== undefined;
  const isHaDb = haKnown && haDbNames.length > 0;

  // `savedJob`: this host's last ended job as this browser kept it, shown as its result only (nothing is asked
  // of CMS for it, and its undo is not offered: what CMS has now may differ).
  const saved = Boolean(savedJob);
  const [step, setStep] = useState(saved ? STEP_PROGRESS : STEP_TARGET);
  // This node's name and role, the group's other nodes with theirs, and each HA database's state (heartbeat list).
  const [ha, setHa] = useState({ done: false, self: '', role: null, nodes: [], modes: {}, error: null });
  // Single server: the databases to put in HA, and the restarts agreed for exactly that pick.
  const [picked, setPicked] = useState([]);
  const [switchConfirmed, setSwitchConfirmed] = useState(false);
  const [otherConfirmed, setOtherConfirmed] = useState(false);
  // The servers to add: { ...ssh node, role: 'slave' | 'replica' }.
  const [newNodes, setNewNodes] = useState(() => [{ ...newSshNode(), role: 'slave' }]);
  // The existing nodes the new ones are registered on: { ...ssh node, role: 'master' | 'slave' | 'replica' }.
  const [peers, setPeers] = useState([]);
  // Only what changes the behavior; folders and HA ports take CMS's defaults (each node's $CUBRID_DATABASES).
  const [options, setOptions] = useState({
    startHa: true, rollbackConvert: false, nameResolution: NAME_RESOLUTIONS[0], transferLimit: TRANSFER_LIMIT_DEFAULT, serviceHeartbeat: true,
    autoRollback: false,
  });
  // The plan's host name table: the IPs the user typed ({ name: text }); and what the last plan was asked
  // with that can change on the plan (those IPs).
  const [hostsEdits, setHostsEdits] = useState({});
  const [plannedWith, setPlannedWith] = useState(null);
  // The plan job, then the run's; and the confirmations given on the plan.
  const [planJob, setPlanJob] = useState(null);
  const [planAgreed, setPlanAgreed] = useState([]);
  const [runJob, setRunJob] = useState(savedJob ?? null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  // A run whose start answer came late: looked for in CMS's list of HA jobs ({ action, optionsNow }).
  const [startLate, setStartLate] = useState(null);
  // CMS could not log in to every node for the plan or the run (nothing started).
  const [loginFailure, setLoginFailure] = useState(null);
  // A start refused because another job holds the group: that job, to open.
  const [busy, setBusy] = useState(null);
  // A start CMS refused for a cause on this server (its job scripts, its job folder): { error, message, error_action }.
  const [startRefused, setStartRefused] = useState(null);
  // The dba passwords typed in the plan ({ db: password }) for removing an earlier node's records: in this window's
  // memory only (never stored or logged), sent with the run, then dropped.
  const [dbaPasswords, setDbaPasswords] = useState({});
  useHaJobPolling(hostUid, planJob, setPlanJob);
  // Runs started on this host earlier (another tab, a closed browser) that are still going or
  // can be undone: { record, status }. A run opened from here holds no password (`resumed`).
  const [unfinished, setUnfinished] = useState([]);
  // This host's runs that ended unwell without holding the lock in the last day (forced off, undone with
  // warnings): CMS no longer lists them, so their result is offered here.
  const [recentEnded, setRecentEnded] = useState([]);
  // The HA group lock on this host held by a job of another node (not one of this host's jobs).
  const [groupLock, setGroupLock] = useState(null);
  // Runs of this host's records CMS no longer has, found by the list (told once: their records are marked so).
  const [goneDropped, setGoneDropped] = useState(0);
  // Runs of this host's records whose state could not be read: they may have something left to undo.
  const [statesUnread, setStatesUnread] = useState(0);
  // CMS could not give its list of held jobs (its jobs folder unreadable): its words, not an empty list.
  const [heldError, setHeldError] = useState(null);
  // NCA's records of this host's runs could not be read (shown, not taken as none).
  const [recordsError, setRecordsError] = useState(null);
  const [resumed, setResumed] = useState(saved ? { uuid: savedJob.uuid, newNodes: [], existingNodes: [], saved: true } : null);
  // This host's jobs looked up (CMS's held jobs, NCA's records): until then the jobs screen may still come.
  const [jobsRead, setJobsRead] = useState(false);
  // The jobs to go on with were looked at and left (Next): the target shows.
  const [jobsPassed, setJobsPassed] = useState(false);
  // The node whose login is shown (its id, or 'bulk' for every node at once), on the new and the existing nodes' steps.
  const [selNew, setSelNew] = useState(null);
  const [selPeer, setSelPeer] = useState(null);
  // The part shown of the plan, of a plan that failed, of the progress and of the result.
  const [planTab, setPlanTab] = useState(PLAN_SECTIONS[0]);
  const [planFailTab, setPlanFailTab] = useState(null);
  const [progressTab, setProgressTab] = useState('steps');
  const [resultTab, setResultTab] = useState('summary');
  // The plan already moved on to once it came (going back to the request keeps it there).
  const [planShownFor, setPlanShownFor] = useState(null);

  // The window around it learns when a run (or its undo) goes on and when it ends (`ended`: the job as it ended).
  // Only changes are told (a resumed run is already known as going on). A run no longer watched is
  // told as such: it may still go on in CMS, so its window keeps it for the next look.
  const runLiveUuid = isJobLive(runJob) ? runJob.uuid : null;
  const notWatched = runJob?.job_status === NOT_WATCHED;
  // An ended run is shown as its result; its progress (steps, log) can be looked at again, until its state changes
  // (an undo started, its end told again otherwise). One no longer watched has not ended (CMS may still run it):
  // it stays on its progress.
  const endKey = runJob && !runLiveUuid && !notWatched ? `${runJob.uuid}|${runJob.action ?? ''}|${runJob.job_status ?? ''}` : null;
  const [progressViewOf, setProgressViewOf] = useState(null);
  // Going on again (an undo): its next end is shown as a result, also when it ends as the last one did.
  if (runLiveUuid && progressViewOf !== null) setProgressViewOf(null);
  const shownStep = !runJob || step < STEP_PROGRESS ? step
    : !endKey || progressViewOf === endKey ? STEP_PROGRESS : STEP_RESULT;
  const reportedRun = useRef(null);
  useEffect(() => {
    if (runLiveUuid === reportedRun.current) return;
    reportedRun.current = runLiveUuid;
    onRunChange?.(runLiveUuid, runLiveUuid ? undefined : notWatched ? { stillRunning: true } : { ended: runJob });
  }, [runLiveUuid, notWatched, onRunChange, runJob]);

  // CMS lists the jobs that hold the HA lock (running, or killed without finishing) and the group lock of another
  // node's job. A job that ended lets its lock go, so one that ended with what it changed left is found by this NCA's
  // records and each one's state (as are all of them without CMS's list).
  useEffect(() => {
    if (saved) return undefined;
    let cancelled = false;
    const heldCall = hostApi.haHeldJobs(hostUid).catch((err) => {
      if (!cancelled) setHeldError(causeOnlyText(err));
      return null;
    });
    // NCA's records of this host's runs: a failure is said, not taken as none.
    const recordsCall = hostApi.haAddNodesJobs(hostUid).catch((err) => {
      if (!cancelled) setRecordsError(errorText(err));
      return [];
    });
    Promise.all([heldCall, recordsCall])
      .then(async ([held, records]) => {
        const listed = held && Array.isArray(held.jobs) ? unfinishedFromHeld(held, records) : [];
        // The state only (offset past the log's end: no log).
        const { found, unread } = await recordStates(records, listed, (uuid) => hostApi.haAddNodesStatus(hostUid, uuid, Number.MAX_SAFE_INTEGER), RESUME_LOOKUP);
        if (cancelled) return;
        setStatesUnread(unread);
        // A run CMS no longer has is marked gone and not asked again.
        const gone = found.filter((f) => isJobGone(f.status)).length;
        if (gone > 0) setGoneDropped(gone);
        const items = [...listed, ...found.filter((f) => isUnfinishedJob(f.status))];
        setUnfinished(items);
        const lock = held?.group_lock;
        setGroupLock(lock && typeof lock.uuid === 'string' && lock.uuid && !items.some((u) => u.record.uuid === lock.uuid) ? lock : null);
        setRecentEnded(recentEndedOf(found.filter((f) => !isUnfinishedJob(f.status))));
      })
      .catch(() => { /* none to show */ })
      .finally(() => { if (!cancelled) setJobsRead(true); });
    return () => { cancelled = true; };
  }, [hostUid, saved]);
  // A job CMS names as another kind is listed, not opened here.
  const canOpenItem = (u) => !u.job || u.job === 'add_nodes';

  // The run found going on when the app opened (or this window mounted again): shown at once, its log
  // coming with the polling. Its own state decides; this host's list of runs only adds the nodes an undo
  // needs. A state that cannot be read keeps it shown: the polling tries
  // again and the screen offers to stop watching.
  useEffect(() => {
    if (!resumeUuid) return undefined;
    let cancelled = false;
    const show = (status, record) => {
      reportedRun.current = resumeUuid;
      setResumed(record ?? { uuid: resumeUuid, newNodes: [], existingNodes: [] });
      setRunJob({ job_status: 'running', ...status, uuid: resumeUuid, steps: Array.isArray(status?.steps) ? status.steps : [], log: '', offset: 0 });
      setStep(STEP_PROGRESS);
    };
    Promise.all([
      hostApi.haAddNodesStatus(hostUid, resumeUuid, Number.MAX_SAFE_INTEGER),
      hostApi.haAddNodesJobs(hostUid).catch((err) => {
        if (!cancelled) setRecordsError(errorText(err));
        return [];
      }),
    ])
      .then(([status, records]) => {
        if (cancelled) return;
        // CMS no longer has it: shown ended (its note), which also drops the mark.
        if (isJobGone(status)) {
          show(status, (Array.isArray(records) ? records : []).find((r) => r?.uuid === resumeUuid));
          // Never live here, so the report above does not see it end: told now.
          reportedRun.current = null;
          onRunChange?.(null);
          return;
        }
        // Ended meanwhile: told with its state as asked here (no log).
        if (!isJobLive({ ...status, uuid: resumeUuid })) {
          onRunChange?.(null, { ended: { ...status, uuid: resumeUuid } });
          return;
        }
        show(status, (Array.isArray(records) ? records : []).find((r) => r?.uuid === resumeUuid));
      })
      .catch((err) => {
        if (!cancelled) show({ pollFailures: 1, pollError: causeOnlyText(err) });
      });
    return () => { cancelled = true; };
  }, [hostUid, resumeUuid, onRunChange]);

  const openUnfinished = async ({ record }) => {
    setStartError(null);
    try {
      const res = await hostApi.haAddNodesStatus(hostUid, record.uuid, 0);
      const log = typeof res?.output === 'string' ? res.output : '';
      setResumed(record);
      setRunJob({ ...res, uuid: record.uuid, steps: Array.isArray(res?.steps) ? res.steps : [], log, offset: Number(res?.next_offset) || log.length });
      setStep(STEP_PROGRESS);
    } catch (err) {
      setStartError(errorText(err));
    }
  };

  useEffect(() => {
    if (!isHaDb || saved) return undefined;
    let cancelled = false;
    monitoringApi.getHaHeartbeatList(hostUid)
      .then((res) => {
        if (cancelled) return;
        const self = (res?.currentnode || '').trim();
        const nameOf = (node) => (node.hostname || node.ip || '').trim();
        // ha_node_list and ha_replica_list without this node: the existing nodes, all of which must be given.
        const others = extractHaHeartbeatNodes(res)
          .filter((node) => nameOf(node) && nameOf(node) !== self)
          .map((node) => ({ name: nameOf(node), role: roleOf(node) }));
        setHa({
          done: true,
          self,
          role: (res?.currentnodestate || '').trim().toLowerCase(),
          nodes: others,
          modes: Object.fromEntries(getHaDbServerModes(res)),
          error: null,
        });
        setPeers(others.map(({ name, role }) => ({ ...newSshNode(name), role, locked: true })));
      })
      .catch((err) => { if (!cancelled) setHa({ done: true, self: '', role: null, nodes: [], modes: {}, error: errorText(err) }); });
    return () => { cancelled = true; };
  }, [hostUid, isHaDb, saved]);

  const patchIn = (setter, id) => (patch) => setter((prev) => prev.map((node) => (node.id === id ? { ...node, ...patch } : node)));

  const allNames = databases.map((db) => db.dbname);
  // In databases.txt order, as the table shows them.
  const promo = convertPlan({ picked: allNames.filter((name) => picked.includes(name)), running: allNames.filter((name) => activeDbs.includes(name)), all: allNames });
  const hasOthers = promo.otherRunningDatabases.length > 0;
  const togglePick = (name) => (e) => {
    const on = e.target.checked;
    setPicked((prev) => (on ? [...prev, name] : prev.filter((n) => n !== name)));
    // The agreement was for the lists shown; new lists need it again.
    setSwitchConfirmed(false);
    setOtherConfirmed(false);
  };

  // Where it runs: a single server or any node of the group. On a slave or a replica (cases 5, 6) that
  // node is the backup source and the new nodes take their first log from the master, which must be known.
  const masterName = ha.role === 'master' ? ha.self : ha.nodes.find((node) => node.role === 'master')?.name;
  const fromStandby = ha.role === 'slave' || ha.role === 'replica';
  const runsOnHa = isHaDb && ha.done && !ha.error && (ha.role === 'master' || (fromStandby && Boolean(masterName)));
  const targetOk = isHaDb
    ? runsOnHa
    : haKnown && picked.length > 0 && switchConfirmed && (!hasOthers || otherConfirmed);

  // Each new node's name is also its address: it must be that server's uname -n, once, and new to the group.
  const nameMismatch = (node) => node.check?.result === 'ok' && node.check.remote_hostname && node.check.remote_hostname !== node.ssh.host.trim();
  const problem = newNodesProblem(newNodes, [ha.self, ...ha.nodes.map((node) => node.name)].filter(Boolean));
  const stepOk = {
    [STEP_TARGET]: targetOk,
    [STEP_NEW_NODES]: !problem && newNodes.every((node) => isSshConfirmed(node) && !nameMismatch(node) && nodeIpOk(node)),
    [STEP_EXISTING]: peers.every((node) => isSshConfirmed(node) && nodeIpOk(node)),
    [STEP_OPTIONS]: transferLimitOk(options.transferLimit),
  };
  // The databases the job covers, also the ones to look for tables without a primary key in.
  const targetDbs = isHaDb ? haDbNames : promo.haDatabases;
  const notLoggedIn = targetDbs.filter((name) => !loggedIn.includes(dbKey(hostUid, name)));
  // The latest plan's host name table (also when that plan stopped on it), and the IPs typed into it.
  const hostsRows = planJob?.plan?.hosts_table ?? NONE;
  const hosts = hostsEntriesFrom(hostsEdits);
  const planSignature = () => JSON.stringify({ entries: hosts.entries });
  const hostsStale = JSON.stringify(hosts.entries) !== JSON.stringify(plannedWith?.entries ?? []);
  const planStale = planSignature() !== JSON.stringify(plannedWith ?? { entries: [] });
  const editHost = (name, text) => setHostsEdits((prev) => {
    const next = { ...prev };
    if (text === null) delete next[name];
    else next[name] = text;
    return next;
  });
  const request = { single: !isHaDb, dbNames: promo.haDatabases, checkDbNames: targetDbs, newNodes, peers, options, hostsEntries: hosts.entries };

  // The restarts agreed in the first step count for the plan's confirmations too.
  const firstAgreed = isHaDb ? [] : [
    ...(switchConfirmed ? ['confirm_master_restart'] : []),
    ...(otherConfirmed ? ['confirm_other_db_restart'] : []),
  ];
  const agreed = [...firstAgreed, ...planAgreed];
  const planReady = planJob?.job_status === 'success' && planJob?.phase !== 'rollback' && planJob?.plan;
  // The automatic undo only goes with a plan that says CMS has it: one asked again without it turns the choice off
  // (said under the plan), so a run never asks for an undo its plan does not offer.
  const autoRollbackUnsupported = Boolean(planReady) && !planJob.plan.auto_rollback?.supported;
  const [autoRollbackDroppedFor, setAutoRollbackDroppedFor] = useState(null);
  if (autoRollbackUnsupported && options.autoRollback) {
    setOptions((prev) => ({ ...prev, autoRollback: false }));
    setAutoRollbackDroppedFor(planJob.uuid);
  }
  const required = planReady && Array.isArray(planJob.plan.confirm_required) ? planJob.plan.confirm_required : [];
  // The run goes with the IPs the plan was made with: typed after it, they need a new plan. Not while an earlier
  // node's replication still runs on its records (CMS refuses it: old_records_in_use).
  const canRun = Boolean(planReady) && required.every((key) => agreed.includes(key)) && !runJob && !planStale && hosts.invalid.length === 0
    && !oldRecordsInUse(planJob.plan.old_records);
  const dbaNeeded = planReady && Array.isArray(planJob.plan.dba_password_needed) ? planJob.plan.dba_password_needed : [];
  stepOk[STEP_REQUEST] = Boolean(planReady) && !isJobLive(planJob);
  stepOk[STEP_PLAN] = Boolean(planReady);
  // A plan that came is read at once; without one (asked again, refused) the request shows again.
  if (planReady && step === STEP_REQUEST && planShownFor !== planJob.uuid) {
    setPlanShownFor(planJob.uuid);
    setStep(STEP_PLAN);
  }
  if (!planReady && !runJob && (step === STEP_PLAN || step === STEP_AGREE)) setStep(STEP_REQUEST);
  // Why the start is off, beside it: the agreements, IPs typed after the plan (said in the table), an IP not valid,
  // an earlier node's replication still on its records.
  const startBlocked = !planReady || runJob ? [] : [
    ...(required.some((key) => !agreed.includes(key)) ? ['agree'] : []),
    ...(planStale ? ['stale'] : []),
    ...(hosts.invalid.length > 0 ? ['hosts'] : []),
    ...(oldRecordsInUse(planJob.plan.old_records) ? ['old-records'] : []),
  ];
  const planFailures = planJob && !isJobLive(planJob) && !planReady
    ? (planJob.steps ?? []).filter((s) => s.state === 'failed')
    : [];
  // CMS's own list of the plan checks that failed, by node and path; older answers only have the text.
  const preflight = planJob && !planReady && Array.isArray(planJob.preflight_failures) ? planJob.preflight_failures : [];
  // Stand-alone utilities on a database the job stops or starts, that refused it (sa_utility_running).
  const saUtilities = planJob && !planReady ? jobNotes(planJob).saUtilities : [];
  // CMS's result per node of its connection checks (code, message, action); older answers only fail a step.
  // Nodes whose account or paths differ from this server: one table (the plan's env_mismatch) instead of a line per node.
  const envMismatch = planJob && !planReady && Array.isArray(planJob.plan?.env_mismatch) ? planJob.plan.env_mismatch : [];
  const nodeChecks = planJob && !planReady && Array.isArray(planJob.node_checks)
    ? planJob.node_checks.filter((c) => c.code && c.code !== 'ok' && !(envMismatch.length > 0 && c.code === 'node_env_mismatch'))
    : [];
  // A plan the whole job refused (no failed step, node or path to show it on), with a cause this screen knows
  // (restart_needed_for_names): its cause and what to do, with CMS's message and action.
  const jobRefusal = planJob && !isJobLive(planJob) && !planReady && planFailures.length === 0 && preflight.length === 0
    && nodeChecks.length === 0 && envMismatch.length === 0 && planJob.error !== 'busy' && !String(planJob.error ?? '').startsWith('hosts_')
    && W.sshCauses[planJob.error] ? planJob : null;

  // A started plan or run (its uuid): watched from here.
  const started = (action, res) => {
    if (action === 'plan') {
      setPlanAgreed([]);
      setPlannedWith(JSON.parse(planSignature()));
      setPlanJob(newJob(res));
    } else {
      setRunJob(newJob(res));
      setDbaPasswords({});
      setStep(STEP_PROGRESS);
    }
  };
  const startedRef = useLatestRef(started);
  // `optionsNow`: options set in the same click (the state has not changed yet).
  const startJob = async (action, optionsNow = options) => {
    setStarting(true);
    setStartError(null);
    // A plan asked for takes the place of the one before it, with what was agreed on it: when the request fails
    // (or its answer does not come), no earlier plan is left to start a run from.
    if (action === 'plan') {
      setPlanJob(null);
      setPlanAgreed([]);
    }
    try {
      setLoginFailure(null);
      setBusy(null);
      setStartRefused(null);
      const dbaList = action === 'run' ? dbaNeeded.map((db) => ({ db, password: dbaPasswords[db] ?? '' })) : [];
      const res = await hostApi.haAddNodesStart(hostUid, buildAddNodesRequest({ ...request, options: optionsNow, dbaPasswords: dbaList }, action, agreed));
      if (res?.busy) {
        setBusy(res);
        return;
      }
      if (res?.login_failed) {
        setLoginFailure(res);
        return;
      }
      if (res?.refused) {
        setStartRefused(res);
        return;
      }
      started(action, res, optionsNow);
    } catch (err) {
      // A plan changes nothing: asked again by the user. A run is looked for.
      if (isAnswerLate(err)) {
        if (action === 'plan') setStartError(W.planLate);
        else setStartLate({ action, optionsNow });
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
      const found = lateStartedJob(held, 'add_nodes', startLate.action);
      if (found) {
        setStartLate(null);
        startedRef.current(startLate.action, { uuid: found.uuid, job_status: 'running' }, startLate.optionsNow);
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
  // The nodes' logins the run's cleanup and undo need again.
  const { newNodes: jobNewNodes, existingNodes: jobExistingNodes } = buildAddNodesRequest(request);
  const jobNodes = { newNodes: jobNewNodes, existingNodes: jobExistingNodes };
  // The jobs to go on with: a screen before the target, when there are any. What could not be read about them is
  // said there, or on the target without one.
  const hasJobs = unfinished.length > 0 || recentEnded.length > 0 || Boolean(groupLock);
  const showJobs = step === STEP_TARGET && !runJob && !jobsPassed && hasJobs;
  const back = () => {
    if (step === STEP_TARGET) {
      setJobsPassed(false);
      return;
    }
    // Inputs may change on the way back: the plan no longer applies.
    if (step === STEP_REQUEST) {
      setPlanJob(null);
      setPlanAgreed([]);
      setHostsEdits({});
      setPlannedWith(null);
      setStartError(null);
      setLoginFailure(null);
      setStartRefused(null);
      setDbaPasswords({});
    }
    setStep((s) => s - 1);
  };

  const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  const nodeList = (nodes) => (nodes.length ? nodes.map((node) => `${node.ssh.host.trim()} (${roleName[node.role]})`).join(', ') : W.none);
  const undoing = runJob && (runJob.phase === 'rollback' || runJob.action === 'rollback');
  const stepNames = [W.stepTarget, W.stepNewNodes, W.stepReplicas, W.stepOptions, W.stepRequest, W.stepPlan, W.stepAgree,
    undoing ? W.stepUndoProgress : W.stepProgress, W.stepResult];
  const barNames = hasJobs ? [W.stepJobs, ...stepNames] : stepNames;
  const barIndex = showJobs ? 0 : shownStep + (hasJobs ? 1 : 0);
  const currentKey = showJobs ? 'jobs' : shownStep === STEP_PROGRESS && undoing ? 'undo-progress' : STEP_KEYS[shownStep];
  const stepProps = (key, index) => ({ 'data-testid': `ha-wizard-step-${key}`, 'data-step': index });
  // The node picked on the new and the existing nodes' steps (every node at once first, for more than one existing node).
  const selNewId = selNew === 'bulk' && newNodes.length > 1 ? 'bulk' : newNodes.some((n) => n.id === selNew) ? selNew : newNodes[0]?.id;
  const selPeerId = selPeer === 'bulk' && peers.length > 1 ? 'bulk'
    : peers.some((n) => n.id === selPeer) ? selPeer : peers.length > 1 ? 'bulk' : peers[0]?.id;
  const addNewNode = () => {
    const node = { ...newSshNode(), role: 'slave' };
    setNewNodes((prev) => [...prev, node]);
    setSelNew(node.id);
  };
  const sshLabels = (hostLabel) => ({
    host: hostLabel, sshPort: L.sshPort, osUser: L.osUser, osPassword: L.osPassword, acceptFingerprint: W.acceptNodeFingerprint,
    ip: W.nodeIp, ipHint: W.nodeIpHint, ipInvalid: W.ipInvalid,
  });

  // What a start (of the plan or of the run) was refused or answered with: on the screen its button is on.
  const startNotes = (
    <>
      <BusyOwner busy={busy} W={W} />
      {loginFailure && (
        <NodeLoginFailure failure={loginFailure} causes={W.sshCauses} labels={W.sshLabels} title={W.loginFailedTitle} testId="ha-login-failed" />
      )}
      {startRefused && (
        <div className="p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid="ha-start-refused">
          <SshProblem code={startRefused.error} message={startRefused.message} hint={startRefused.error_action} causes={W.sshCauses} labels={W.sshLabels} />
        </div>
      )}
      {startLate && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-start-late">{W.startLate}</span>}
      {startError && <span className="text-13 text-rose-500" data-testid="ha-start-error">{startError}</span>}
    </>
  );

  // A plan that failed: its cause first, the node checks, the paths and ports, the differences and the host name
  // table each a part of their own (shown one at a time when there are more than one).
  const planFailed = planJob && !isJobLive(planJob) && !planReady;
  const oldRecordRows = rowsOf(planJob?.plan?.old_records ?? planJob?.old_records);
  const hostsFailed = planFailed && String(planJob.error ?? '').startsWith('hosts_') && hostsRows.length > 0;
  const failParts = !planFailed ? [] : [
    ...(planJob.error === 'busy' || jobRefusal || oldRecordRows.length > 0 || saUtilities.length > 0
      || (preflight.length === 0 && nodeChecks.length === 0 && planFailures.length > 0) ? ['cause'] : []),
    ...(nodeChecks.length > 0 ? ['nodes'] : []),
    ...(preflight.length > 0 ? ['paths'] : []),
    ...(envMismatch.length > 0 ? ['env'] : []),
    ...(hostsFailed ? ['hosts'] : []),
  ];
  const failPart = failParts.includes(planFailTab) ? planFailTab : failParts[0];
  const failShown = (part) => failPart === part;
  const planTabs = planReady ? planSectionsOf(planJob.plan) : PLAN_SECTIONS;
  const planShown = planTabs.includes(planTab) ? planTab : planTabs[0];
  // The job's parts: its replication checks on their own while it runs, and what it left after it.
  const afterParts = jobAfterParts(runJob);
  const progressTabs = afterParts.replication ? ['steps', 'log', 'replication'] : ['steps', 'log'];
  const resultTabs = ['summary', ...(afterParts.details ? ['details'] : []), ...(afterParts.after ? ['after'] : []), ...(afterParts.replication ? ['replication'] : [])];
  const progressShown = progressTabs.includes(progressTab) ? progressTab : progressTabs[0];
  const resultShown = resultTabs.includes(resultTab) ? resultTab : resultTabs[0];
  const jobViewLabels = { steps: L.jobViewSteps, log: L.jobViewLog, replication: L.jobViewReplication, summary: L.jobViewSummary, details: L.jobViewDetails, after: L.jobViewAfter };
  const planViewProps = planReady ? {
    plan: planJob.plan,
    W,
    L,
    agreed,
    onAgree: (key, on) => setPlanAgreed((prev) => (on ? [...prev, key] : prev.filter((k) => k !== key))),
    hostsEdits,
    onEditHost: editHost,
    hostsStale,
    dbaPasswords,
    onDbaPassword: (db, value) => setDbaPasswords((prev) => ({ ...prev, [db]: value })),
  } : null;
  const jobsNotes = (
    <>
      {heldError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-held-error">{W.heldJobsFailed(heldError)}</span>}
      {recordsError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-records-error">{W.recordsFailed(recordsError)}</span>}
      {goneDropped > 0 && <span className="text-13 text-slate-500" data-testid="ha-unfinished-gone">{W.goneDropped(goneDropped)}</span>}
      {statesUnread > 0 && <span className="text-13 text-rose-600 dark:text-rose-300" data-testid="ha-unfinished-unread">{W.statesUnread(statesUnread)}</span>}
    </>
  );
  const blockedText = {
    agree: W.startBlockedAgree,
    stale: W.hostsEdited,
    hosts: W.startBlockedHosts,
    'old-records': L.oldRecordsInUse,
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="pb-6 px-8" data-testid="ha-wizard-steps" data-current={currentKey} data-index={barIndex} data-jobs-read={jobsRead ? 'true' : 'false'}>
        <Steps steps={barNames} currentStep={barIndex} />
      </div>

      {showJobs && (
        <section className="flex flex-col gap-3" {...stepProps('jobs', barIndex)}>
          <UnfinishedJobs items={unfinished} onOpen={openUnfinished} canOpen={canOpenItem} W={W} L={L} nodesOf={(r) => r.newNodes} error={startError} />
          <UnfinishedJobs
            items={recentEnded} onOpen={openUnfinished} W={W} L={L} nodesOf={(r) => r.newNodes} testId="ha-recent-ended"
            title={W.recentEndedTitle} note={W.recentEndedNote} openLabel={W.recentEndedOpen}
          />
          {jobsNotes}
          {groupLock && <BusyOwner busy={{ lock_owner: { ...groupLock, status: '' }, message: '' }} W={W} testId="ha-group-lock" />}
        </section>
      )}

      {step === STEP_TARGET && !showJobs && (
        <section className="flex flex-col gap-3 text-13" {...stepProps('target', barIndex)}>
          {!hasJobs && !runJob && jobsNotes}
          <span>{W.host}: <b>{host?.alias || host?.address}</b> ({host?.address}:{host?.port})</span>
          {/* Until the unfinished jobs are read, not past here (the screen for them comes first when there are any). */}
          {!jobsRead && <span className="text-slate-500" data-testid="ha-jobs-reading">{W.readingJobs}</span>}
          {!haKnown && <span className="text-slate-500" data-testid="ha-reading">{W.readingHa}</span>}
          {haKnown && !isHaDb && <span data-testid="ha-target-mode" data-mode="single">{W.mode}: {W.modeSingle}</span>}
          {isHaDb && (
            !ha.done ? <span className="text-slate-500" data-testid="ha-reading">{W.readingHa}</span>
              : ha.error ? <span className="text-rose-500" data-testid="ha-target-error">{ha.error}</span>
                : (
                  <>
                    <span data-testid="ha-target-mode" data-mode="ha" data-role={ha.role || ''}>{W.mode}: {W.modeHa} · {W.haRole}: {ha.role || '-'}</span>
                    {runsOnHa && fromStandby && (
                      <span data-testid="ha-backup-source">{W.backupSourceNote(ha.self, masterName)}</span>
                    )}
                    {!runsOnHa && (
                      <span className="text-rose-500" data-testid="ha-target-not-allowed">{fromStandby ? W.masterNotFound : W.roleNotAllowed}</span>
                    )}
                    <Typography variant="h4">{W.haNodes}</Typography>
                    <NodeTable
                      W={W}
                      rows={[{ name: ha.self, role: ha.role, self: true }, ...ha.nodes]}
                      roleName={roleName}
                    />
                    <Typography variant="h4">{W.haDatabases}</Typography>
                    <span className="text-slate-500">{W.haDbNote}</span>
                    <DbTable
                      W={W}
                      rows={haDbNames.map((name) => ({ name, running: activeDbs.includes(name), haState: ha.modes[name] }))}
                      haState
                      empty={W.noHaDatabases}
                    />
                    {notLoggedIn.length > 0 && <span className="text-slate-500" data-testid="ha-pk-login-hint">{W.pkLoginHint(notLoggedIn.join(', '))}</span>}
                  </>
                )
          )}
          {haKnown && !isHaDb && (
            <>
              <Typography variant="h4">{W.singleDatabases}</Typography>
              <span className="text-slate-500">{W.singlePick}</span>
              <DbTable
                W={W}
                rows={allNames.map((name) => ({ name, running: activeDbs.includes(name) }))}
                picked={picked}
                onPick={togglePick}
                empty={W.noDatabases}
              />
              {picked.length > 0 && (
                <div className="flex flex-col gap-2 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-convert-plan">
                  <Typography variant="h4">{W.promoteTitle}</Typography>
                  <span className="text-amber-700 dark:text-amber-300">{W.singleWarning}</span>
                  <span>{W.haList} <b>{promo.haDatabases.join(', ')}</b></span>
                  <span>{W.restartList} <b>{listText(promo.restartDatabases, W.none)}</b></span>
                  {hasOthers && <span>{W.otherRestartList} <b>{promo.otherRunningDatabases.join(', ')}</b></span>}
                  <span>{W.singleStayList} {listText(promo.singleDatabases, W.none)}</span>
                  <Checkbox label={W.singleConfirm} checked={switchConfirmed} onChange={(e) => setSwitchConfirmed(e.target.checked)} data-testid="ha-convert-confirm" />
                  {hasOthers && <Checkbox label={W.otherConfirm} checked={otherConfirmed} onChange={(e) => setOtherConfirmed(e.target.checked)} data-testid="ha-convert-other-confirm" />}
                </div>
              )}
              {notLoggedIn.length > 0 && <span className="text-slate-500" data-testid="ha-pk-login-hint">{W.pkLoginHint(notLoggedIn.join(', '))}</span>}
            </>
          )}
        </section>
      )}

      {step === STEP_NEW_NODES && (
        <section className="flex flex-col gap-3" {...stepProps('new-nodes', barIndex)}>
          <span className="text-13 text-slate-500">{W.newNodesHint}</span>
          <SshNodePager
            nodes={newNodes}
            selected={selNewId}
            onSelect={setSelNew}
            testId="ha-new-nodes"
            itemKey={(node, index) => String(index + 1)}
            itemLabel={(node, index) => node.ssh.host.trim() || W.newNodeTitle(index + 1)}
            bulk={newNodes.length > 1 ? <BulkSshTools hostUid={hostUid} nodes={newNodes} setNodes={setNewNodes} W={W} L={L} testId="ha-bulk-new" /> : null}
            renderCard={(node, index) => (
              <div className="flex flex-col gap-2" data-testid={`ha-new-node-${index + 1}`}>
                <div className="flex items-center gap-2 text-13">
                  <span>{W.role}:</span>
                  {ROLES.map((role) => (
                    <Button
                      key={role}
                      size="sm"
                      variant={node.role === role ? 'primary' : 'secondary'}
                      onClick={() => patchIn(setNewNodes, node.id)({ role })}
                      aria-pressed={node.role === role}
                      data-testid={`ha-new-node-${index + 1}-role-${role}`}
                    >
                      {roleName[role]}
                    </Button>
                  ))}
                </div>
                <SshTargetCard
                  hostUid={hostUid}
                  node={node}
                  onChange={patchIn(setNewNodes, node.id)}
                  onRemove={newNodes.length > 1 ? () => setNewNodes((prev) => prev.filter((n) => n.id !== node.id)) : undefined}
                  L={L}
                  labels={sshLabels(W.newNodeHost)}
                  causes={W.sshCauses}
                  sshLabels={W.sshLabels}
                  testId={`ha-new-node-${index + 1}-ssh`}
                />
              </div>
            )}
            listFooter={<Button variant="secondary" onClick={addNewNode} data-testid="ha-new-node-add">{W.addNewNode}</Button>}
          />
          {/* A node's name that is not its uname -n holds Next back: said here, also while another node is shown. */}
          {newNodes.map((node, index) => nameMismatch(node) && (
            <span key={node.id} className="text-13 text-rose-500" data-testid={`ha-new-node-${index + 1}-name-mismatch`}>
              {node.ssh.host.trim()}: {W.slaveNameMismatch(node.check.remote_hostname)}
            </span>
          ))}
          {problem === 'duplicate' && <span className="text-13 text-rose-500" data-testid="ha-new-nodes-duplicate">{W.problemDuplicate}</span>}
          {problem === 'taken' && <span className="text-13 text-rose-500" data-testid="ha-new-nodes-taken">{W.problemTaken}</span>}
        </section>
      )}

      {step === STEP_EXISTING && (
        <section className="flex flex-col gap-3" {...stepProps('existing', barIndex)}>
          <span className="text-13 text-slate-500">{W.peerHint}</span>
          {peers.length === 0 && <span className="text-13 text-slate-500">{W.noPeers}</span>}
          {peers.length > 0 && (
            <SshNodePager
              nodes={peers}
              selected={selPeerId}
              onSelect={setSelPeer}
              testId="ha-peers"
              bulk={peers.length > 1 ? <BulkSshTools hostUid={hostUid} nodes={peers} setNodes={setPeers} W={W} L={L} testId="ha-bulk-existing" /> : null}
              renderCard={(node) => (
                <SshTargetCard
                  hostUid={hostUid}
                  title={W.peerTitle(roleName[node.role])}
                  node={node}
                  onChange={patchIn(setPeers, node.id)}
                  hostLocked={node.locked}
                  L={L}
                  labels={sshLabels(W.peerHost)}
                  causes={W.sshCauses}
                  sshLabels={W.sshLabels}
                  testId={`ha-peer-${node.ssh.host.trim()}`}
                />
              )}
            />
          )}
        </section>
      )}

      {step === STEP_OPTIONS && (
        <section className="flex flex-col gap-3" {...stepProps('options', barIndex)}>
          <Checkbox label={L.startHa} checked={options.startHa} onChange={(e) => setOptions((prev) => ({ ...prev, startHa: e.target.checked }))} data-testid="ha-option-start-ha" />
          {!isHaDb && (
            <Checkbox label={W.rollbackConvert} checked={options.rollbackConvert} onChange={(e) => setOptions((prev) => ({ ...prev, rollbackConvert: e.target.checked }))} data-testid="ha-option-rollback-convert" />
          )}
          <div className="flex flex-col gap-2 text-13" data-testid="ha-name-resolution">
            <Typography variant="h4">{W.nameResTitle}</Typography>
            <div className="flex items-center gap-2">
              {NAME_RESOLUTIONS.map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={options.nameResolution === key ? 'primary' : 'secondary'}
                  onClick={() => setOptions((prev) => ({ ...prev, nameResolution: key }))}
                  aria-pressed={options.nameResolution === key}
                  data-testid={`ha-name-resolution-${key}`}
                >
                  {W.nameResOption[key]}
                </Button>
              ))}
            </div>
            <span className="text-slate-500">{W.nameResNote[options.nameResolution]}</span>
            {isHaDb && options.nameResolution === 'cubrid_hosts' && <span className="text-slate-500">{W.nameResExistingNote}</span>}
          </div>
          <div className="flex flex-col gap-2 text-13" data-testid="ha-service-heartbeat">
            <Typography variant="h4">{W.serviceHbTitle}</Typography>
            <div className="flex items-center gap-2">
              {SERVICE_HB.map((on) => (
                <Button
                  key={String(on)}
                  size="sm"
                  variant={options.serviceHeartbeat === on ? 'primary' : 'secondary'}
                  onClick={() => setOptions((prev) => ({ ...prev, serviceHeartbeat: on }))}
                  aria-pressed={options.serviceHeartbeat === on}
                  data-testid={`ha-service-heartbeat-${on ? 'yes' : 'no'}`}
                >
                  {W.serviceHbOption[on ? 'yes' : 'no']}
                </Button>
              ))}
            </div>
            <span className="text-slate-500">{W.serviceHbNote[options.serviceHeartbeat ? 'yes' : 'no']}</span>
            <span className="text-slate-500">{W.serviceHbScope}</span>
          </div>
          <div className="w-72" data-testid="ha-transfer-limit">
            <Input
              label={W.transferLimit}
              value={options.transferLimit}
              onChange={(e) => setOptions((prev) => ({ ...prev, transferLimit: e.target.value }))}
              inputMode="numeric"
              error={transferLimitOk(options.transferLimit) ? undefined : W.transferLimitInvalid}
              data-testid="ha-transfer-limit-input"
            />
          </div>
        </section>
      )}

      {step === STEP_REQUEST && (
        <section
          className="flex flex-col gap-3"
          {...stepProps('request', barIndex)}
          data-plan={!planJob ? 'none' : isJobLive(planJob) ? 'running' : planReady ? 'ready' : 'failed'}
        >
          <span className="text-13">{W.summaryNew(nodeList(newNodes))}</span>
          <span className="text-13">{W.summaryPeers(nodeList(peers))}</span>
          <span className="text-13">
            {W.planNameRes(W.nameResOption[options.nameResolution])} · {W.transferLimit}: {String(options.transferLimit).trim()}
            {' · '}{W.serviceHbTitle}: {W.serviceHbOption[options.serviceHeartbeat ? 'yes' : 'no']}
          </span>
          {!isHaDb && (
            <span className="text-13 text-amber-700 dark:text-amber-300">{W.promoteTitle}: {W.singleWarning} {W.restartList} {listText(promo.restartDatabases, W.none)}</span>
          )}
          <details className="text-13" data-testid="ha-request-preview">
            <summary className="cursor-pointer text-slate-500">{W.requestPreview}</summary>
            <pre className="font-mono text-12 bg-slate-100 dark:bg-white/5 p-3 rounded overflow-auto max-h-64">
              {JSON.stringify(summarizeRequest(request), null, 2)}
            </pre>
          </details>
          <span className="text-13 text-slate-500">{W.planHint}</span>
          {planJob && isJobLive(planJob) && (
            <span className="text-13 text-amber-600" data-testid="ha-plan-running">
              {W.planRunning}{planJob.step_no && planJob.step_count ? ` (${L.stepOf(planJob.step_no, planJob.step_count)})` : ''}
            </span>
          )}
          {planFailed && (
            <div className="flex flex-col gap-2 text-13 p-3 rounded border border-rose-300 bg-rose-50 dark:bg-rose-500/10" data-testid="ha-plan-failed" data-error={planJob.error ?? ''}>
              <span className="text-rose-600 dark:text-rose-300">
                {W.planFailed}: {planJob.error || planJob.job_status}
                {/* The failed step's own detail says it per node below; the message only when no step does. */}
                {planFailures.length === 0 && envMismatch.length === 0 && !jobRefusal && planJob.message ? `: ${planJob.message}` : ''}
              </span>
              {failParts.length > 1 && (
                <HaSubViewTabs view={failPart} onView={setPlanFailTab} views={failParts} labels={W.planFailTabs} testId="ha-plan-failed-view" />
              )}
              {failShown('cause') && (
                <>
                  {planJob.error === 'busy' && <BusyOwner busy={planJob} W={W} testId="ha-plan-busy" />}
                  {jobRefusal && (
                    <SshProblem code={jobRefusal.error} message={jobRefusal.message} hint={jobRefusal.error_action} causes={W.sshCauses} labels={W.sshLabels} testId="ha-plan-refusal" />
                  )}
                  <OldRecords rows={planJob.plan?.old_records ?? planJob.old_records} L={L} testId="ha-plan-old-records" />
                  {saUtilities.length > 0 && (
                    <div className="flex flex-col gap-0.5" data-testid="ha-plan-sa-utilities">
                      <span className="font-medium">{L.saUtilitiesTitle}</span>
                      {saUtilities.map((x) => <span key={x} className="font-mono break-all">{x}</span>)}
                    </div>
                  )}
                  {preflight.length === 0 && nodeChecks.length === 0 && planFailures.map((f) => {
                    // A node check that failed on ssh: the cause and what to do, for that node.
                    const sshCode = f.error || planJob.error;
                    if (f.id === 'node_check' && W.sshCauses[sshCode]) {
                      return (
                        <SshProblem
                          key={f.no}
                          node={f.node}
                          code={sshCode}
                          message={f.detail}
                          hint={planJob.error_action}
                          causes={W.sshCauses}
                          labels={W.sshLabels}
                          testId={`ha-plan-failed-${f.node || 'local'}`}
                        />
                      );
                    }
                    const problems = pathProblems(f.detail);
                    return (
                      <div key={f.no} className="flex flex-col gap-1" data-testid={`ha-plan-failed-${f.node || 'local'}`}>
                        <span><b className="font-mono">{f.node || host?.alias || '-'}</b> · {stepTitle(f, L.stepTitles)}</span>
                        {problems ? (
                          <table className="w-fit border-collapse">
                            <tbody>
                              {problems.map((p) => (
                                <tr key={p.path}>
                                  <td className="py-0.5 pr-6 font-mono">{p.path}</td>
                                  <td className={`py-0.5 pr-6 ${STATE_STYLE.failed}`}>{p.why}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ) : (
                          <span className={`font-mono break-all ${STATE_STYLE.failed}`}>{f.detail || f.state}</span>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
              {failShown('nodes') && nodeChecks.map((c) => (
                <SshProblem
                  key={c.node}
                  node={c.node}
                  code={c.code}
                  message={c.message}
                  hint={c.action}
                  causes={W.sshCauses}
                  labels={W.sshLabels}
                  testId={`ha-plan-node-check-${c.node}`}
                />
              ))}
              {failShown('paths') && (
                <table className="w-fit border-collapse" data-testid="ha-plan-preflight">
                  <tbody>
                    {preflight.map((p) => (
                      <tr key={`${p.node}|${p.path}|${p.reason}`} data-testid={`ha-plan-preflight-${p.node}`}>
                        <td className="py-0.5 pr-6 font-mono font-bold">{p.node || host?.alias || '-'}</td>
                        <td className="py-0.5 pr-6 font-mono break-all">{p.path || '-'}</td>
                        <td className={`py-0.5 pr-6 ${STATE_STYLE.failed}`}>{W.preflightReason[p.reason] ?? p.reason}</td>
                        <td className="py-0.5 pr-6 text-slate-500 break-all">
                          {p.reason === 'port_blocked' && typeof p.detail === 'string'
                            ? p.detail.split(';').map((x) => x.trim()).filter(Boolean).map((x) => <span key={x} className="block">{x}</span>)
                            : p.detail}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {failShown('env') && (
                <DiffTable
                  rows={envMismatch}
                  title={W.envMismatchTitle}
                  keyLabel={W.colItem}
                  note={W.envMismatchNote}
                  W={W}
                  tone="rose"
                  testId="ha-plan-env-mismatch"
                />
              )}
              {failShown('hosts') && (
                <div className="flex flex-col gap-2 pt-2" data-testid="ha-plan-failed-hosts">
                  <span className="text-amber-700 dark:text-amber-300">{W.hostsFailedNote}</span>
                  <HostsTable rows={hostsRows} W={W} edits={hostsEdits} onEdit={editHost} stale={hostsStale} testId="ha-plan-failed-hosts-table" />
                </div>
              )}
            </div>
          )}
          {startNotes}
        </section>
      )}

      {step === STEP_PLAN && planReady && (
        <section className="flex flex-col gap-3" {...stepProps('plan', barIndex)} data-tab={planShown}>
          <HaSubViewTabs view={planShown} onView={setPlanTab} views={planTabs} labels={W.planTabs} testId="ha-plan-view" />
          <PlanView {...planViewProps} section={planShown} />
        </section>
      )}

      {step === STEP_AGREE && planReady && (
        <section className="flex flex-col gap-3" {...stepProps('agree', barIndex)}>
          <PlanView {...planViewProps} section="agree" />
          <AutoRollbackOption
            info={planJob.plan.auto_rollback}
            checked={options.autoRollback}
            onChange={(on) => setOptions((prev) => ({ ...prev, autoRollback: on }))}
            W={W}
            disabled={waiting}
          />
          {autoRollbackUnsupported && autoRollbackDroppedFor === planJob.uuid && (
            <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-auto-rollback-dropped">{W.autoRollbackDropped}</span>
          )}
          {startNotes}
        </section>
      )}

      {/* One progress for both steps: its state (an undo's agreements, a request on its way) stays when the step changes. */}
      {shownStep >= STEP_PROGRESS && runJob && (
        <section className="flex flex-col gap-3" {...stepProps(currentKey, barIndex)}>
          {resumed?.noRecord && <span className="text-13 text-amber-700 dark:text-amber-300" data-testid="ha-no-record">{W.unfinishedNoRecordNote}</span>}
          {resumed && recordsError && <span className="text-13 text-rose-600 dark:text-rose-300 break-all" data-testid="ha-records-error-progress">{W.recordsFailed(recordsError)}</span>}
          <HaJobProgress
            hostUid={hostUid}
            W={W}
            job={runJob}
            setJob={setRunJob}
            L={L}
            promoting={resumed ? true : !isHaDb}
            causes={W.sshCauses}
            sshLabels={W.sshLabels}
            cleanupNodes={resumed ? [] : jobNodes.newNodes}
            rollbackNodes={resumed ? (resumed.noRecord || resumed.saved ? null : { newNodes: resumed.newNodes, existingNodes: resumed.existingNodes }) : jobNodes}
            passwordsKnown={!resumed}
            recovery={recovery}
            view={shownStep === STEP_RESULT ? resultShown : progressShown}
            lead={shownStep === STEP_RESULT ? (
              <>
                <HaSubViewTabs view={resultShown} onView={setResultTab} views={resultTabs} labels={jobViewLabels} />
                <Button size="sm" variant="secondary" onClick={() => setProgressViewOf(endKey)} data-testid="ha-wizard-view-progress">{W.viewProgress}</Button>
              </>
            ) : (
              <>
                <HaSubViewTabs view={progressShown} onView={setProgressTab} views={progressTabs} labels={jobViewLabels} />
                {endKey && <Button size="sm" variant="secondary" onClick={() => setProgressViewOf(null)} data-testid="ha-wizard-view-result">{W.viewResult}</Button>}
              </>
            )}
          />
        </section>
      )}

      {shownStep < STEP_PROGRESS && (
        <div className="flex items-start gap-2">
          <Button
            variant="secondary"
            onClick={back}
            disabled={showJobs || (step === STEP_TARGET && !hasJobs) || waiting || isJobLive(planJob)}
            data-testid="ha-wizard-prev"
          >
            {W.prev}
          </Button>
          {(showJobs || step < STEP_AGREE) && (
            <Button
              onClick={() => (showJobs ? setJobsPassed(true) : setStep((s) => s + 1))}
              disabled={!showJobs && (!stepOk[step] || (step === STEP_TARGET && !jobsRead))}
              data-testid="ha-wizard-next"
            >
              {W.next}
            </Button>
          )}
          {step === STEP_REQUEST && (
            <Button variant="secondary" onClick={() => startJob('plan')} disabled={waiting || isJobLive(planJob) || hosts.invalid.length > 0} data-testid="ha-wizard-get-plan">
              {planJob ? W.planAgain : W.getPlan}
            </Button>
          )}
          {(step === STEP_PLAN || step === STEP_AGREE) && (
            <Button
              variant="secondary"
              onClick={() => { setStep(STEP_REQUEST); startJob('plan'); }}
              disabled={waiting || isJobLive(planJob) || hosts.invalid.length > 0}
              data-testid="ha-wizard-plan-again"
            >
              {W.planAgain}
            </Button>
          )}
          {step === STEP_AGREE && (
            <>
              <Button onClick={() => startJob('run')} disabled={waiting || !canRun} data-testid="ha-wizard-start">{L.run}</Button>
              {startBlocked.length > 0 && (
                <div className="flex flex-col gap-0.5 text-13 text-amber-700 dark:text-amber-300 self-center" data-testid="ha-wizard-start-blocked" data-reasons={startBlocked.join(' ')}>
                  {startBlocked.filter((reason) => blockedText[reason]).map((reason) => (
                    <span key={reason} className="flex items-center gap-2" data-testid={`ha-wizard-start-blocked-${reason}`}>
                      {blockedText[reason]}
                      {/* The host name table's IPs are corrected on the plan's own part. */}
                      {(reason === 'stale' || reason === 'hosts') && (
                        <Button size="sm" variant="secondary" onClick={() => { setPlanTab('hosts'); setStep(STEP_PLAN); }} data-testid={`ha-wizard-start-blocked-${reason}-fix`}>
                          {W.toHostsTab}
                        </Button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const listText = (names, none) => (Array.isArray(names) && names.length ? names.join(', ') : none);

/** The HA group's nodes in step one: name and role, this host marked. */
function NodeTable({ W, rows, roleName }) {
  const cell = 'py-1 pr-6';
  return (
    <table className="w-fit border-collapse">
      <thead>
        <tr className="text-left text-slate-500">
          <th className={`${cell} font-medium`}>{W.colNode}</th>
          <th className={`${cell} font-medium`}>{W.role}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-target-node-${row.name}`}>
            <td className={`${cell} font-mono`}>{row.name}{row.self ? ` (${W.thisHost})` : ''}</td>
            <td className={cell}>{roleName[row.role] ?? row.role ?? '-'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The databases of step one. HA: name, running, HA state. Single: a checkbox
 * per database (its label is the name; a stopped one can be picked too), running.
 */
function DbTable({ W, rows, haState = false, picked, onPick, empty }) {
  if (rows.length === 0) return <span className="text-slate-500">{empty}</span>;
  const cell = 'py-1 pr-6';
  return (
    <table className="w-fit border-collapse">
      <thead>
        <tr className="text-left text-slate-500">
          <th className={`${cell} font-medium`}>{W.colDatabase}</th>
          <th className={`${cell} font-medium`}>{W.colRunning}</th>
          {haState && <th className={`${cell} font-medium`}>{W.colHaState}</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-target-db-${row.name}`}>
            <td className={`${cell} font-mono`}>
              {onPick
                ? <Checkbox label={row.name} checked={picked.includes(row.name)} onChange={onPick(row.name)} data-testid={`ha-target-db-${row.name}-pick`} />
                : row.name}
            </td>
            <td className={`${cell} ${row.running ? 'text-emerald-600' : 'text-slate-400'}`}>{row.running ? W.running : W.stopped}</td>
            {haState && <td className={cell}>{row.haState || '-'}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
