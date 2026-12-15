import { useState } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { closeImportExportModal,
  addHost,
  createHostGroup,
  deleteHostGroup,
  deleteHost,
  editHost,
  loginHostsBatch,
  setSkipAutoHostLogin,
} from '../hostSlice';
import { showStatusModal } from '../../layout/layoutSlice';
import { exportHostsToXml,
  exportHostGroupsToNativeXml,
  exportHostGroupsToJson,
  parseHostsImportFile,
  buildImportPreviewList,
  canPickMoreImportRows,
  importRowBlockedReason,
  pickImportRows,
  validateSelectedImportRows,
  partitionImportRows,
} from '../hostImportExport';
import { flattenHostsFromGroups, findNewGroupId, findImportGroupId, groupNameKey, UNGROUPED_GROUP_ID } from '../hostGroupUtils';
import { importLoginAllStatusModal } from '../hostLoginReport';
import { store } from '../../../app/store';
import { Modal } from '../../../components/ds/layout/Modal';
import { Button } from '../../../components/ds/foundation/Button';
import { Table } from '../../../components/ds/layout/Table';
import { Badge } from '../../../components/ds/foundation/Badge';
import { Input } from '../../../components/ds/forms/Input';
import { Select } from '../../../components/ds/forms/Select';
import { FileUpload } from '../../../components/ds/forms/FileUpload';
import { Typography } from '../../../components/ds/foundation/Typography';
import { Checkbox } from '../../../components/ds/forms/Checkbox';

import { useCM } from '../../../constants/useCM';
import { useResetEffect } from '../../../infrastructure/hooks/useResetEffect';

