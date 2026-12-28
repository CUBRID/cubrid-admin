import React, { lazy, useState, useEffect, useCallback, useRef } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { hostApi } from '../../host/hostApi';
// Disabled for this release: the comparison with the other HA nodes' files (its only use here).
// import { monitoringApi } from '../monitoringApi';
import { fetchHostEnv } from '../../host/hostSlice';
import { showStatusModal, setTabDirty } from '../../layout/layoutSlice';
import { Icon } from '../../../components/ds/foundation/Icon';
import { Spinner } from '../../../components/ds/foundation/Spinner';
import { StatusBadge } from '../../../components/ds/foundation/StatusBadge';
import { PageToolbar } from '../../../components/ds/layout/PageToolbar';
// Disabled for this release: openHaRestart (the HA group restart) is not offered.
import { openHaNodeRestart /* , openHaRestart */ } from '../../host/haRestartSlice';
import { useCM } from '../../../constants/useCM';
import { createSingleFlight } from '../../../infrastructure/utils/singleFlight';
import { confSaveProblems, confSaveUnverified, confSaveWarnings, isConfChangedSinceLoaded, isConfSaveAdminRequired } from '../confSaveProblems';
import { confFileName } from '../confFileName';
import { useConfirm } from '../../../infrastructure/hooks/useConfirm';
import EditorLoadBoundary from '../../../components/domain/EditorLoadBoundary';
import { useLatestRef } from '../../../infrastructure/hooks/useLatestRef';
import HaSavedNotice from './HaSavedNotice';
// Disabled for this release: the comparison of the common parameters with the other HA nodes.
// import HaCommonCompare from './HaCommonCompare';
// import { commonKeysDiffering, haPeersToCompare, heartbeatNodes } from '../haCommonCompare';
import { haSaveChanges } from '../haSaveChanges';

// The editor (CodeMirror) is loaded only when a conf file is opened.
const ConfEditor = lazy(() => import('../confEditor/ConfEditor'));
// Disabled for this release: the toolbar's HA group restart button (the HA settings take effect when the whole
// group restarts; these files' toolbar opened that restart: HaRestartModal, over the app).
// const HA_FILES = new Set(['haconf', 'databases']);

// When a saved file takes effect, said before the save. cubrid_ha.conf: when the whole
// HA group restarts (every node stops, the old Master starts first).
// databases.txt is read by each client and utility when it looks a database up.
const SAVE_CONFIRM_DESC = {
  cmconf: (CM) => CM.cmConfSaveConfirmDesc,
  haconf: (CM) => CM.haConfSaveConfirmDesc,
  databases: (CM) => CM.databasesTxtSaveConfirmDesc,
};

