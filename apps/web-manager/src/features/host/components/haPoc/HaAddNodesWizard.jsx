import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector, useStore } from 'react-redux';
import { hostApi } from '../../hostApi';
import { dbKey } from '../../../database/dbKey';
import { fetchDatabaseStartInfo } from '../../../database/databaseSlice';
import { monitoringApi } from '../../../server/monitoringApi';
import { extractHaHeartbeatNodes, getHaDbServerModes } from '../../haPeerUtils';
import { RadioGroup } from '../../../../components/ds/forms/Radio';
import { Button } from '../../../../components/ds/foundation/Button';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { Steps } from '../../../../components/ds/layout/Steps';
import { useCM } from '../../../../constants/useCM';
import { useLatestRef } from '../../../../infrastructure/hooks/useLatestRef';
import SshTargetCard from './SshTargetCard';
import SshNodePager from './SshNodePager';
import HaSubViewTabs from './HaSubViewTabs';
import { LATE_LOOKUP_MS, LATE_LOOKUP_STEP_MS, NOT_WATCHED, STATE_STYLE, causeOnlyText, errorText, isAnswerLate, lateStartedJob, oldRecordsInUse, recordStates, recentEndedOf, isJobGone, isJobLive, isPlanJob, isUnfinishedJob, jobNotes, unfinishedFromHeld, isSshConfirmed, jobAfterParts, newSshNode, nodeIpOk, pathProblems, rowsOf, sshNodeMark, sshTarget, stepTitle, jobViewFills } from './haPocShared';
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
import HaCheckResult from './HaCheckResult';
import { useHaJobPolling } from './useHaJobPolling';
import { buildAddNodesRequest, convertPlan, hostsEntriesFrom, jobBody, newNodesProblem, summarizeRequest } from './addNodesRequest';
import { checkPassed, checkShown, followCheck, notRunShown } from './haCheckJob';
import { Notice, State } from './haParts';
import { ControlField, Dot, SummaryStrip } from './wizardParts';
import { HaTarget, OptionsTable, RequestTables, SingleTarget } from './wizardSteps';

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
// start, progress, result. The target, each node and the options are checked
// on their own step (a check is a job of its own, one at a time, and what it
// finds does not hold Next back); passwords stay in this state and go only
// into the requests. Once the run
// starts, the job's state picks the step: progress while it (or its undo)
// goes on, the result once it ends, where the progress can be looked at
// again. The steps before it are not gone back to.
// CMS (ha_task, job add_nodes: a script and the API that runs it) first makes a plan
// (every node checked, the roles, what changes, the databases that restart,
// the steps), changing nothing; it is read, the confirmations it asks for
// are given, and only then the run starts. Going back keeps the plan; it is
// dropped only once what it was asked with has changed.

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
const TRANSFER_LIMIT_DEFAULT = '16';
/** The transfer limit as typed: a whole number of MB/s, 0 for none (CMS takes up to five digits). */
const transferLimitOk = (text) => /^\d{1,5}$/.test(String(text).trim());
// From how many nodes on the summary under the steps counts them instead of naming each.
const SUMMARY_NAMES = 2;

/** A node's role in the group from its heartbeat state; a node down shows as unknown, so it counts as a slave. */
const roleOf = (node) => {
  const state = (node.state || '').trim().toLowerCase();
  return state === 'replica' || state === 'master' ? state : 'slave';
};

/**
 * `buttonRow`: the window's button row (its element), where this wizard puts its buttons; null until the window has
 * it; without the prop they follow the step.
 */