export default function ImportExportHostModal() {
  const CM = useCM();
  const dispatch = useDispatch();
  const { isImportExportModalOpen, importExportMode, hosts, hostGroups } = useSelector((state) => state.host, shallowEqual);
  const [selectedHosts, setSelectedHosts] = useState([]);
  const [importList, setImportList] = useState([]);
  const [pendingPasswordHosts, setPendingPasswordHosts] = useState([]);
  const [passwordDrafts, setPasswordDrafts] = useState({});
  const [showPasswordPrompt, setShowPasswordPrompt] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [fileName, setFileName] = useState('export_hosts');
  const [exportFormat, setExportFormat] = useState('nativeXml');
  const [importGroupName, setImportGroupName] = useState(CM.importedPlaceholder);

  useResetEffect(({ importedPlaceholder }) => {
    if (isImportExportModalOpen) {
      if (importExportMode === 'export') {
        // Row selection (select-all + per-row checkboxes) is keyed by
        // rowId/isSelectable everywhere in this modal — those only exist on
        // parsed import preview rows, so export-mode hosts need the same
        // fields or every checkbox renders permanently disabled.
        const exportRows = hosts.map(h => ({ ...h, rowId: h.uid, isSelectable: true }));
        setImportList(exportRows);
        setSelectedHosts(exportRows.map(h => h.rowId));
      } else {
        setImportList([]);
        setSelectedHosts([]);
        setPendingPasswordHosts([]);
        setPasswordDrafts({});
        setShowPasswordPrompt(false);
        setImportGroupName(importedPlaceholder);
      }
    }
  }, [isImportExportModalOpen, importExportMode, hosts], { importedPlaceholder: CM.importedPlaceholder });

  if (!isImportExportModalOpen) return null;

  // A row clashing with a picked row of the file (same connection or alias)
  // waits until that row is unpicked.
  const handleToggleHost = (uid) => {
    setSelectedHosts((prev) => {
      if (prev.includes(uid)) return prev.filter((id) => id !== uid);
      const row = importList.find((h) => h.rowId === uid);
      return row && importRowBlockedReason(row, prev) ? prev : [...prev, uid];
    });
  };

  // Every row that can go in, keeping the rows already picked: of rows that
  // clash only one is picked.
  const handleToggleAll = () => {
    if (isAllSelected) {
      setSelectedHosts([]);
    } else {
      setSelectedHosts(pickImportRows(importList, [...selectedHosts, ...importList.map((h) => h.rowId)]));
    }
  };

  const deriveImportGroupName = (filename) => {
    const base = String(filename || '')
      .replace(/\.(xml|prefs|properties|txt)$/i, '')
      .trim();
    return base || CM.importedPlaceholder;
  };

  const handleFileChange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = parseHostsImportFile(event.target.result);
        if (!parsed.groups?.length) {
          setImportGroupName(deriveImportGroupName(file.name));
        }
        const listWithStatus = buildImportPreviewList(parsed, hosts);

        setImportList(listWithStatus);
        setSelectedHosts(pickImportRows(listWithStatus, listWithStatus.map((h) => h.rowId)));
      } catch (err) {
        dispatch(showStatusModal({
          type: 'error',
          title: CM.importErrorTitle,
          message: err.message || CM.importParseErrorMsg,
        }));
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  // Returns how many of the groups could not be deleted.
  const rollbackImportGroups = async (groupIds) => {
    let failed = 0;
    for (const groupId of [...groupIds].reverse()) {
      if (!groupId) continue;
      await dispatch(deleteHostGroup(groupId)).unwrap().catch(() => { failed += 1; });
    }
    return failed;
  };

  const createImportGroup = async (name) => {
    const previousGroups = store.getState().host.hostGroups;
    const groupsAfterCreate = await dispatch(createHostGroup({ name })).unwrap();
    const groupId = findNewGroupId(previousGroups, groupsAfterCreate);
    if (!groupId) {
      throw new Error(CM.failedToCreateImportGroupMsg(name));
    }
    return groupId;
  };

  const addImportedHost = async (hostData, groupId) => {
    const hostGroups = await dispatch(addHost({
      alias: hostData.alias,
      address: hostData.address,
      id: hostData.id,
      password: '',
      port: hostData.portNumber,
      groupId,
    })).unwrap();

    const addedHosts = flattenHostsFromGroups(hostGroups);
    return addedHosts.find((h) =>
      h.address === hostData.address &&
      h.port === hostData.portNumber &&
      h.id === hostData.id
    ) ?? null;
  };

  const handleAction = async () => {
    if (selectedHosts.length === 0) return;

    setIsProcessing(true);
    try {
      if (importExportMode === 'export') {
        const baseName = fileName || 'export_hosts';
        if (exportFormat === 'caXml') {
          const hostsToExport = hosts.filter(h => selectedHosts.includes(h.uid));
          exportHostsToXml(hostsToExport, `${baseName}.xml`);
        } else if (exportFormat === 'nativeJson') {
          exportHostGroupsToJson(hostGroups, selectedHosts, `${baseName}.json`);
        } else {
          exportHostGroupsToNativeXml(hostGroups, selectedHosts, `${baseName}.xml`);
        }
        dispatch(closeImportExportModal());
      } else {
        const hostsToImport = importList.filter((h) => selectedHosts.includes(h.rowId));
        const hostsToAdd = hostsToImport.filter((row) => row.isSelectable);

        const preflight = validateSelectedImportRows(hostsToAdd);
        if (!preflight.ok) {
          dispatch(showStatusModal({
            type: 'error',
            title: CM.importValidationFailedTitle,
            message: preflight.messages.join('\n'),
          }));
          return;
        }

        if (hostsToAdd.length === 0) {
          dispatch(showStatusModal({
            type: 'info',
            title: CM.importResultTitle,
            message: CM.importNoValidHostsMsg,
          }));
          return;
        }

        const skippedCount = hostsToImport.length - hostsToAdd.length;
        const importedWithoutPassword = [];
        const createdGroupIds = [];
        const importedGroupNames = [];

        const {
          ungrouped: ungroupedHosts,
          byGroup: hostsByGroup,
          unassigned: unassignedHosts,
        } = partitionImportRows(hostsToAdd);
        // Hosts added to a group that was already there (or the no-group
        // bucket): deleting the created groups doesn't remove these, so
        // they're rolled back one by one.
        const addedHostsInKeptGroups = [];

        // A group already named so (any case, as the server compares) takes
        // the hosts; only a new name makes a group.
        const importGroupId = async (name) => {
          const existing = findImportGroupId(store.getState().host.hostGroups, name);
          if (existing) return existing;
          const groupId = await createImportGroup(name);
          createdGroupIds.push(groupId);
          return groupId;
        };
        const noteGroupName = (name) => {
          if (!importedGroupNames.some((n) => groupNameKey(n) === groupNameKey(name))) importedGroupNames.push(name);
        };
        const addToGroup = async (hostData, groupId) => {
          // No groupId: the server adds the host to its no-group bucket.
          const addedHost = await addImportedHost(hostData, groupId === UNGROUPED_GROUP_ID ? undefined : groupId);
          if (!addedHost) return;
          importedWithoutPassword.push(addedHost);
          if (!createdGroupIds.includes(groupId)) addedHostsInKeptGroups.push(addedHost);
        };

        try {
          dispatch(setSkipAutoHostLogin(true));

          for (const [groupName, rows] of hostsByGroup) {
            const groupId = await importGroupId(groupName);
            noteGroupName(groupName);

            for (const hostData of rows) {
              await addToGroup(hostData, groupId);
            }
          }

          if (unassignedHosts.length > 0) {
            const fallbackName = importGroupName.trim() || CM.importedPlaceholder;
            const groupId = await importGroupId(fallbackName);
            noteGroupName(fallbackName);

            for (const hostData of unassignedHosts) {
              await addToGroup(hostData, groupId);
            }
          }

          for (const hostData of ungroupedHosts) {
            await addToGroup(hostData, UNGROUPED_GROUP_ID);
          }
          if (ungroupedHosts.length > 0) noteGroupName(CM.ungroupedHosts);

          const addedCount = hostsToAdd.length;
          const groupSummary = importedGroupNames.length > 0
            ? importedGroupNames.map((name) => `"${name}"`).join(', ')
            : '"Imported"';

          if (importedWithoutPassword.length > 0) {
            const draft = {};
            importedWithoutPassword.forEach((host) => { draft[host.uid] = ''; });
            setPasswordDrafts(draft);
            setPendingPasswordHosts(importedWithoutPassword);
            setShowPasswordPrompt(true);
          } else {
            dispatch(showStatusModal({
              type: 'success',
              title: CM.importResultTitle,
              message: CM.importSummaryMsg(addedCount, groupSummary, skippedCount),
            }));
            dispatch(closeImportExportModal());
          }
        } catch (err) {
          const groupsLeft = await rollbackImportGroups(createdGroupIds);
          const hostsLeft = [];
          for (const host of addedHostsInKeptGroups) {
            await dispatch(deleteHost(host.uid)).unwrap().catch(() => {
              hostsLeft.push(host.alias || host.address);
            });
          }
          // Whatever could not be removed is still in the host list, and a
          // later import would see those hosts as duplicates.
          const leftover = groupsLeft > 0 || hostsLeft.length > 0
            ? CM.importRollbackIncompleteMsg(groupsLeft, hostsLeft)
            : null;
          dispatch(showStatusModal({
            type: 'error',
            title: CM.importFailedTitle,
            message: [err?.message || CM.importRolledBackMsg, leftover].filter(Boolean).join(' '),
          }));
        } finally {
          dispatch(setSkipAutoHostLogin(false));
        }
      }
    } catch (err) {
      dispatch(showStatusModal({
        type: 'error',
        title: CM.importErrorTitle,
        message: err?.message || CM.importFailedMsg,
      }));
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePasswordDraftChange = (uid, value) => {
    setPasswordDrafts((prev) => ({ ...prev, [uid]: value }));
  };

  const handleApplyImportedPasswords = async () => {
    if (pendingPasswordHosts.length === 0) {
      dispatch(closeImportExportModal());
      return;
    }

    setIsProcessing(true);

    try {
      const passwordSaveFailed = [];
      let updatedCount = 0;

      for (const host of pendingPasswordHosts) {
        const password = passwordDrafts[host.uid] ?? '';
        if (password === '') continue;

        const payload = {
          id: host.id,
          address: host.address,
          port: Number(host.port),
          alias: host.alias,
          password,
        };

        try {
          await dispatch(editHost({ hostUid: host.uid, payload })).unwrap();
          updatedCount += 1;
        } catch {
          passwordSaveFailed.push(host.alias || host.id || host.uid);
        }
      }

      const messageParts = [];
      if (updatedCount > 0) {
        messageParts.push(CM.passwordSavedMsg(updatedCount));
      }
      if (passwordSaveFailed.length > 0) {
        messageParts.push(CM.passwordNotSavedMsg(passwordSaveFailed.join(', ')));
      }
      if (messageParts.length === 0) {
        messageParts.push(CM.noPasswordsEnteredMsg);
      }

      let statusType = 'success';
      if (updatedCount === 0) {
        statusType = passwordSaveFailed.length > 0 ? 'error' : 'info';
      } else if (passwordSaveFailed.length > 0) {
        statusType = 'info';
      }

      dispatch(showStatusModal({
        type: statusType,
        title: CM.importResultTitle,
        message: messageParts.join(' '),
      }));
      dispatch(closeImportExportModal());
    } finally {
      setIsProcessing(false);
      setPendingPasswordHosts([]);
      setPasswordDrafts({});
    }
  };

  const handleLoginAllImported = async () => {
    const hostsWithPassword = pendingPasswordHosts.filter(
      (host) => (passwordDrafts[host.uid] ?? '') !== ''
    );
    if (hostsWithPassword.length === 0) return;

    setIsProcessing(true);
    dispatch(setSkipAutoHostLogin(true));

    try {
      const savedUids = [];
      const passwordSaveFailed = [];

      for (const host of hostsWithPassword) {
        const password = passwordDrafts[host.uid] ?? '';
        const payload = {
          id: host.id,
          address: host.address,
          port: Number(host.port),
          alias: host.alias,
          password,
        };
        try {
          await dispatch(editHost({ hostUid: host.uid, payload })).unwrap();
          savedUids.push(host.uid);
        } catch {
          passwordSaveFailed.push(host.alias || host.id || host.uid);
        }
      }

      // Same batch login (and single consolidated result, HA follow-ups
      // included) as the sidebar's Login All — see hostLoginReport.js.
      const batch = savedUids.length > 0
        ? await dispatch(loginHostsBatch(savedUids)).unwrap()
        : null;
      const report = importLoginAllStatusModal(CM, { savedCount: savedUids.length, passwordSaveFailed, batch });
      if (report) dispatch(showStatusModal(report));
      dispatch(closeImportExportModal());
    } catch {
      dispatch(showStatusModal({
        type: 'error',
        title: CM.loginAll,
        message: CM.loginImportedFailedMsg,
      }));
    } finally {
      dispatch(setSkipAutoHostLogin(false));
      setIsProcessing(false);
      setPendingPasswordHosts([]);
      setPasswordDrafts({});
    }
  };

  const isPasswordPromptStep = showPasswordPrompt && pendingPasswordHosts.length > 0;
  const isPasswordStep = !showPasswordPrompt && importExportMode === 'import' && pendingPasswordHosts.length > 0;
  const hasPasswordDrafts = pendingPasswordHosts.some(
    (host) => (passwordDrafts[host.uid] ?? '') !== ''
  );
  const title = isPasswordPromptStep
    ? CM.importCompleteTitle
    : isPasswordStep
    ? CM.setPasswordsForImportedTitle
    : (importExportMode === 'export' ? CM.exportHosts : CM.importHosts);
  const actionLabel = isPasswordStep
    ? CM.applyPasswordsBtn
    : (importExportMode === 'export' ? CM.exportHost : CM.importHost);
  const icon = importExportMode === 'export' ? 'file_download' : 'file_upload';

  const selectable = importList.filter(h => h.isSelectable);
  // All selected: no other row can be added (of clashing rows only one goes
  // in, whichever was picked).
  const isAllSelected = selectedHosts.length > 0 && !canPickMoreImportRows(importList, selectedHosts);
  const isSomeSelected = selectedHosts.length > 0 && !isAllSelected;
  const blockedReason = (host) => importRowBlockedReason(host, selectedHosts);
  const canPick = (host) => host.isSelectable && !blockedReason(host);
  const hasValidationErrors = importList.some((h) => h.validationError && !h.isDuplicate);
  const fileHasPrefsGroups = importList.some((row) => row.hasPrefsGroups);

  // Mirrors the footer's primary button, which switches target handler by
  // step. The password-prompt confirmation step and the initial file-picker
  // step have no text inputs, so Enter there never reaches this handler.
  const handleFormSubmit = isPasswordStep ? handleApplyImportedPasswords : handleAction;
  const isSubmitDisabled = isPasswordStep ? isProcessing : (selectedHosts.length === 0 || isProcessing);

  return (
    <Modal
      isOpen={isImportExportModalOpen}
      onClose={() => dispatch(closeImportExportModal())}
      title={title}
      icon={icon}
      loading={isProcessing}
      maxWidth="max-w-[720px]"
      testId="import-export-host"
      onSubmit={handleFormSubmit}
      submitDisabled={isSubmitDisabled}
      subtitle={isPasswordPromptStep
        ? CM.pendingPasswordsSubtitle(pendingPasswordHosts.length)
        : isPasswordStep
        ? CM.pendingPasswordsDesc
        : importExportMode === 'export'
        ? CM.exportHostsDesc
        : CM.importHostsDesc}
      footer={
        <div className="flex justify-between items-center w-full">
          <div className="flex items-center gap-4">
            {importExportMode === 'import' && importList.length > 0 && !isPasswordStep && (
              <Button
                variant="ghost"
                size="sm"
                icon="change_circle"
                onClick={() => { setImportList([]); setSelectedHosts([]); }}
              >
                {CM.changeFileBtn}
              </Button>
            )}
          </div>
          <div className="flex gap-3">
            {isPasswordPromptStep ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setPendingPasswordHosts([]);
                    setPasswordDrafts({});
                    setShowPasswordPrompt(false);
                    dispatch(showStatusModal({
                      type: 'success',
                      title: CM.importResultTitle,
                      message: CM.importedSetPasswordsLaterMsg(pendingPasswordHosts.length),
                    }));
                    dispatch(closeImportExportModal());
                  }}
                  disabled={isProcessing}
                >
                  {CM.no}
                </Button>
                <Button
                  variant="primary"
                  onClick={() => setShowPasswordPrompt(false)}
                  icon="lock"
                >
                  {CM.addPasswordsBtn}
                </Button>
              </>
            ) : (
            <>
            <Button
              data-testid="import-export-host-cancel-btn"
              variant="secondary"
              onClick={() => {
                if (isPasswordStep) {
                  dispatch(showStatusModal({
                    type: 'info',
                    title: CM.importResultTitle,
                    message: CM.passwordsSkippedMsg,
                  }));
                }
                dispatch(closeImportExportModal());
                setPendingPasswordHosts([]);
                setPasswordDrafts({});
              }}
              disabled={isProcessing}
            >
              {isPasswordStep ? CM.skip : CM.cancel}
            </Button>
            {isPasswordStep && (
              <Button
                variant="secondary"
                onClick={handleLoginAllImported}
                disabled={isProcessing || !hasPasswordDrafts}
                loading={isProcessing}
                icon="login"
              >
                {CM.loginAll}
              </Button>
            )}
            <Button
              data-testid="import-export-host-action-btn"
              variant="primary"
              onClick={isPasswordStep ? handleApplyImportedPasswords : handleAction}
              disabled={isPasswordStep ? isProcessing : (selectedHosts.length === 0 || isProcessing)}
              loading={isProcessing}
              icon={importExportMode === 'export' ? 'bolt' : icon}
              className="min-w-[120px]"
            >
              {actionLabel}
            </Button>
            </>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col h-[500px]">
        {isPasswordPromptStep ? (
          <div className="flex flex-col items-center justify-center flex-1 px-8 py-6 gap-5 text-center">
            <div className="space-y-1.5">
              <p className="text-16 font-bold text-slate-800 dark:text-slate-100">
                {CM.addPasswordsConfirmTitle}
              </p>
              <p className="text-14 text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
                {CM.addPasswordsConfirmDesc}
              </p>
            </div>
            <div className="w-full max-w-xs divide-y divide-slate-100 dark:divide-white/5 border border-slate-200 dark:border-white/8 rounded-xl overflow-hidden">
              {pendingPasswordHosts.map((host) => (
                <div key={host.uid} className="px-4 py-2.5 flex items-center gap-3 bg-white dark:bg-white/2">
                  <div className="min-w-0 text-left">
                    <p className="text-14 font-semibold text-slate-700 dark:text-slate-200 truncate">{host.alias || host.id}</p>
                    <p className="text-12 text-slate-400 font-mono truncate">{host.address}:{host.port}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : isPasswordStep ? (
          <div className="px-4 py-3 space-y-3 overflow-auto">
            {pendingPasswordHosts.map((host) => (
              <div key={host.uid} className="p-3 rounded-lg border border-slate-200 dark:border-slate-700">
                <div className="text-xs font-semibold mb-2">
                  {host.alias || host.id} ({host.address}:{host.port})
                </div>
                <Input
                  type="password"
                  size="sm"
                  placeholder={CM.hostPasswordPlaceholder}
                  value={passwordDrafts[host.uid] || ''}
                  onChange={(e) => handlePasswordDraftChange(host.uid, e.target.value)}
                />
              </div>
            ))}
          </div>
        ) : importExportMode === 'import' && importList.length === 0 ? (
            <div className="p-8">
              <FileUpload
                label={CM.importHostsXml}
                accept=".xml,.json,.prefs,.properties,.txt"
                onFileSelect={(file) => {
                  const event = { target: { files: [file] } };
                  handleFileChange(event);
                }}
              />
              <Typography variant="p" className="text-slate-500 mt-4 text-center text-13 max-w-[320px] mx-auto">
                {CM.importFormatHelp}
              </Typography>
            </div>
        ) : (
          <>
            <div className="px-4 py-2 bg-slate-50/50 dark:bg-bk-main/20 flex flex-col gap-2 border-b border-slate-100 dark:border-slate-800">
              {/* Format and file name get a row of their own: in the footer next to
                  the buttons they were squeezed until their labels broke apart. */}
              {importExportMode === 'export' && (
                <div data-testid="export-settings" className="grid grid-cols-1 sm:grid-cols-2 gap-3 py-1">
                  <Select
                    label={CM.exportFormatLabel}
                    size="sm"
                    value={exportFormat}
                    onChange={(e) => setExportFormat(e.target.value)}
                    options={[
                      { value: 'nativeXml', label: CM.formatNativeXml },
                      { value: 'nativeJson', label: CM.formatNativeJson },
                      { value: 'caXml', label: CM.formatCaXml },
                    ]}
                  />
                  <div className="flex items-end gap-2 min-w-0">
                    <Input
                      data-testid="export-filename-input"
                      label={CM.filenameLabel}
                      size="sm"
                      className="flex-1 min-w-0"
                      value={fileName}
                      onChange={(e) => setFileName(e.target.value)}
                      placeholder={CM.exportFilenamePlaceholder}
                    />
                    {/* Outside the field, so it never covers the end of the name. */}
                    <span className="h-8 flex items-center font-mono text-13 font-semibold text-slate-500 dark:text-slate-400">
                      {exportFormat === 'nativeJson' ? '.json' : '.xml'}
                    </span>
                  </div>
                </div>
              )}
              {importExportMode === 'import' && (
                fileHasPrefsGroups ? (
                  <Typography variant="caption" className="text-slate-500 text-12">
                    {CM.importGroupsHelp}
                  </Typography>
                ) : (
                  <div className="flex items-center gap-2">
                    <Typography variant="caption" className="font-bold text-slate-400 uppercase tracking-tight shrink-0">
                      {CM.groupLabel}
                    </Typography>
                    <div className="flex-1 max-w-xs">
                      <Input
                        size="sm"
                        value={importGroupName}
                        onChange={(e) => setImportGroupName(e.target.value)}
                        placeholder={CM.importedPlaceholder}
                      />
                    </div>
                    <Typography variant="caption" className="text-slate-400 text-12">
                      {CM.allHostsIntoGroupHelp}
                    </Typography>
                  </div>
                )
              )}
              {importExportMode === 'import' && fileHasPrefsGroups && (
                <div className="flex items-center gap-2">
                  <Typography variant="caption" className="font-bold text-slate-400 uppercase tracking-tight shrink-0">
                    {CM.fallbackGroupLabel}
                  </Typography>
                  <div className="flex-1 max-w-xs">
                    <Input
                      size="sm"
                      value={importGroupName}
                      onChange={(e) => setImportGroupName(e.target.value)}
                      placeholder={CM.importedPlaceholder}
                    />
                  </div>
                </div>
              )}
              {hasValidationErrors && (
                <Typography variant="caption" className="text-amber-600 dark:text-amber-400 text-12">
                  {CM.validationErrorRowsHelp}
                </Typography>
              )}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Checkbox
                    checked={isAllSelected}
                    indeterminate={isSomeSelected}
                    onChange={handleToggleAll}
                    disabled={selectable.length === 0}
                    label={CM.selectAll}
                    className="text-12! font-bold tracking-wider text-slate-500"
                  />
                </div>
                <Badge variant="yellow" size="sm">
                  {CM.selectedCountLabel(selectedHosts.length)}
                </Badge>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
               <Table
                  className="h-full"
                   columns={[
                    {
                      accessor: 'select',
                      header: '',
                      width: '48px',
                      render: (_, host) => {
                        const rowId = host.rowId;
                        const isSelected = selectedHosts.includes(rowId);
                        return (
                          <div
                            className="flex justify-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Checkbox
                              checked={isSelected}
                              onChange={() => (isSelected || canPick(host)) && handleToggleHost(rowId)}
                              disabled={!isSelected && !canPick(host)}
                            />
                          </div>
                        );
                      }
                    },
                    {
                      accessor: 'alias',
                      header: CM.name,
                      render: (alias, host) => (
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <Typography variant="caption" className={`font-bold ${host.isSelectable ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400'}`}>
                              {alias || CM.unnamedFallback}
                            </Typography>
                            {host.isDuplicate && (
                              <Badge variant="secondary" size="xs">{CM.duplicateLabel}</Badge>
                            )}
                            {host.validationError && !host.isDuplicate && (
                              <Badge variant="secondary" size="xs">{CM.invalidLabel}</Badge>
                            )}
                          </div>
                          {(host.validationError || blockedReason(host)) && (
                            <Typography variant="caption" className="text-12 text-amber-600 dark:text-amber-400">
                              {host.validationError || blockedReason(host)}
                            </Typography>
                          )}
                        </div>
                      )
                    },
                    { accessor: 'address', header: CM.address },
                    { accessor: 'port', header: CM.port },
                    ...(fileHasPrefsGroups ? [{
                      accessor: 'importGroupName',
                      header: CM.groupLabel,
                      render: (groupName, row) => (
                        <Typography variant="caption" className="text-slate-600 dark:text-slate-300">
                          {row.ungrouped ? CM.ungroupedHosts : (groupName || '—')}
                        </Typography>
                      ),
                    }] : []),
                  ]}
                  data={importList}
                  showEmptyStateAsRow
                  onRowClick={(host) => {
                    if (selectedHosts.includes(host.rowId) || canPick(host)) handleToggleHost(host.rowId);
                  }}
                  rowClassName={(host) => {
                    const isSelected = selectedHosts.includes(host.rowId);
                    return `
                      ${isSelected ? 'bg-bk-yellow/3' : ''}
                      ${isSelected || canPick(host) ? 'cursor-pointer' : 'opacity-60 grayscale-[0.35]'}
                    `;
                  }}
               />
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
