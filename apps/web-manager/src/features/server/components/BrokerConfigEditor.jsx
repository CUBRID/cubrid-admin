import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { fetchHostEnv } from '../../host/hostSlice';
import { brokerApi } from '../../broker/brokerApi';
import { showStatusModal, setTabDirty } from '../../layout/layoutSlice';
import { isAmbiguousFailure } from '../../../api/isAmbiguousFailure';
import { Typography } from '../../../components/ds/foundation/Typography';
import { Spinner } from '../../../components/ds/foundation/Spinner';
import { useCM } from '../../../constants/useCM';
import { confSaveProblems, confSaveUnverified, confSaveWarnings, isConfChangedSinceLoaded } from '../confSaveProblems';
import { useConfirm } from '../../../infrastructure/hooks/useConfirm';

import ConfigEditorToolbar from './broker/ConfigEditorToolbar';
import ConfigSourceEditor from './broker/ConfigSourceEditor';
import { useLatestRef } from '../../../infrastructure/hooks/useLatestRef';

export default function BrokerConfigEditor({ hostUid }) {
  const CM = useCM();
  const tabId = `broker_config:${hostUid}`;
  const dispatch = useDispatch();
  const confirm = useConfirm();
  const { hosts, authorizedHosts } = useSelector((state) => state.host, shallowEqual);
  // Parameter names, rules and defaults for completion, hints and underlines.
  const hostEnv = useSelector((state) => state.host.hostEnvs?.[hostUid]);
  const isAuthorized = Boolean(hostUid && authorizedHosts?.includes(hostUid));
  useEffect(() => {
    // undefined = not read yet; a failed read leaves null and is not retried here.
    if (isAuthorized && hostEnv === undefined) dispatch(fetchHostEnv(hostUid));
  }, [isAuthorized, hostEnv, hostUid, dispatch]);
  const { refreshCounter, refreshTabId } = useSelector((state) => state.layout, shallowEqual);
  const currentHost = hosts.find(h => h.uid === hostUid);
  const hostDisplayName = currentHost ? (currentHost.alias || currentHost.id) : CM.unknownHost;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  
  // Source View State
  const originalRawContentRef = useRef('');
  const lastRefreshCounterRef = useRef(refreshCounter);
  const [rawContent, setRawContent] = useState('');
  const [hasChanges, setHasChanges] = useState(false);

  // The labels as they are when a read ends (a locale switch is no reason to read again).
  const cmRef = useLatestRef(CM);
  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const response = await brokerApi.getBrokerConfig(hostUid);
      const lines = response?.conflist?.[0]?.confdata || [];
      
      const content = lines.join('\n');
      originalRawContentRef.current = content;
      setRawContent(content);
      setHasChanges(false);
      dispatch(setTabDirty({ tabId, isDirty: false }));
    } catch (err) {
      console.error('Failed to fetch broker config:', err);
      dispatch(showStatusModal({
        type: 'error',
        title: cmRef.current.fetchFailed,
        message: cmRef.current.brokerConfigRetrieveError,
        guidance: cmRef.current.brokerOperationGuidance,
        detail: err?.response?.data?.note || err?.message,
      }));
    } finally {
      setLoading(false);
    }
  }, [hostUid, dispatch, tabId, cmRef]);

  useEffect(() => {
    const read = async () => { await fetchConfig(); };
    void read();
  }, [fetchConfig]);

  useEffect(() => {
    if (refreshCounter <= lastRefreshCounterRef.current) return;
    lastRefreshCounterRef.current = refreshCounter;
    if (refreshTabId === tabId) {
      const read = async () => { await fetchConfig(); };
      void read();
    }
  }, [fetchConfig, refreshCounter, refreshTabId, tabId]);

  const handleSourceChange = (text) => {
    setRawContent(text);
    const changed = text !== originalRawContentRef.current;
    setHasChanges(changed);
    dispatch(setTabDirty({ tabId, isDirty: changed }));
  };

  const handleUndo = () => {
    setRawContent(originalRawContentRef.current);
    setHasChanges(false);
    dispatch(setTabDirty({ tabId, isDirty: false }));
  };

  // No client-side check here: the server parses and validates broker.conf
  // and rejects it with per-line reasons.
  const handleSave = async () => {
    // CMS's broker_setparam (ts2_set_broker_conf) only rewrites broker.conf
    // on disk and never notifies the running broker, so nothing saved here is
    // live until the broker restarts: say so before saving.
    if (!(await confirm({
      title: CM.saveConfigConfirmTitle,
      description: CM.brokerConfigSaveConfirmDesc,
      confirmLabel: CM.saveChanges,
      variant: 'warning',
    }))) return;
    setSaving(true);
    try {
      const confdata = rawContent.split('\n');

      const result = await brokerApi.updateBrokerConfig(hostUid, confdata, originalRawContentRef.current.split('\n'));
      const warnings = confSaveWarnings(result);

      originalRawContentRef.current = rawContent;
      setHasChanges(false);
      dispatch(setTabDirty({ tabId, isDirty: false }));
      dispatch(showStatusModal({
        type: 'success',
        title: CM.configSaved,
        message: confSaveUnverified(result) ? `${CM.brokerConfigSaveSuccess} ${CM.confSavedUnverifiedMsg}` : CM.brokerConfigSaveSuccess,
        // The restart was already said before saving; only CMS warnings here.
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
      if (!problems && isAmbiguousFailure(err)) fetchConfig();
      dispatch(showStatusModal(problems ? {
        type: 'error',
        title: CM.invalidConfigValues,
        message: CM.invalidConfigValuesMsg,
        guidance: problems,
      } : {
        type: 'error',
        title: CM.saveFailed,
        message: CM.brokerConfigSaveError,
        guidance: CM.brokerOperationGuidance,
        detail: err?.response?.data?.note || err?.message,
      }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="broker-config-editor" className="flex-1 flex flex-col bg-slate-50 dark:bg-bk-main overflow-hidden font-sans transition-colors">
      <ConfigEditorToolbar 
        hostDisplayName={hostDisplayName}
        hasChanges={hasChanges}
        loading={loading}
        saving={saving}
        handleUndo={handleUndo}
        fetchConfig={fetchConfig}
        handleSave={handleSave}
      />

      {/* Main Content Area */}
      <div className="flex-1 overflow-hidden flex flex-col relative bg-slate-100 dark:bg-black/20">
        <ConfigSourceEditor 
          rawContent={rawContent}
          handleSourceChange={handleSourceChange}
          paramSchemas={hostEnv?.paramSchemas}
        />
        {loading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-white/80 dark:bg-bk-side/80 backdrop-blur-xs">
            <Spinner size="lg" />
            <Typography variant="overline" className="text-slate-600 dark:text-bk-yellow tracking-widest animate-pulse">{CM.initializingEditor}</Typography>
          </div>
        )}
      </div>
      
      {/* Bottom hint bar */}
      <div className="px-6 py-2 bg-white dark:bg-bk-side border-t border-slate-200 dark:border-slate-800 flex items-center justify-between transition-colors">
         <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-sky-500 shadow-[0_0_8px_rgba(59,130,246,0.3)]"></span>
              <Typography variant="caption" className="text-slate-500 dark:text-slate-400 font-medium leading-none">{CM.brokerConfig}</Typography>
            </div>
         </div>
         <Typography variant="caption" className="text-slate-400 dark:text-slate-500 font-medium tracking-tight">
           {CM.brokerConfigFile}
         </Typography>
      </div>
    </div>
  );
}