export default function HaAddNodesWizard({ hostUid, onRunChange, onStartingRun, resumeUuid, savedJob, buttonRow }) {
  const CM = useCM();
  const L = CM.haSlavePoc;
  const W = CM.haAddSlave;
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === hostUid));
  // ha_db_list from cubrid_ha.conf (undefined until this host's start info is read).
  const haDbNamesRead = useSelector((state) => state.database.haDbNamesByHost?.[hostUid]);
  const databasesRead = useSelector((state) => state.database.databasesByHost?.[hostUid] ?? NONE);
  const activeDbsRead = useSelector((state) => state.database.activeDatabasesByHost?.[hostUid] ?? NONE);
  const loggedIn = useSelector((state) => state.database.loggedInDatabases ?? NONE);
  const listsRead = haDbNamesRead !== undefined;
  const connected = useSelector((state) => (state.host.authorizedHosts ?? NONE).includes(hostUid));
  // The wizard goes on with the host's lists as last read: the app clears every host's lists when a host's login is
  // revoked (an expired session that logs in again, another host disconnected), and what was typed, checked and
  // planned here is of the lists it had.
  const [lists, setLists] = useState({ haDbNames: haDbNamesRead, databases: databasesRead, activeDbs: activeDbsRead });
  if (listsRead && (lists.haDbNames !== haDbNamesRead || lists.databases !== databasesRead || lists.activeDbs !== activeDbsRead)) {
    setLists({ haDbNames: haDbNamesRead, databases: databasesRead, activeDbs: activeDbsRead });
  }
  const { haDbNames, databases, activeDbs } = lists;
  const haKnown = haDbNames !== undefined;
  const isHaDb = haKnown && haDbNames.length > 0;

  // `savedJob`: this host's last ended job as this browser kept it, shown as its result only (nothing is asked
  // of CMS for it, and its undo is not offered: what CMS has now may differ).
  const saved = Boolean(savedJob);
  const [step, setStep] = useState(saved ? STEP_PROGRESS : STEP_TARGET);
  // This host's start info, asked for here while the store has none: no screen has read it yet (the wizard opened
  // from the host's menu before the host was selected), or the app cleared it (the wizard goes on with the lists
  // it kept until the new ones come, and asks once the host is connected: a login revoked for an expired session is
  // asked nothing before it logged in again). Once each time, and again only when the user asks (`targetAsks`,
  // which the read of the HA nodes follows too). `startInfoEnd`: a read that ended without giving the list
  // ({ reason }: '' when it answered and the list still was not taken, the host closed since).
  const dispatch = useDispatch();
  const store = useStore();
  const [startInfoEnd, setStartInfoEnd] = useState(null);
  const [targetAsks, setTargetAsks] = useState(0);
  const awaitsLogin = haKnown && !connected;
  useEffect(() => {
    if (listsRead || saved || awaitsLogin) return undefined;
    let cancelled = false;
    dispatch(fetchDatabaseStartInfo({ hostUid, isBackground: true })).unwrap()
      .then(() => '', (err) => (typeof err === 'string' ? err : errorText(err)))
      .then((reason) => {
        if (!cancelled && store.getState().database.haDbNamesByHost?.[hostUid] === undefined) setStartInfoEnd({ reason });
      });
    return () => { cancelled = true; };
  }, [dispatch, store, hostUid, listsRead, awaitsLogin, saved, targetAsks]);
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
  // nameResolution: null (the script decides: the group's way, cubrid_hosts.conf for a promotion) or 'cubrid_hosts'.
  const [options, setOptions] = useState({
    startHa: true, rollbackConvert: false, nameResolution: null, transferLimit: TRANSFER_LIMIT_DEFAULT, serviceHeartbeat: true,
    autoRollback: false,
  });
  // The host name table's IPs the user typed ({ name: text }), and what the last plan was asked with (its request).
  const [hostsEdits, setHostsEdits] = useState({});
  const [plannedWith, setPlannedWith] = useState(null);
  // The checks of this host and of the options: { running, report | notRun, sig } (sig: what it was asked with).
  const [hostCheck, setHostCheck] = useState(null);
  const [optionsCheck, setOptionsCheck] = useState(null);
  // Gone with the window: a check still followed then shows nothing.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  // The plan job, then the run's; and the confirmations given on the plan.
  const [planJob, setPlanJob] = useState(null);
  const [planAgreed, setPlanAgreed] = useState([]);
  const [runJob, setRunJob] = useState(savedJob ?? null);
  // The action (plan or run) whose start request is on its way.
  const [starting, setStarting] = useState(null);
  const [startError, setStartError] = useState(null);
  // A run whose start answer came late: looked for in CMS's list of HA jobs ({ action, optionsNow, unkept }).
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
  // This host's runs that ended unwell with no undo left in the last day (undone with warnings): CMS does not
  // list them, so their result is offered here.
  const [recentEnded, setRecentEnded] = useState([]);
  // Runs of this host's records CMS no longer has, found by the list (told once: their records are marked so).
  const [goneDropped, setGoneDropped] = useState(0);
  // Runs of this host's records whose state could not be read: they may have something left to undo.
  const [statesUnread, setStatesUnread] = useState(0);
  // CMS could not give its list of running jobs (its jobs folder unreadable): its words, not an empty list.
  const [heldError, setHeldError] = useState(null);
  // NCA's records of this host's runs could not be read (shown, not taken as none).
  const [recordsError, setRecordsError] = useState(null);
  const [resumed, setResumed] = useState(saved ? { uuid: savedJob.uuid, newNodes: [], existingNodes: [], saved: true } : null);
  // This host's jobs looked up (CMS's running jobs, NCA's records): until then the jobs screen may still come.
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

  // CMS lists the jobs running on the host. One that ended (or was killed) with what it changed left is found by
  // this NCA's records and each one's state (as are all of them without CMS's list).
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
        // Ended meanwhile, or a plan (not a run): told with its state as asked here (no log), not shown.
        if (isPlanJob(status) || !isJobLive({ ...status, uuid: resumeUuid })) {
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
  }, [hostUid, isHaDb, saved, targetAsks]);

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

  // Each new node's name is also its address: it must be that server's hostname, once, and new to the group.
  const nameMismatch = (node) => {
    const found = node.check?.report?.info?.hostname;
    return Boolean(found) && found !== node.ssh.host.trim();
  };
  const problem = newNodesProblem(newNodes, [ha.self, ...ha.nodes.map((node) => node.name)].filter(Boolean));
  // The databases the job covers, also the ones to look for tables without a primary key in.
  const targetDbs = isHaDb ? haDbNames : promo.haDatabases;
  const notLoggedIn = targetDbs.filter((name) => !loggedIn.includes(dbKey(hostUid, name)));
  // The host name table of the options' check, and the IPs typed into it.
  const hosts = hostsEntriesFrom(hostsEdits);
  const editHost = (name, text) => setHostsEdits((prev) => {
    const next = { ...prev };
    if (text === null) delete next[name];
    else next[name] = text;
    return next;
  });
  const stepOk = {
    [STEP_TARGET]: targetOk,
    [STEP_NEW_NODES]: !problem && newNodes.every((node) => isSshConfirmed(node) && !nameMismatch(node) && nodeIpOk(node)),
    [STEP_EXISTING]: peers.every((node) => isSshConfirmed(node) && nodeIpOk(node)),
    [STEP_OPTIONS]: transferLimitOk(options.transferLimit) && hosts.invalid.length === 0,
  };
  const request = { single: !isHaDb, dbNames: promo.haDatabases, checkDbNames: targetDbs, newNodes, peers, options, hostsEntries: hosts.entries };
  // What a plan or the options' check is asked with, apart from the automatic undo (chosen after the plan, and sent
  // with the run): `opts` are the options.
  const askedWith = (opts) => ({ ...request, options: { ...opts, autoRollback: false } });
  const planSignature = JSON.stringify(buildAddNodesRequest(askedWith(options)));
  // The plan no longer says what the job would do once what it was asked with has changed: dropped, with what was
  // agreed on it. The checks of the steps before stay.
  if (planJob && !isJobLive(planJob) && plannedWith !== planSignature) {
    setPlanJob(null);
    setPlanAgreed([]);
    setDbaPasswords({});
  }

  // A step's check, followed to its end; while it runs the result before it stays under the cover.
  const runCheck = async (setCheck, start, sig) => {
    setCheck((prev) => ({ ...prev, running: true }));
    let out;
    try {
      out = await followCheck(hostUid, await start(), () => !alive.current);
    } catch (err) {
      out = { notRun: { message: errorText(err) } };
    }
    if (out && alive.current) setCheck({ ...out, sig });
  };
  // This host's check: by itself once on an HA node; on a single server asked for, with the databases picked.
  const hostCheckBody = { ...(isHaDb ? {} : { dbNames: promo.haDatabases }), ...(targetDbs.length > 0 ? { checkDbNames: targetDbs } : {}) };
  const hostCheckSig = JSON.stringify(hostCheckBody);
  const checkHost = () => runCheck(setHostCheck, () => hostApi.haAddNodesCheckServer(hostUid, hostCheckBody), hostCheckSig);
  const checkHostRef = useLatestRef(checkHost);
  // A single server's check is of the databases picked then: another pick, and it no longer shows.
  const hostCheckShown = hostCheck && (isHaDb || hostCheck.running || hostCheck.sig === hostCheckSig) ? hostCheck : null;
  // The options' check, with every node given: by itself on coming to the step with something changed since.
  const optionsBody = jobBody(request);
  const optionsSigOf = (opts) => JSON.stringify(jobBody(askedWith(opts)));
  const optionsSig = optionsSigOf(options);
  const checkOptions = () => runCheck(setOptionsCheck, () => hostApi.haAddNodesCheckOptions(hostUid, optionsBody), optionsSig);
  const checkOptionsRef = useLatestRef({ run: checkOptions, due: stepOk[STEP_OPTIONS] && optionsCheck?.sig !== optionsSig && !optionsCheck?.running });
  // Another way picked for the host names is checked at once: what it decides and its host name table follow it.
  useEffect(() => {
    if (step === STEP_OPTIONS && checkOptionsRef.current.due) checkOptionsRef.current.run();
  }, [step, options.nameResolution, checkOptionsRef]);
  const optionsInfo = optionsCheck?.report?.info ?? {};
  // A step with a check goes on only once the check its section shows has passed (stepOk: what is typed and picked).
  const checkOk = {
    [STEP_TARGET]: checkPassed(hostCheckShown),
    [STEP_NEW_NODES]: newNodes.every((node) => checkPassed(node.check)),
    [STEP_EXISTING]: peers.every((node) => checkPassed(node.check)),
    [STEP_OPTIONS]: checkPassed(optionsCheck),
  };
  // The way picked here: cubrid_hosts.conf asked for, else the one the script takes by itself (once the check said it).
  // Not picked while the check goes on (its answer would be of the pick before), nor before one said the script's way.
  const nameRes = {
    auto: optionsInfo.name_resolution_auto,
    picked: options.nameResolution ?? optionsInfo.name_resolution_auto,
    decided: optionsInfo.name_resolution,
    fullRestart: optionsInfo.full_restart === true,
    locked: Boolean(optionsCheck?.running) || !optionsInfo.name_resolution_auto,
  };
  // The way asked for became the script's own (other nodes): nothing is asked for any more. The check just made
  // says the same without it, and stands.
  if (options.nameResolution && options.nameResolution === nameRes.auto && optionsCheck.sig === optionsSig && !optionsCheck.running) {
    const unasked = { ...options, nameResolution: null };
    setOptions(unasked);
    setOptionsCheck({ ...optionsCheck, sig: optionsSigOf(unasked) });
  }
  const pickNameRes = (key) => {
    setOptions((prev) => ({ ...prev, nameResolution: key === 'cubrid_hosts' && nameRes.auto !== 'cubrid_hosts' ? 'cubrid_hosts' : null }));
    // The IPs typed were for the other way's table.
    setHostsEdits({});
  };

  /**
   * A node's connection check, one round (`withKey`: the second, with the key confirmed and the password): the
   * first answers with the node's key; the second logs in and starts the node's check, followed to its end.
   * An answer that comes after the node's inputs changed is of another node or account, and is dropped.
   */
  const checkNode = (setNodes, isNew) => async (node, withKey = false) => {
    // The window is gone (the rest of a check of every node): nothing more is asked.
    if (!alive.current) return;
    const asked = node.ssh;
    const patch = (change) => setNodes((prev) => prev.map((n) => {
      if (n.id !== node.id) return n;
      return n.ssh !== asked ? { ...n, checking: false } : { ...n, ...change };
    }));
    patch(withKey ? { checking: true } : { checking: true, accepted: false });
    let check;
    try {
      const res = await hostApi.haAddNodesCheckNode(hostUid, {
        ...sshTarget(asked),
        ...(isNew ? { role: node.role } : {}),
        ...(isHaDb ? {} : { dbNames: promo.haDatabases }),
        ...(withKey ? { osPassword: asked.osPassword, hostKeyFingerprint: node.check.hostkey_sha256 } : {}),
      });
      if (res?.result) {
        check = res;
      } else {
        const out = await followCheck(hostUid, res, () => !alive.current);
        if (!out) return;
        // Logged in and checked only with the check's result: without one (refused, its state not read) the node is
        // not confirmed, and its key stays to confirm again.
        check = {
          hostkey_type: res?.hostkey_type ?? node.check?.hostkey_type,
          hostkey_sha256: res?.hostkey_sha256 ?? node.check?.hostkey_sha256,
          ...out,
          ...(out.report ? { result: 'ok' } : {}),
        };
      }
    } catch (err) {
      check = { error: errorText(err) };
    }
    if (alive.current) patch({ checking: false, check, ...(withKey && check.result !== 'ok' ? { accepted: false } : {}) });
  };
  const acceptKey = (setNodes, isNew) => (node) => (on) => {
    setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, accepted: on } : n)));
    if (on && node.check?.hostkey_sha256) checkNode(setNodes, isNew)(node, true);
  };
  // The host runs one check at a time: while one goes on, no other is started and the step is not left.
  const checking = Boolean(hostCheck?.running) || Boolean(optionsCheck?.running) || [...newNodes, ...peers].some((node) => node.checking);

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
  // Not while an earlier node's replication still runs on its records (CMS refuses it: old_records_in_use).
  const canRun = Boolean(planReady) && required.every((key) => agreed.includes(key)) && !runJob && !oldRecordsInUse(planJob.plan.old_records);
  const dbaNeeded = planReady && Array.isArray(planJob.plan.dba_password_needed) ? planJob.plan.dba_password_needed : [];
  stepOk[STEP_REQUEST] = Boolean(planReady) && !isJobLive(planJob);
  stepOk[STEP_PLAN] = Boolean(planReady);
  // A plan that came is read at once; without one (asked again, refused) the request shows again.
  if (planReady && step === STEP_REQUEST && planShownFor !== planJob.uuid) {
    setPlanShownFor(planJob.uuid);
    setStep(STEP_PLAN);
  }
  if (!planReady && !runJob && (step === STEP_PLAN || step === STEP_AGREE)) setStep(STEP_REQUEST);
  // Why the start is off, beside it: the agreements, an earlier node's replication still on its records.
  const startBlocked = !planReady || runJob ? [] : [
    ...(required.some((key) => !agreed.includes(key)) ? ['agree'] : []),
    ...(oldRecordsInUse(planJob.plan.old_records) ? ['old-records'] : []),
  ];
  // The check a plan is on. Its list is of the run's steps, which a plan does not go through: no count of them.
  const planStep = rowsOf(planJob?.steps).find((s) => s.state === 'running');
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
      setPlannedWith(planSignature);
      setPlanJob(newJob(res));
    } else {
      setRunJob({ ...newJob(res), plannedSteps: rowsOf(planJob?.plan?.steps).length });
      setDbaPasswords({});
      setStep(STEP_PROGRESS);
    }
  };
  const startedRef = useLatestRef(started);
  // `optionsNow`: options set in the same click (the state has not changed yet).
  const startJob = async (action, optionsNow = options) => {
    setStarting(action);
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
        // An answer CMS itself gave up on (not the browser's wait) that comes as a failure: this server did not find
        // the run to keep either.
        if (action === 'plan') setStartError(W.planLate);
        else setStartLate({ action, optionsNow, unkept: err.response ? errorText(err) : null });
      } else {
        setStartError(errorText(err));
      }
    } finally {
      setStarting(null);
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
        startedRef.current(startLate.action, { uuid: found.uuid, job_status: 'running', registry_error: startLate.unkept }, startLate.optionsNow);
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
  const waiting = Boolean(starting) || Boolean(startLate);
  // A run's start on its way (asked, or its late answer looked for): the window is told, and stays meanwhile.
  const startingRun = starting === 'run' || Boolean(startLate);
  useEffect(() => {
    onStartingRun?.(startingRun);
    return () => onStartingRun?.(false);
  }, [startingRun, onStartingRun]);
  // The nodes' logins the run's undo needs again.
  const { newNodes: jobNewNodes, existingNodes: jobExistingNodes } = buildAddNodesRequest(request);
  const jobNodes = { newNodes: jobNewNodes, existingNodes: jobExistingNodes };
  // The jobs to go on with: a screen before the target, when there are any. What could not be read about them is
  // said there, or on the target without one.
  const hasJobs = unfinished.length > 0 || recentEnded.length > 0;
  const showJobs = step === STEP_TARGET && !runJob && !jobsPassed && hasJobs;
  // An HA node's check starts by itself, once the target shows.
  const hostCheckAsked = useRef(false);
  const hostCheckDue = step === STEP_TARGET && !showJobs && jobsRead && runsOnHa && !runJob;
  useEffect(() => {
    if (!hostCheckDue || hostCheckAsked.current) return;
    hostCheckAsked.current = true;
    checkHostRef.current();
  }, [hostCheckDue, checkHostRef]);
  const back = () => {
    if (step === STEP_TARGET) {
      setJobsPassed(false);
      return;
    }
    // What the last start answered was of the request as it was.
    if (step === STEP_REQUEST) {
      setStartError(null);
      setBusy(null);
      setLoginFailure(null);
      setStartRefused(null);
    }
    setStep((s) => s - 1);
  };

  const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  const hostName = ha.self || host?.alias || host?.address || '';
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
  const sshLabels = (isNew) => ({
    host: W.newNodeHost, hostTip: isNew ? W.hostTip : undefined, sshPort: L.sshPort, osUser: L.osUser, osPassword: L.osPassword,
    ip: W.nodeIp, ipTip: W.ipTip, ipInvalid: W.ipInvalid, acceptFingerprint: W.acceptNodeFingerprint, version: isNew ? W.nodeVersion : W.peerVersion,
  });
  const nodeCard = (node, setNodes, isNew, testId, more) => (
    <SshTargetCard
      node={node}
      onChange={patchIn(setNodes, node.id)}
      onCheck={() => checkNode(setNodes, isNew)(node)}
      onAccept={acceptKey(setNodes, isNew)(node)}
      locked={checking}
      L={L}
      W={W}
      labels={sshLabels(isNew)}
      hostName={hostName}
      hostVersion={hostCheck?.report?.info?.version}
      testId={testId}
      {...more}
    />
  );

  // What was entered so far, under the steps: a few nodes by name, more as counts by where their check stands.
  const nodesSummary = (nodes) => {
    if (nodes.length === 0) return W.none;
    if (nodes.length <= SUMMARY_NAMES) {
      return nodes.map((node) => (
        <span key={node.id} className="mr-3">
          {sshNodeMark(node) && <Dot tone={sshNodeMark(node)} />}
          <b className="font-mono">{node.ssh.host.trim() || '-'}</b> ({roleName[node.role]})
        </span>
      ));
    }
    const count = (mark) => nodes.filter((node) => sshNodeMark(node) === mark).length;
    return (
      <>
        <b className="mr-3">{W.nodeCount(nodes.length)}</b>
        <span className="mr-3"><Dot tone="ok" />{L.sshStateConfirmed} {count('ok')}</span>
        {count('error') > 0 && <span className="mr-3"><Dot tone="error" />{W.checkResult.error} {count('error')}</span>}
        {count(null) > 0 && <span><Dot tone="todo" />{L.sshStateTodo} {count(null)}</span>}
      </>
    );
  };
  const nameResText = W.nameResOption[nameRes.decided ?? nameRes.picked] ?? '-';
  const limitText = `${String(options.transferLimit).trim()} ${W.transferUnit}`;
  const summary = [
    { key: 'target', label: W.stepTarget, value: <><b className="font-mono">{hostName}</b> ({isHaDb ? roleName[ha.role] ?? ha.role : W.modeSingle})</> },
    { key: 'new-nodes', label: W.stepNewNodes, value: step >= STEP_NEW_NODES ? nodesSummary(newNodes) : null },
    { key: 'existing', label: W.stepReplicas, value: step >= STEP_EXISTING ? nodesSummary(peers) : null },
    { key: 'options', label: W.stepOptions, value: step >= STEP_OPTIONS ? <><span className="mr-3">{nameResText}</span>{limitText}</> : null },
  ].map((item) => ({ ...item, on: item.key === STEP_KEYS[step] }));

  // What a start (of the plan or of the run) was refused or answered with: on the screen its button is on.
  const startNotes = (
    <>
      <BusyOwner busy={busy} W={W} />
      {loginFailure && (
        <NodeLoginFailure failure={loginFailure} causes={W.sshCauses} labels={W.sshLabels} title={W.loginFailedTitle} testId="ha-login-failed" />
      )}
      {startRefused && (
        <Notice variant="danger" data-testid="ha-start-refused">
          <SshProblem code={startRefused.error} message={startRefused.message} hint={startRefused.error_action} causes={W.sshCauses} labels={W.sshLabels} />
        </Notice>
      )}
      {startLate && <span className="text-14 text-amber-700 dark:text-amber-400" data-testid="ha-start-late">{W.startLate}</span>}
      {startError && <span className="break-words text-14 text-rose-600 dark:text-rose-400" data-testid="ha-start-error">{startError}</span>}
    </>
  );

  // A plan that failed: its cause first, the node checks, the paths and ports, the differences and the host name
  // table each a part of their own (shown one at a time when there are more than one).
  const planFailed = planJob && !isJobLive(planJob) && !planReady;
  const hostsRows = planJob?.plan?.hosts_table ?? NONE;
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
    dbaPasswords,
    onDbaPassword: (db, value) => setDbaPasswords((prev) => ({ ...prev, [db]: value })),
  } : null;
  const note = 'break-words text-14';
  const jobsNotes = (
    <>
      {heldError && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-held-error">{W.heldJobsFailed(heldError)}</span>}
      {recordsError && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-records-error">{W.recordsFailed(recordsError)}</span>}
      {goneDropped > 0 && <span className={`${note} text-slate-600 dark:text-slate-400`} data-testid="ha-unfinished-gone">{W.goneDropped(goneDropped)}</span>}
      {statesUnread > 0 && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-unfinished-unread">{W.statesUnread(statesUnread)}</span>}
    </>
  );
  const blockedText = {
    agree: W.startBlockedAgree,
    'old-records': L.oldRecordsInUse,
  };
  // Why the first step cannot go on: the start info did not come, or the HA nodes could not be read.
  const startInfoFailed = !haKnown && startInfoEnd !== null;
  const targetError = startInfoFailed ? W.startInfoFailed(startInfoEnd.reason || CM.requestFailedMsg) : isHaDb && ha.done && ha.error ? W.haNodesFailed(ha.error) : null;
  const askTargetAgain = () => {
    setStartInfoEnd(null);
    setHa((prev) => ({ ...prev, done: false, error: null }));
    setTargetAsks((n) => n + 1);
  };
  const reading = (testId, text) => <span className="text-14 text-slate-600 dark:text-slate-400" data-testid={testId}>{text}</span>;
  const pkHint = notLoggedIn.length > 0 && <span data-testid="ha-pk-login-hint">{W.pkLoginHint(notLoggedIn.join(', '))}</span>;
  // Nothing before the first check.
  const hostChecks = hostCheckShown && (
    <HaCheckResult
      {...checkShown(hostCheckShown)}
      notRun={notRunShown(hostCheckShown?.notRun, W, hostName)}
      causes={W.sshCauses}
      labels={W.checkResult}
      runningLabel={L.checking}
      testId="ha-target-checks"
    />
  );
  // In the window's button row; without one, after the step.
  const inRow = (buttons) => (buttonRow === undefined ? <div className="flex shrink-0 items-start justify-end gap-3">{buttons}</div> : buttonRow && createPortal(buttons, buttonRow));
  const onProgress = shownStep >= STEP_PROGRESS && runJob;
  const paneScrolls = onProgress && jobViewFills(shownStep === STEP_RESULT ? resultShown : progressShown, runJob);

  return (
    <div className="flex h-[760px] max-h-[calc(90vh-176px)] flex-col gap-5">
      <div className="shrink-0 border-b border-slate-200 px-8 pb-10 pt-1 dark:border-white/10" data-testid="ha-wizard-steps" data-current={currentKey} data-index={barIndex} data-jobs-read={jobsRead ? 'true' : 'false'}>
        <Steps steps={barNames} currentStep={barIndex} />
      </div>
      {!showJobs && step >= STEP_NEW_NODES && step <= STEP_AGREE && !runJob && <SummaryStrip items={summary} />}

      {/* The one place that scrolls, but for a job's view that fills it and scrolls its own list or log. */}
      <div className={`flex min-h-0 flex-1 flex-col gap-4 ${paneScrolls ? '' : 'overflow-y-auto'}`} data-testid="ha-wizard-body">
        {showJobs && (
          <section className="flex flex-col gap-4" {...stepProps('jobs', barIndex)}>
            <UnfinishedJobs items={unfinished} onOpen={openUnfinished} canOpen={canOpenItem} W={W} L={L} nodesOf={(r) => r.newNodes} error={startError} />
            <UnfinishedJobs
              items={recentEnded} onOpen={openUnfinished} W={W} L={L} nodesOf={(r) => r.newNodes} testId="ha-recent-ended"
              title={W.recentEndedTitle} note={W.recentEndedNote} openLabel={W.recentEndedOpen}
            />
            {jobsNotes}
          </section>
        )}

        {step === STEP_TARGET && !showJobs && (
          <section className="flex flex-col gap-4" {...stepProps('target', barIndex)}>
            {!hasJobs && !runJob && jobsNotes}
            {/* Until the unfinished jobs are read, not past here (the screen for them comes first when there are any). */}
            {!jobsRead && reading('ha-jobs-reading', W.readingJobs)}
            {!targetError && (!haKnown || (isHaDb && !ha.done)) && reading('ha-reading', W.readingHa)}
            {targetError && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-target-error">{targetError}</span>}
            {isHaDb && ha.done && !ha.error && (
              <>
                <HaTarget
                  W={W}
                  host={host}
                  ha={ha}
                  masterName={masterName}
                  roleName={roleName}
                  dbs={haDbNames.map((name) => ({ name, running: activeDbs.includes(name), haState: ha.modes[name] }))}
                  pkHint={pkHint}
                  notes={(
                    <>
                      {runsOnHa && fromStandby && <span data-testid="ha-backup-source">{W.backupSourceNote(ha.self, masterName)}</span>}
                      {!runsOnHa && <span className="text-rose-600 dark:text-rose-400" data-testid="ha-target-not-allowed">{fromStandby ? W.masterNotFound : W.roleNotAllowed}</span>}
                    </>
                  )}
                />
                {runsOnHa && hostChecks}
              </>
            )}
            {haKnown && !isHaDb && (
              <>
                <SingleTarget
                  W={W}
                  host={host}
                  dbs={allNames.map((name) => ({ name, running: activeDbs.includes(name) }))}
                  picked={picked}
                  onPick={togglePick}
                  promo={promo}
                  hasOthers={hasOthers}
                  agreed={{ switchOn: switchConfirmed, otherOn: otherConfirmed }}
                  onAgree={(key, on) => (key === 'switchOn' ? setSwitchConfirmed(on) : setOtherConfirmed(on))}
                  pkHint={pkHint}
                />
                {picked.length > 0 && hostChecks}
              </>
            )}
          </section>
        )}

        {step === STEP_NEW_NODES && (
          <section className="flex flex-col gap-4" {...stepProps('new-nodes', barIndex)}>
            <SshNodePager
              nodes={newNodes}
              selected={selNewId}
              onSelect={setSelNew}
              onRemove={newNodes.length > 1 ? (node) => setNewNodes((prev) => prev.filter((n) => n.id !== node.id)) : undefined}
              testId="ha-new-nodes"
              itemKey={(node, index) => String(index + 1)}
              itemLabel={(node, index) => node.ssh.host.trim() || W.newNodeTitle(index + 1)}
              bulk={newNodes.length > 1 ? <BulkSshTools nodes={newNodes} setNodes={setNewNodes} onCheck={checkNode(setNewNodes, true)} locked={checking} W={W} L={L} testId="ha-bulk-new" /> : null}
              renderCard={(node, index) => (
                <div data-testid={`ha-new-node-${index + 1}`}>
                  {nodeCard(node, setNewNodes, true, `ha-new-node-${index + 1}-ssh`, {
                    lead: (
                      <ControlField label={W.role}>
                        <RadioGroup
                          name={`ha-new-node-${node.id}-role`}
                          direction="row"
                          value={node.role}
                          // The role is part of what the node is checked for.
                          onChange={(role) => patchIn(setNewNodes, node.id)({ role, check: null, accepted: false })}
                          options={ROLES.map((role) => ({ value: role, label: roleName[role], testId: `ha-new-node-${index + 1}-role-${role}` }))}
                        />
                      </ControlField>
                    ),
                  })}
                </div>
              )}
              right={<Button size="sm" variant="ghost" icon={<Icon name="add" size="md" />} onClick={addNewNode} disabled={checking} data-testid="ha-new-node-add">{W.addNewNode}</Button>}
            />
            {/* A node's name that is not its hostname holds Next back: said here, also while another node is shown. */}
            {newNodes.map((node, index) => nameMismatch(node) && (
              <span key={node.id} className={`${note} text-rose-600 dark:text-rose-400`} data-testid={`ha-new-node-${index + 1}-name-mismatch`}>
                {node.ssh.host.trim()}: {W.slaveNameMismatch(node.check.report.info.hostname)}
              </span>
            ))}
            {problem === 'duplicate' && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-new-nodes-duplicate">{W.problemDuplicate}</span>}
            {problem === 'taken' && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-new-nodes-taken">{W.problemTaken}</span>}
          </section>
        )}

        {step === STEP_EXISTING && (
          <section className="flex flex-col gap-4" {...stepProps('existing', barIndex)}>
            <span className="text-14 text-slate-700 dark:text-slate-200">{peers.length === 0 ? W.noPeers : W.peerHint}</span>
            {peers.length > 0 && (
              <SshNodePager
                nodes={peers}
                selected={selPeerId}
                onSelect={setSelPeer}
                testId="ha-peers"
                bulk={peers.length > 1 ? <BulkSshTools nodes={peers} setNodes={setPeers} onCheck={checkNode(setPeers, false)} locked={checking} W={W} L={L} testId="ha-bulk-existing" /> : null}
                renderCard={(node) => nodeCard(node, setPeers, false, `ha-peer-${node.ssh.host.trim()}`, { hostLocked: node.locked })}
              />
            )}
          </section>
        )}

        {step === STEP_OPTIONS && (
          <section className="flex flex-col gap-4" {...stepProps('options', barIndex)}>
            <OptionsTable
              W={W}
              options={options}
              setOption={(key, value) => setOptions((prev) => ({ ...prev, [key]: value }))}
              single={!isHaDb}
              isHaDb={isHaDb}
              nameRes={nameRes}
              onNameRes={pickNameRes}
              limitOk={transferLimitOk(options.transferLimit)}
            />
            {/* With cubrid_hosts.conf the job writes these: an IP can be corrected or given here. */}
            {nameRes.decided === 'cubrid_hosts' && (
              <HostsTable rows={optionsInfo.hosts_table} W={W} edits={hostsEdits} onEdit={editHost} testId="ha-options-hosts" />
            )}
            <HaCheckResult
              {...checkShown(optionsCheck)}
              notRun={notRunShown(optionsCheck?.notRun, W, hostName)}
              causes={W.sshCauses}
              labels={W.checkResult}
              runningLabel={L.checking}
              testId="ha-options-checks"
            />
          </section>
        )}

        {step === STEP_REQUEST && (
          <section
            className="flex flex-col gap-4"
            {...stepProps('request', barIndex)}
            data-plan={!planJob ? 'none' : isJobLive(planJob) ? 'running' : planReady ? 'ready' : 'failed'}
          >
            {planFailed && (
              <Notice
                variant="danger"
                title={W.planFailed}
                data-testid="ha-plan-failed"
                data-error={planJob.error ?? ''}
              >
                {/* Under the title, which the banner would capitalize: the code as it is, and CMS's text when nothing below says more. */}
                <span className="break-words">
                  <b className="font-mono">{planJob.error || planJob.job_status}</b>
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
                        {saUtilities.map((x) => <span key={x} className="break-all font-mono">{x}</span>)}
                      </div>
                    )}
                    {preflight.length === 0 && nodeChecks.length === 0 && planFailures.map((f) => {
                      // A node check that failed on ssh: the cause and what to do, for that node.
                      const sshCode = f.error || planJob.error;
                      if (String(f.id).startsWith('node_check_') && W.sshCauses[sshCode]) {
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
                            <span className={`break-all font-mono ${STATE_STYLE.failed}`}>{f.detail || f.state}</span>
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
                          <td className="break-all py-0.5 pr-6 font-mono">{p.path || '-'}</td>
                          <td className={`py-0.5 pr-6 ${STATE_STYLE.failed}`}>{W.preflightReason[p.reason] ?? p.reason}</td>
                          <td className="break-all py-0.5 pr-6 text-slate-600 dark:text-slate-400">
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
                {failShown('hosts') && <HostsTable rows={hostsRows} W={W} testId="ha-plan-failed-hosts-table" />}
              </Notice>
            )}
            <RequestTables
              W={W}
              nodes={[
                ...newNodes.map((node) => ({ name: node.ssh.host.trim(), kind: W.stepNewNodes, role: roleName[node.role], ip: (node.ssh.ip ?? '').trim() || '-' })),
                ...peers.map((node) => ({ name: node.ssh.host.trim(), kind: W.stepReplicas, role: roleName[node.role], ip: (node.ssh.ip ?? '').trim() || '-' })),
              ]}
              options={[
                [W.nameResTitle, nameResText],
                [W.transferItem, limitText],
                [W.serviceHbTitle, W.serviceHbOption[options.serviceHeartbeat ? 'yes' : 'no']],
                [W.startHaItem, options.startHa ? CM.yes : CM.no],
              ]}
            />
            {!isHaDb && (
              <Notice variant="warning" title={W.promoteTitle}>
                <span>{W.singleWarning} {W.restartList} {promo.restartDatabases.length ? promo.restartDatabases.join(', ') : W.none}</span>
              </Notice>
            )}
            <details className="text-14 text-slate-700 dark:text-slate-200" data-testid="ha-request-preview">
              <summary className="cursor-pointer font-medium">{W.requestPreview}</summary>
              <pre className="mt-2 rounded bg-slate-100 p-3 font-mono text-12 dark:bg-white/5">
                {JSON.stringify(summarizeRequest(request), null, 2)}
              </pre>
            </details>
            {!planReady && <span className="text-14 text-slate-700 dark:text-slate-200">{W.planHint}</span>}
            {planJob && isJobLive(planJob) && (
              <span className="flex items-center gap-3" data-testid="ha-plan-running">
                <State variant="amber" label={W.planRunning} pulse />
                {planStep && <span className="text-14 text-slate-700 dark:text-slate-200">{stepTitle(planStep, L.stepTitles)}</span>}
              </span>
            )}
            {startNotes}
          </section>
        )}

        {step === STEP_PLAN && planReady && (
          <section className="flex flex-col gap-4" {...stepProps('plan', barIndex)} data-tab={planShown}>
            <HaSubViewTabs view={planShown} onView={setPlanTab} views={planTabs} labels={W.planTabs} testId="ha-plan-view" />
            <PlanView {...planViewProps} section={planShown} />
          </section>
        )}

        {step === STEP_AGREE && planReady && (
          <section className="flex flex-col gap-4" {...stepProps('agree', barIndex)}>
            <PlanView
              {...planViewProps}
              section="agree"
              beside={(
                <AutoRollbackOption
                  info={planJob.plan.auto_rollback}
                  checked={options.autoRollback}
                  onChange={(on) => setOptions((prev) => ({ ...prev, autoRollback: on }))}
                  W={W}
                  disabled={waiting}
                />
              )}
            />
            <PlanView {...planViewProps} section="pk" />
            {autoRollbackUnsupported && autoRollbackDroppedFor === planJob.uuid && (
              <span className="text-14 text-amber-700 dark:text-amber-400" data-testid="ha-auto-rollback-dropped">{W.autoRollbackDropped}</span>
            )}
            {startNotes}
          </section>
        )}

        {/* One progress for both steps: its state (an undo's agreements, a request on its way) stays when the step changes. */}
        {onProgress && (
          <section className="flex min-h-0 flex-1 flex-col gap-4" {...stepProps(currentKey, barIndex)}>
            {resumed?.noRecord && <span className="text-14 text-amber-700 dark:text-amber-400" data-testid="ha-no-record">{W.unfinishedNoRecordNote}</span>}
            {resumed && recordsError && <span className={`${note} text-rose-600 dark:text-rose-400`} data-testid="ha-records-error-progress">{W.recordsFailed(recordsError)}</span>}
            <HaJobProgress
              hostUid={hostUid}
              W={W}
              job={runJob}
              setJob={setRunJob}
              L={L}
              promoting={resumed ? true : !isHaDb}
              causes={W.sshCauses}
              sshLabels={W.sshLabels}
              rollbackNodes={resumed ? (resumed.noRecord || resumed.saved ? null : { newNodes: resumed.newNodes, existingNodes: resumed.existingNodes }) : jobNodes}
              passwordsKnown={!resumed}
              view={shownStep === STEP_RESULT ? resultShown : progressShown}
              lead={shownStep === STEP_RESULT
                ? <HaSubViewTabs view={resultShown} onView={setResultTab} views={resultTabs} labels={jobViewLabels} />
                : <HaSubViewTabs view={progressShown} onView={setProgressTab} views={progressTabs} labels={jobViewLabels} />}
              placeButtons={(undoButton) => inRow(
                <>
                  {shownStep === STEP_RESULT
                    ? <Button variant="secondary" onClick={() => setProgressViewOf(endKey)} data-testid="ha-wizard-view-progress">{W.viewProgress}</Button>
                    : endKey && <Button variant="secondary" onClick={() => setProgressViewOf(null)} data-testid="ha-wizard-view-result">{W.viewResult}</Button>}
                  {undoButton}
                </>,
              )}
            />
          </section>
        )}
      </div>

      {shownStep < STEP_PROGRESS && inRow(
        <>
          {step === STEP_AGREE && startBlocked.length > 0 && (
            <div className="mr-auto flex flex-col gap-0.5 self-center text-14 text-amber-700 dark:text-amber-400" data-testid="ha-wizard-start-blocked" data-reasons={startBlocked.join(' ')}>
              {startBlocked.map((reason) => <span key={reason} data-testid={`ha-wizard-start-blocked-${reason}`}>{blockedText[reason]}</span>)}
            </div>
          )}
          <Button
            variant="secondary"
            onClick={back}
            disabled={showJobs || (step === STEP_TARGET && !hasJobs) || waiting || isJobLive(planJob) || checking}
            data-testid="ha-wizard-prev"
          >
            {W.prev}
          </Button>
          {/* On an HA node the check starts by itself: asked again while it has not passed. */}
          {step === STEP_TARGET && !showJobs && (isHaDb ? runsOnHa && !checkOk[STEP_TARGET] : picked.length > 0) && (
            <Button variant="secondary" onClick={checkHost} disabled={checking} data-testid="ha-target-check">
              {hostCheckShown ? W.checkResult.recheck : W.checkRun}
            </Button>
          )}
          {step === STEP_TARGET && !showJobs && targetError && (
            <Button variant="secondary" onClick={askTargetAgain} data-testid="ha-target-reread">
              {W.checkResult.recheck}
            </Button>
          )}
          {step === STEP_OPTIONS && (
            <Button variant="secondary" onClick={checkOptions} disabled={checking || !stepOk[STEP_OPTIONS]} data-testid="ha-options-check">{W.checkResult.recheck}</Button>
          )}
          {/* A plan that came is not asked again: only one that failed, or whose answer did not come. */}
          {step === STEP_REQUEST && !planReady && (
            <Button variant="secondary" onClick={() => startJob('plan')} disabled={waiting || isJobLive(planJob)} data-testid="ha-wizard-get-plan">
              {planFailed || startError ? W.planAgain : W.getPlan}
            </Button>
          )}
          {(showJobs || step < STEP_AGREE) && (
            <Button
              onClick={() => (showJobs ? setJobsPassed(true) : setStep((s) => s + 1))}
              disabled={!showJobs && (!stepOk[step] || checkOk[step] === false || (step === STEP_TARGET && !jobsRead) || checking)}
              data-testid="ha-wizard-next"
            >
              {W.next}
            </Button>
          )}
          {step === STEP_AGREE && <Button onClick={() => startJob('run')} disabled={waiting || !canRun} data-testid="ha-wizard-start">{L.run}</Button>}
        </>,
      )}
    </div>
  );
}