// ── Main Component ─────────────────────────────────────────────────────────
export default function CubridConfigEditor({ hostUid, confname }) {
  const CM = useCM();
  const tabId = `edit_config:${hostUid}:${confname}`;
  const dispatch = useDispatch();
  const confirm = useConfirm();
  const { hosts, authorizedHosts } = useSelector((state) => state.host, shallowEqual);
  const isHa = useSelector((state) => Boolean(state.host.haInfo?.[hostUid]?.isHA));
  // Parameter names, rules and defaults for completion, hints and underlines.
  const hostEnv = useSelector((state) => state.host.hostEnvs?.[hostUid]);
  const isAuthorized = Boolean(hostUid && authorizedHosts?.includes(hostUid));
  const { refreshCounter, refreshTabId } = useSelector((state) => state.layout, shallowEqual);
  const currentHost = hosts.find(h => h.uid === hostUid);
  const hostDisplayName = currentHost ? (currentHost.alias || currentHost.id) : CM.unknownHost;

  const originalContentRef = useRef('');
  const configReads = useRef(createSingleFlight());
  const loadVersion = useRef(0);
  const lastRefreshCounterRef = useRef(refreshCounter);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  // The HA settings the last save changed, until the notice is closed or the file is read again.
  const [haSaved, setHaSaved] = useState(null);
  // Disabled for this release: the comparison with the other HA nodes (the heartbeat list and each node's file are not read).
  // cubrid_ha.conf of an HA host: its common keys compared with the other nodes' files, after each read and save.
  // const [compareRows, setCompareRows] = useState(null);
  // const compareVersion = useRef(0);
  // const haNodes = useSelector((state) => state.host.haInfo?.[hostUid]?.haNodes);
  // const peersRef = useLatestRef({ hosts, authorizedHosts, haNodes, isHa });
  // const compareWithPeers = useCallback(async (ownText) => {
  //   const version = ++compareVersion.current;
  //   const { hosts: allHosts, authorizedHosts: connected, haNodes: nodes, isHa: ha } = peersRef.current;
  //   if (confname !== 'haconf' || !ha) { setCompareRows(null); return; }
  //   // The nodes as the heartbeat list gives them now (with this node's own name); the ones from login if it can't be read.
  //   let fresh = { nodes: [], current: null };
  //   try {
  //     fresh = heartbeatNodes(await monitoringApi.getHaHeartbeatList(hostUid, { nodesOnly: true }));
  //   } catch {
  //     // The nodes from login below.
  //   }
  //   if (version !== compareVersion.current) return;
  //   const peers = haPeersToCompare({
  //     hostUid, hosts: allHosts, authorizedHosts: connected ?? [],
  //     haNodes: fresh.nodes.length > 0 ? fresh.nodes : nodes,
  //     currentNode: fresh.nodes.length > 0 ? fresh.current : null,
  //   });
  //   const rowOf = (peer, status, keys) => ({ name: peer.name, status, keys });
  //   setCompareRows(peers.map((p) => rowOf(p, p.status === 'compare' ? 'reading' : p.status)));
  //   const rows = await Promise.all(peers.map(async (p) => {
  //     if (p.status !== 'compare') return rowOf(p, p.status);
  //     try {
  //       const lines = (await hostApi.getHostConfig(p.hostUid, 'haconf'))?.conflist?.[0]?.confdata;
  //       if (!Array.isArray(lines)) return rowOf(p, 'readFailed');
  //       const keys = commonKeysDiffering(ownText, lines.join('\n'));
  //       return rowOf(p, keys.length > 0 ? 'different' : 'same', keys);
  //     } catch {
  //       return rowOf(p, 'readFailed');
  //     }
  //   }));
  //   if (version === compareVersion.current) setCompareRows(rows);
  // }, [confname, hostUid, peersRef]);

  useEffect(() => {
    // undefined = not read yet; a failed read leaves null and is not retried here.
    if (isAuthorized && hostEnv === undefined) dispatch(fetchHostEnv(hostUid));
  }, [isAuthorized, hostEnv, hostUid, dispatch]);

  // The labels as they are when a read ends (a locale switch is no reason to read again).
  const cmRef = useLatestRef(CM);
  const fetchConfig = useCallback(async () => {
    if (!hostUid || !confname) return;
    const version = ++loadVersion.current;
    setLoading(true);
    setLoaded(false);
    try {
      // React StrictMode may start the mount effect twice. Share only pending
      // reads for this editor; a later explicit refresh still fetches anew.
      const response = await configReads.current(JSON.stringify([hostUid, confname]),
        () => hostApi.getHostConfig(hostUid, confname));
      if (version !== loadVersion.current) return;
      const lines = response?.conflist?.[0]?.confdata;
      if (!Array.isArray(lines)) throw new Error(cmRef.current.configResponseEmptyMsg);
      setHaSaved(null);
      const joined = lines.join('\n');
      originalContentRef.current = joined;
      setContent(joined);
      setHasChanges(false);
      setLoaded(true);
      // Disabled for this release: the comparison with the other HA nodes.
      // void compareWithPeers(joined);
      dispatch(setTabDirty({ tabId, isDirty: false }));
    } catch (err) {
      if (version !== loadVersion.current) return;
      dispatch(showStatusModal({
        type: 'error',
        title: cmRef.current.fetchFailed,
        message: cmRef.current.configFetchErrorMsg,
        guidance: cmRef.current.databasePropertyGuidance,
        detail: err?.response?.data?.note || err?.message,
      }));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [hostUid, confname, dispatch, tabId, cmRef /* , compareWithPeers */]);

  useEffect(() => {
    const read = async () => { await fetchConfig(); };
    void read();
    // The counter of this editor's reads, bumped on unmount so a late answer is dropped.
    const loadVersions = loadVersion;
    // Disabled for this release: the comparison with the other HA nodes (its late answers need no dropping).
    // const compareVersions = compareVersion;
    return () => { ++loadVersions.current; /* ++compareVersions.current; */ };
  }, [fetchConfig]);

  useEffect(() => {
    if (refreshCounter <= lastRefreshCounterRef.current) return;
    lastRefreshCounterRef.current = refreshCounter;
    if (refreshTabId === tabId) {
      const read = async () => { await fetchConfig(); };
      void read();
    }
  }, [fetchConfig, refreshCounter, refreshTabId, tabId]);

  const handleSourceChange = (val) => {
    setContent(val);
    const changed = val !== originalContentRef.current;
    setHasChanges(changed);
    dispatch(setTabDirty({ tabId, isDirty: changed }));
  };

  const handleUndo = () => {
    setContent(originalContentRef.current);
    setHasChanges(false);
    dispatch(setTabDirty({ tabId, isDirty: false }));
  };

  // No client-side check here: the server parses and validates the text
  // (cubrid.conf and cm.conf alike) and rejects it with per-line reasons.
  const handleSave = async () => {
    // cubrid.conf and cm.conf are read only when their process starts: cubrid.conf by the
    // database server and by each client (boot_sr.c / boot_cl.c, brokers in
    // broker.c), cm.conf by cub_manager (cub_cm_init_env); nothing re-reads
    // them while running. cubrid_ha.conf and databases.txt: see SAVE_CONFIRM_DESC.
    if (!(await confirm({
      title: CM.saveConfigConfirmTitle,
      description: SAVE_CONFIRM_DESC[confname]?.(CM) ?? CM.cubridConfSaveConfirmDesc,
      confirmLabel: CM.saveChanges,
      variant: 'warning',
    }))) return;
    setSaving(true);
    try {
      const payload = { confname, confdata: content.split('\n'), loaded: originalContentRef.current.split('\n') };
      const result = await hostApi.setHostConfig(hostUid, payload);
      const warnings = confSaveWarnings(result);
      setHaSaved(haSaveChanges(confname, originalContentRef.current, content, { isHa }));
      originalContentRef.current = content;
      // Disabled for this release: the comparison with the other HA nodes.
      // void compareWithPeers(content);
      setHasChanges(false);
      dispatch(setTabDirty({ tabId, isDirty: false }));
      const message = CM.configUpdatedMsg(confFileName(confname));
      dispatch(showStatusModal({
        type: 'success', title: CM.configSaved, message: confSaveUnverified(result) ? `${message} ${CM.confSavedUnverifiedMsg}` : message,
        ...(warnings.length > 0 ? { guidance: warnings } : {}),
      }));
    } catch (err) {
      if (isConfChangedSinceLoaded(err)) {
        setSaving(false);
        if (await confirm({
          title: CM.confChangedOnHostTitle,
          description: CM.confChangedOnHostDesc,
          confirmLabel: CM.reloadFileBtn,
          variant: 'warning',
        })) {
          fetchConfig();
        }
        return;
      }
      const problems = confSaveProblems(err);
      dispatch(showStatusModal(problems ? {
        type: 'error',
        title: CM.invalidConfigValues,
        message: CM.invalidConfigValuesMsg,
        guidance: problems,
      } : isConfSaveAdminRequired(err) ? {
        type: 'error',
        title: CM.saveFailed,
        message: CM.confSaveNeedsCmsAdminMsg(confFileName(confname)),
      } : {
        type: 'error',
        title: CM.saveFailed,
        message: CM.saveErrorFallbackMsg,
        guidance: CM.databasePropertyGuidance,
        detail: err?.response?.data?.note || err?.response?.data?.message || err?.message,
      }));
    } finally {
      setSaving(false);
    }
  };

  const lineCount = content.split('\n').length;

  return (
    <div data-testid="cubrid-config-editor" className="flex-1 flex flex-col bg-slate-50 dark:bg-bk-main overflow-hidden font-sans transition-colors">

      {/* ── Toolbar ─────────────────────────────────────────────────────────── */}
      <PageToolbar
        icon="settings_applications"
        title={CM.configEditorColonLabel(confFileName(confname))}
        subtitle={hostDisplayName}
        actions={(
          <>
          {/* Undo */}
          <button
            type="button"
            data-testid="cubrid-config-undo-btn"
            onClick={handleUndo}
            disabled={!hasChanges || loading || saving}
            title={CM.undoAllChanges}
            aria-label={CM.undoAllChanges}
            className="w-8 h-8 flex items-center justify-center rounded-lg border bg-slate-50 dark:bg-white/[0.03] border-slate-200 dark:border-white/10 text-slate-400 hover:text-amber-600 dark:hover:text-bk-yellow hover:border-amber-500/50 dark:hover:border-bk-yellow/50 hover:bg-white dark:hover:bg-white/5 shadow-xs active:scale-[0.98] disabled:opacity-30 transition-all shrink-0"
          >
            <Icon name="undo" size="18px" weight={300} />
          </button>

          {/* Refresh */}
          <button
            type="button"
            data-testid="cubrid-config-refresh-btn"
            onClick={fetchConfig}
            disabled={loading || saving}
            title={CM.reloadConfig}
            aria-label={CM.reloadConfig}
            className="w-8 h-8 flex items-center justify-center rounded-lg border bg-slate-50 dark:bg-white/[0.03] border-slate-200 dark:border-white/10 text-slate-400 hover:text-amber-600 dark:hover:text-bk-yellow hover:border-amber-500/50 dark:hover:border-bk-yellow/50 hover:bg-white dark:hover:bg-white/5 shadow-xs active:scale-[0.98] disabled:opacity-30 transition-all shrink-0"
          >
            <Icon name="refresh" size="18px" weight={300} className={loading ? 'animate-spin' : ''} />
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5" />

          {/* Modified badge */}
          {hasChanges && (
            <StatusBadge label={CM.modified} variant="amber" pulse={true} className="rounded-md mr-1" />
          )}

          {/* Save */}
          <button
            type="button"
            data-testid="cubrid-config-save-btn"
            onClick={handleSave}
            disabled={!hasChanges || saving || loading || !loaded}
            title={CM.saveChanges}
            className="page-toolbar-primary-action h-8 flex items-center gap-1.5 px-4 rounded-lg text-13 font-bold text-white dark:text-slate-900 bg-slate-800 dark:bg-bk-yellow hover:brightness-110 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            {saving ? <Spinner size="xs" className="text-white dark:text-slate-900" /> : <Icon name="save" size="sm" />}
            <span className="page-toolbar-primary-label">{CM.saveChanges}</span>
          </button>
          {/* Disabled for this release: the HA group restart button of the HA files' toolbar.
          {HA_FILES.has(confname) && (
            <button
              type="button"
              data-testid="cubrid-config-ha-restart-btn"
              onClick={() => dispatch(openHaRestart({ hostUid }))}
              disabled={hasChanges || saving || loading || !loaded}
              title={CM.haRestart.groupButton}
              className="h-8 flex items-center gap-1.5 px-3 rounded-lg border text-13 font-medium bg-slate-50 dark:bg-white/[0.03] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-amber-500/50 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
            >
              <Icon name="restart_alt" size="sm" />
              <span>{CM.haRestart.groupButton}</span>
            </button>
          )}
          */}
          </>
        )}
      />

      <HaSavedNotice
        changes={haSaved}
        // Disabled for this release: the HA group restart is not offered.
        // onGroupRestart={() => dispatch(openHaRestart({ hostUid }))}
        // Only when every changed key takes effect with a restart of this node.
        onNodeRestart={haSaved && haSaved.group.length === 0 && haSaved.groupOnly.length === 0 && haSaved.notWhileRunning.length === 0 ? () => dispatch(openHaNodeRestart({ hostUid })) : undefined}
        onClose={() => setHaSaved(null)}
      />

      {/* Disabled for this release: the comparison of the common parameters with the other HA nodes. */}
      {/* <HaCommonCompare rows={compareRows} /> */}

      {/* ── Content ──────────────────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col overflow-hidden relative bg-slate-100 dark:bg-black/20">
        {/* ══ SOURCE VIEW ═════════════════════════════════════════════════════ */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Inner Header */}
          <div className="shrink-0 flex items-center justify-between px-4 py-2 bg-white dark:bg-bk-side border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2 text-slate-400">
              <Icon name="description" size="sm" weight={300} />
              <span className="text-13 font-semibold text-slate-500 dark:text-slate-400 font-mono">{confFileName(confname)}</span>
            </div>
            <span className="text-12 font-medium text-slate-400 dark:text-slate-500 font-mono uppercase tracking-widest">
              {CM.linesLabel(lineCount)}
            </span>
          </div>

          {/* Editor Container */}
          <div className="config-source-editor flex-1 relative overflow-hidden bg-white dark:bg-editor-bg">
            <EditorLoadBoundary className="absolute inset-0" fallback={<div className="absolute inset-0 flex items-center justify-center"><Spinner size="md" /></div>}>
              <ConfEditor
                testId="cubrid-config-textarea"
                kind={confname}
                value={content}
                onChange={handleSourceChange}
                readOnly={loading || saving || !loaded}
                paramSchemas={hostEnv?.paramSchemas}
                placeholder={CM.configPlaceholder}
              />
            </EditorLoadBoundary>
          </div>

          {/* Source Footer */}
          <div className="shrink-0 px-4 py-2 bg-white dark:bg-bk-side border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-12 text-slate-400 dark:text-slate-500 font-medium uppercase tracking-wider">
            <span>UTF-8 | LF</span>
            <StatusBadge label={CM.sourceEditor} variant="sky" className="border-none bg-transparent" />
          </div>
        </div>

        {loading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-white/80 dark:bg-bk-side/80 backdrop-blur-xs">
            <Spinner size="lg" />
            <span className="text-12 uppercase font-bold tracking-widest text-slate-400 animate-pulse">{CM.loadingConfiguration}</span>
          </div>
        )}
      </div>
    </div>
  );
}
