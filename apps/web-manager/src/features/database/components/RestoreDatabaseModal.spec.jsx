import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import RestoreDatabaseModal from './RestoreDatabaseModal';
import uiReducer from '../databaseUISlice';
import databaseCoreReducer from '../databaseCoreSlice';
import databaseOperationReducer from '../databaseOperationSlice';
import { CmsJobProvider } from '../../../infrastructure/context/CmsJobContext';
import { ConfirmProvider } from '../../../infrastructure/context/ConfirmContext';
import { CM } from '../../../constants/cmLabels';

const mocks = vi.hoisted(() => ({ submitRestore: vi.fn(), run: vi.fn(), getBackupList: vi.fn() }));
vi.mock('../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../databaseJobApi', async importOriginal => ({
  ...await importOriginal(),
  databaseJobApi: { submitRestore: mocks.submitRestore, listRecent: async () => [] },
}));
vi.mock('../../../infrastructure/services/cmsJobRunner', () => ({
  runCmsJobInBackground: mocks.run, isCmsJobPolling: () => false,
  cancelAllCmsJobPolls: vi.fn(), cancelCmsJobPoll: vi.fn(),
}));
vi.mock('../databaseApi', () => ({ databaseApi: { getBackupList: mocks.getBackupList } }));
// The tray's shared result popup isn't under test here.
vi.mock('../../../infrastructure/cmsJob/JobResultModal', () => ({ JobResultModal: () => null }));

let container;
let root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const fixed = {
    auth: { isAuthenticated: true }, user: { preferences: { uiLocale: 'en' } },
    host: { selectedHostUid: 'host-1' },
  };
  const store = configureStore({
    reducer: {
      ...Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])),
      database: databaseCoreReducer,
      databaseUI: uiReducer,
      databaseOperation: databaseOperationReducer,
    },
    preloadedState: {
      database: {
        ...databaseCoreReducer(undefined, { type: 'init' }),
        activeHostUid: 'host-1',
        selectedDatabase: 'demodb',
        databasesByHost: { 'host-1': [{ dbname: 'demodb', dbdir: '/db/demodb' }] },
      },
      databaseUI: { ...uiReducer(undefined, { type: 'init' }), isRestoreDatabaseModalOpen: true },
    },
  });
  mocks.getBackupList.mockResolvedValue({});
  mocks.submitRestore.mockResolvedValue({ jobId: 'job-1' });
  mocks.run.mockResolvedValue({ jobId: 'job-1', type: 'restore', dbname: 'demodb', jobStatus: 'succeeded', result: { success: true } });
  return act(async () => root.render(
    <Provider store={store}><ConfirmProvider><CmsJobProvider><RestoreDatabaseModal /></CmsJobProvider></ConfirmProvider></Provider>
  ));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const byTestId = (id) => document.querySelector(`[data-testid="${id}"]`);
const click = (el) => act(async () => el.click());

it('asks for confirmation, naming the database, before it starts a restore', async () => {
  await click(byTestId('restore-database-execute-btn'));

  const dialog = byTestId('restore-database-confirm-modal');
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain(CM.restoreConfirmTitle('demodb'));
  expect(dialog.textContent).toContain(CM.restoreConfirmOverwrite('demodb'));
  expect(dialog.textContent).toContain(CM.restoreConfirmBackupFromInfo);
  expect(dialog.textContent).toContain(CM.backupTimeLabel);
  expect(mocks.submitRestore).not.toHaveBeenCalled();
});

it('starts nothing when the confirmation is cancelled', async () => {
  await click(byTestId('restore-database-execute-btn'));
  await click(byTestId('restore-database-confirm-cancel-btn'));

  expect(byTestId('restore-database-confirm-modal')).toBeNull();
  expect(byTestId('restore-database-execute-btn')).not.toBeNull();
  expect(mocks.submitRestore).not.toHaveBeenCalled();
});

it('submits the restore once the user confirms', async () => {
  await click(byTestId('restore-database-execute-btn'));
  await click(byTestId('restore-database-confirm-confirm-btn'));

  expect(mocks.submitRestore).toHaveBeenCalledTimes(1);
  expect(mocks.submitRestore).toHaveBeenCalledWith('host-1', 'demodb', {
    date: 'backuptime', level: '0', partial: 'n', pathname: 'none', recoverypath: 'none',
  });
});
