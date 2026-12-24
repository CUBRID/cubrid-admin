import { isValidLoadCount, LOAD_COUNT_MIN, LOAD_COUNT_MAX } from '@api-interfaces';
import { useState, useEffect } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { closeLoadDatabaseModal } from '../databaseSlice';
import { dbKey } from '../dbKey';
import { databaseApi } from '../databaseApi';
import { databaseJobApi } from '../databaseJobApi';
import { useCmsJob } from '../../../infrastructure/hooks/useCmsJob';
import { getCmsJobLoadingSubtitle } from '../../../infrastructure/cmsJob/cmsJobUi';
import { useCM } from '../../../constants/useCM';
import LoadResultView from './LoadResultView';

import LoadConfigSection from './load/LoadConfigSection';
import LoadSourceSection from './load/LoadSourceSection';
import LoadOptionsSection from './load/LoadOptionsSection';

import { Modal } from '../../../components/ds/layout/Modal';
import { Button } from '../../../components/ds/foundation/Button';
import { Typography } from '../../../components/ds/foundation/Typography';
import { Icon } from '../../../components/ds/foundation/Icon';
import { EmptyState } from '../../../components/ds/feedback/EmptyState';
import { useActionState } from '../../../infrastructure/hooks/useActionState';
import { ModalStatusLoading,
  ModalStatusSuccess,
  ModalStatusError,
} from '../../../components/ds/feedback/ActionStatus';
import { useResetEffect } from '../../../infrastructure/hooks/useResetEffect';
import { loadLoginRefused } from './load/loadLoginRefused';

// loaddb ran only when CMS gave back its output (the job's log) or its exit status (ts_loaddb's
// "loaddb failed with exit status"). A load turned away before it (no login, an HA database,
// a missing file, a running database) or interrupted has neither. One that stopped at its
// login (loadLoginRefused) loaded nothing.
const LOADDB_EXIT_STATUS = /loaddb failed with exit status/i;
const loaddbRan = (job) => {
  const log = job?.result?.log;
  if (Array.isArray(log) ? log.length > 0 : Boolean(log)) return true;
  return [job?.error?.cmsNote, job?.error?.message].some((text) => typeof text === 'string' && LOADDB_EXIT_STATUS.test(text));
};
const loadJobRan = (job) => loaddbRan(job) && !loadLoginRefused(job);
const loadRanAndFailed = (err) => Boolean(err?.jobTerminalFailure) && loadJobRan(err.job);

export default function LoadDatabaseModal() {
  const CM = useCM();
  const dispatch = useDispatch();
  const { isLoadDatabaseModalOpen: isLoadDBModalOpen } = useSelector((state) => state.databaseUI, shallowEqual);
  const { selectedDatabase, activeDatabasesByHost, loggedInDatabases } = useSelector((state) => state.database, shallowEqual);
  const { selectedHostUid } = useSelector((state) => state.host, shallowEqual);
  const activeDatabases = activeDatabasesByHost[selectedHostUid] || [];

  const isActive = !!selectedDatabase && activeDatabases?.includes(selectedDatabase);
  // Load only ever targets an offline database, so this can't be satisfied by
  // logging in right now — it must have happened earlier, while the database
  // was still online (loggedInDatabases persists across stop, see
  // databaseCoreSlice's stopDatabase.fulfilled). Enforces the required
  // sequence: start -> Login Database -> stop -> Load.
  const isLoggedIn = !!selectedDatabase && loggedInDatabases.includes(dbKey(selectedHostUid, selectedDatabase));

  const {
    error: actionError,
    startAction,
    endSuccess,
    endError,
    resetAction,
    isLoading,
    isSuccess,
    isError,
  } = useActionState();
  const { runJob, background, wasBackgrounded } = useCmsJob();
  const [jobStatus, setJobStatus] = useState(null);
  // loaddb's output (counts and failed lines), shown after the job ends.
  const [resultLog, setResultLog] = useState(null);
  // The failed load ran with "No log": the database may be damaged, so the
  // way back is a backup, not running it again.
  const [failedWithoutLog, setFailedWithoutLog] = useState(false);

  const [unloadList, setUnloadList] = useState([]);
  const [selectedUnload, setSelectedUnload] = useState('');
  const [dataSource, setDataSource] = useState([]);
  const [radio, setRadio] = useState(0);

  const [formData, setFormData] = useState({
    targetDbName: '',
    dbUsername: 'dba',
    dbPassword: '',
    unloadFiles: {
      schema: '',
      object: '',
      index: '',
      trigger: '',
    },
    checkBoxes: {
      schema: false,
      object: false,
      index: false,
      trigger: false,
      checkoption: false,
      nolog: false,
      oiduse: false,
      statisticsuse: false,
      estimated: false,
      period: true,
      errorcontrolfile: false,
      ignoreclassfile: false,
    },
    values: {
      estimated: '',
      period: '10000',
      errorcontrolfile: '',
      ignoreclassfile: '',
    },
  });

  const updateDataSource = (rawData) => {
    const convertedList = Object.entries(rawData)
      .filter(([key]) => key !== 'dbname')
      .map(([key, value]) => {
        const [path, date] = value.split(';');
        return {
          loadType: key,
          path,
          date,
          key: Math.random().toString(36).substr(2, 4),
          checked: false,
        };
      });
    setDataSource(convertedList);
  };

  useResetEffect(() => {
    if (isLoadDBModalOpen && selectedDatabase) {
      setFormData((prev) => ({
        ...prev,
        targetDbName: selectedDatabase,
      }));
    }
  }, [isLoadDBModalOpen, selectedDatabase]);
  useEffect(() => {
    if (isLoadDBModalOpen && selectedDatabase) {
      resetAction();
      if (!isLoggedIn) return;

      databaseApi.getUnloadInfo(selectedHostUid).then((res) => {
        const dbs = res.database || [];
        setUnloadList(dbs);
        if (dbs.length > 0) {
          const firstDb = dbs[0];
          setSelectedUnload(firstDb.dbname);
          updateDataSource(firstDb);
        }
      }).catch((err) => console.error('Failed to fetch unload info:', err));
    }
  }, [isLoadDBModalOpen, selectedDatabase, selectedHostUid, isLoggedIn, resetAction]);

  if (!isLoadDBModalOpen) return null;

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleRadioChange = (newRadio) => {
    const radioVal = Number(newRadio);
    setRadio(radioVal);
    if (radioVal === 0) {
      // select from list: clear selectFromLocal states
      setFormData((prev) => ({
        ...prev,
        checkBoxes: {
          ...prev.checkBoxes,
          schema: false,
          object: false,
          index: false,
          trigger: false,
        },
        unloadFiles: {
          schema: '',
          object: '',
          index: '',
          trigger: '',
        },
      }));
    } else {
      // select from local system: clear table selection
      setDataSource((prev) =>
        prev.map((item) => ({ ...item, checked: false }))
      );
    }
  };

  const handleUnloadSelectChange = (dbname) => {
    setSelectedUnload(dbname);
    const db = unloadList.find((d) => d.dbname === dbname);
    if (db) updateDataSource(db);
  };

  const handleTableCheckboxChange = (checked, key) => {
    setDataSource((prev) => {
      const targetRow = prev.find((item) => item.key === key);
      if (!targetRow) return prev;

      return prev.map((item) => {
        if (item.key === key) {
          return { ...item, checked };
        }
        if (checked && item.loadType === targetRow.loadType) {
          return { ...item, checked: false };
        }
        return item;
      });
    });
  };

  const handleCheckBoxChange = (id, checked) => {
    setFormData((prev) => {
      const newCheckBoxes = { ...prev.checkBoxes, [id]: checked };
      const newValues = { ...prev.values };
      const newUnloadFiles = { ...prev.unloadFiles };

      if (id === 'estimated') {
        newValues.estimated = checked ? (prev.values.estimated || '5000') : '';
      } else if (id === 'period') {
        newValues.period = checked ? (prev.values.period || '10000') : '';
      } else if (id === 'errorcontrolfile' && !checked) {
        newValues.errorcontrolfile = '';
      } else if (id === 'ignoreclassfile' && !checked) {
        newValues.ignoreclassfile = '';
      } else if (['schema', 'object', 'index', 'trigger'].includes(id) && !checked) {
        newUnloadFiles[id] = '';
      }

      return {
        ...prev,
        checkBoxes: newCheckBoxes,
        values: newValues,
        unloadFiles: newUnloadFiles,
      };
    });
  };

  const handleValueChange = (id, value) => {
    setFormData((prev) => ({
      ...prev,
      values: { ...prev.values, [id]: value },
    }));
  };

  const handleUnloadPathChange = (type, value) => {
    setFormData((prev) => ({
      ...prev,
      unloadFiles: { ...prev.unloadFiles, [type]: value },
    }));
  };

  const handleLoadDatabase = async () => {
    if (!selectedHostUid || !selectedDatabase || !isLoggedIn || !isFormValid) return;

    const noLog = formData.checkBoxes.nolog;
    setFailedWithoutLog(false);
    startAction();
    try {
      const toYesNo = (val) => (val ? 'yes' : 'no');
      let loadObject = {};

      if (radio === 0) {
        ['index', 'schema', 'object', 'trigger'].forEach((item) => {
          const found = dataSource.find((res) => res.checked && res.loadType === item);
          loadObject[item] = found ? found.path : 'none';
        });
      } else {
        loadObject = {
          index: formData.checkBoxes.index ? formData.unloadFiles.index : 'none',
          schema: formData.checkBoxes.schema ? formData.unloadFiles.schema : 'none',
          object: formData.checkBoxes.object ? formData.unloadFiles.object : 'none',
          trigger: formData.checkBoxes.trigger ? formData.unloadFiles.trigger : 'none',
        };
      }

      const payload = {
        dbname: selectedDatabase,
        ...loadObject,
        // Sent as-is from the form fields, always — omitting --user entirely
        // makes CUBRID's loaddb default to PUBLIC (not DBA), which typically
        // can't create classes, so a visible, always-sent value here is
        // safer than a clever fallback the user can't see or override.
        _DBID: formData.dbUsername,
        _DBPASSWD: formData.dbPassword,
        // Inverted on purpose: the checkboxes are labeled "Don't use OID" /
        // "Don't update statistics" (checked = disable), but CMS's oiduse/
        // statisticsuse fields are worded the other way — CMS only adds
        // --no-oid/--no-statistics when the value is "no", so checked here
        // must send "no", not "yes".
        oiduse: formData.checkBoxes.oiduse ? 'no' : 'yes',
        statisticsuse: formData.checkBoxes.statisticsuse ? 'no' : 'yes',
        nolog: toYesNo(formData.checkBoxes.nolog),
        period: formData.checkBoxes.period ? formData.values.period : 'none',
        estimated: formData.checkBoxes.estimated ? formData.values.estimated : 'none',
        errorcontrolfile: formData.checkBoxes.errorcontrolfile ? formData.values.errorcontrolfile : 'none',
        ignoreclassfile: formData.checkBoxes.ignoreclassfile ? formData.values.ignoreclassfile : 'none',
        checkoption: formData.checkBoxes.checkoption ? 'both' : 'load',
      };

      setResultLog(null);
      const job = await runJob(
        () => databaseJobApi.submitLoad(selectedHostUid, selectedDatabase, payload),
        {
          onProgress: (j) => setJobStatus(j.jobStatus ?? j.status),
          // Continued in the background, the result window gives the same
          // backup guidance for a failed load without logging.
          failureGuidance: noLog ? (j) => (loadJobRan(j) ? 'loadNoLogFailedGuidance' : undefined) : undefined,
        }
      );
      if (!wasBackgrounded()) {
        setResultLog(job?.result?.log ?? null);
        endSuccess();
      }
    } catch (err) {
      if (!wasBackgrounded()) {
        setResultLog(err?.job?.result?.log ?? null);
        // Only a load that ran and failed: one turned away before it started
        // (the server's login check, or the database refusing the login)
        // left the database as it was, and one whose end could not be read
        // may have succeeded.
        setFailedWithoutLog(noLog && loadRanAndFailed(err));
        endError(typeof err === 'string' ? err : (err.message || CM.failure));
      }
    }
  };

  const handleClose = () => {
    dispatch(closeLoadDatabaseModal());
    resetAction();
  };

  const getValidationError = () => {
    if (radio === 0) {
      if (!selectedUnload) {
        return CM.errLoadFileFromList;
      }
      const hasChecked = dataSource.some((row) => row.checked);
      if (!hasChecked) {
        return CM.errNoSelectedPath;
      }
    } else if (radio === 1) {
      const { schema, object, index, trigger } = formData.checkBoxes;
      if (!schema && !object && !index && !trigger) {
        return CM.errLoadFileFromSys;
      }
      if (schema && !formData.unloadFiles.schema?.trim()) {
        return CM.errLoadSchema;
      }
      if (object && !formData.unloadFiles.object?.trim()) {
        return CM.errLoadObjects;
      }
      if (index && !formData.unloadFiles.index?.trim()) {
        return CM.errLoadIndex;
      }
      if (trigger && !formData.unloadFiles.trigger?.trim()) {
        return CM.errLoadTrigger;
      }
    }

    if (formData.checkBoxes.estimated) {
      const val = formData.values.estimated;
      if (!isValidLoadCount(val)) {
        return `${CM.estimatedInstances}: ${CM.loadCountRange(LOAD_COUNT_MIN, LOAD_COUNT_MAX)}`;
      }
    }

    if (formData.checkBoxes.period) {
      const val = formData.values.period;
      if (!isValidLoadCount(val)) {
        return `${CM.insertionCountPeriodicCommit}: ${CM.loadCountRange(LOAD_COUNT_MIN, LOAD_COUNT_MAX)}`;
      }
    }

    if (formData.checkBoxes.errorcontrolfile) {
      if (!formData.values.errorcontrolfile?.trim()) {
        return CM.errControlFile;
      }
    }

    if (formData.checkBoxes.ignoreclassfile) {
      if (!formData.values.ignoreclassfile?.trim()) {
        return CM.errClassFile;
      }
    }

    return null;
  };

  const validationError = getValidationError();
  const isFormValid = !isActive && !!formData.dbUsername && !validationError;

  const handleFormSubmit = () => {
    if (!isFormValid) return;
    handleLoadDatabase();
  };

  if (isLoading) {
    return (
      <Modal isOpen title={CM.loadDatabase} icon="download" onClose={handleClose} maxWidth="720px">
        <ModalStatusLoading
          title={CM.loadDatabase}
          subtitle={getCmsJobLoadingSubtitle(selectedDatabase, jobStatus, CM)}
          onBackground={() => { background(); handleClose(); }}
        />
      </Modal>
    );
  }

  if (isSuccess) {
    return (
      <Modal isOpen title={CM.loadDatabase} icon="download" iconVariant="success" onClose={handleClose} maxWidth="720px">
        <ModalStatusSuccess
          title={CM.success}
          message={CM.jobCompletedSuccess(CM.loadDatabase)}
          onConfirm={handleClose}
          confirmText={CM.ok}
        >
          <LoadResultView log={resultLog} />
        </ModalStatusSuccess>
      </Modal>
    );
  }

  if (isError) {
    return (
      <Modal isOpen title={CM.loadDatabase} icon="database_upload" iconVariant="danger" onClose={resetAction} maxWidth="700px">
        <ModalStatusError
          title={CM.failure}
          error={actionError}
          guidance={failedWithoutLog ? CM.loadNoLogFailedGuidance : CM.loadDbGuidance}
          onRetry={failedWithoutLog ? undefined : handleLoadDatabase}
          onCancel={resetAction}
          cancelText={CM.close}
        >
          <LoadResultView log={resultLog} />
        </ModalStatusError>
      </Modal>
    );
  }

  if (!isLoggedIn) {
    return (
      <Modal
        isOpen={isLoadDBModalOpen}
        onClose={handleClose}
        title={CM.loadDatabase}
        icon="download"
        maxWidth="480px"
        testId="load-database"
        footer={
          <div className="flex justify-end w-full">
            <Button data-testid="load-database-cancel-btn" variant="secondary" onClick={handleClose}>{CM.close}</Button>
          </div>
        }
      >
        <EmptyState
          icon="lock"
          accent="amber"
          title={CM.loadDbLoginRequiredTitle}
          subtitle={CM.loadDbLoginRequiredMsg}
        />
      </Modal>
    );
  }

  return (
    <Modal
      isOpen={isLoadDBModalOpen}
      onClose={handleClose}
      title={CM.loadDatabase}
      subtitle={
        validationError ? (
          <span className="text-rose-600 dark:text-rose-400 flex items-center gap-1 font-semibold transition-colors duration-150">
            <Icon name="error" size="13px" className="shrink-0" />
            {validationError}
          </span>
        ) : (
          CM.loadDatabaseMsg
        )
      }
      icon="download"
      maxWidth="720px"
      testId="load-database"
      onSubmit={handleFormSubmit}
      submitDisabled={!isFormValid}
      footer={
        <div className="flex justify-end gap-2 w-full">
          <Button data-testid="load-database-cancel-btn" variant="ghost" onClick={handleClose}>{CM.cancel}</Button>
          <Button data-testid="load-database-run-btn" onClick={handleLoadDatabase} icon="play_circle" disabled={!isFormValid}>
            {CM.ok}
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {isActive && (
          <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-center gap-2.5 text-amber-700 dark:text-amber-400 text-xs">
            <Icon name="warning" size="sm" />
            <span>{CM.loadRequiresStoppedMsg}</span>
          </div>
        )}
        <LoadConfigSection formData={formData} handleInputChange={handleInputChange} />
        <LoadSourceSection
          radio={radio}
          setRadio={handleRadioChange}
          selectedUnload={selectedUnload}
          handleUnloadSelectChange={handleUnloadSelectChange}
          unloadList={unloadList}
          dataSource={dataSource}
          handleTableCheckboxChange={handleTableCheckboxChange}
          formData={formData}
          handleCheckBoxChange={handleCheckBoxChange}
          handleUnloadPathChange={handleUnloadPathChange}
        />
        <LoadOptionsSection
          formData={formData}
          handleCheckBoxChange={handleCheckBoxChange}
          handleValueChange={handleValueChange}
        />
      </div>
    </Modal>
  );
}
