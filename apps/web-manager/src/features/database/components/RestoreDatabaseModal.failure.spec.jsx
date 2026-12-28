import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RestoreDatabaseModal from './RestoreDatabaseModal';
import { ConfirmProvider } from '../../../infrastructure/context/ConfirmContext';
import { CM } from '../../../constants/cmLabels';

const mocks = vi.hoisted(() => ({ submitRestore: vi.fn(), getBackupList: vi.fn() }));
vi.mock('../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../databaseApi', () => ({ databaseApi: { getBackupList: mocks.getBackupList } }));
vi.mock('../databaseJobApi', () => ({ databaseJobApi: { submitRestore: mocks.submitRestore } }));
vi.mock('../../../infrastructure/hooks/useCmsJob', () => ({
  useCmsJob: () => ({ runJob: submit => submit(), background: () => {}, wasBackgrounded: () => false }),
}));

// The engine's -633 message as CMS passes it on.
const OTHER_DB_BACKUP = '/backup/demodb_bk0v000 is a backup of database demodb created on 12/01/26 10:00:00 instead of given database demodb created on 12/10/26 09:00:00';
const failedJob = (note) => Object.assign(new Error(note), {
  jobTerminalFailure: true,
  job: { error: { message: note, cmsNote: note, type: '/errors/cms/request_failed' } },
});

let root, container;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.getBackupList.mockResolvedValue({});
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const render = async () => {
  const fixed = {
    user: { preferences: { uiLocale: 'en' } },
    host: { selectedHostUid: 'host-1' },
    databaseUI: { isRestoreDatabaseModalOpen: true },
    database: { selectedDatabase: 'demodb', databasesByHost: { 'host-1': [{ dbname: 'demodb' }] } },
    databaseOperation: { databaseBackups: {} },
  };
  const store = configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])) });
  await act(async () => root.render(<Provider store={store}><ConfirmProvider><RestoreDatabaseModal /></ConfirmProvider></Provider>));
};
// Where the restore asks to be confirmed first, agree.
const agree = async () => {
  const button = document.querySelector('[data-testid="restore-database-confirm-confirm-btn"]');
  if (button) await act(async () => button.click());
};
const runRestore = async () => {
  await act(async () => container.querySelector('[data-testid="restore-database-execute-btn"]').click());
  await agree();
};

describe('a failed restore', () => {
  it('is titled "Restore failed" and shows the engine text as it is, without a fixed checklist', async () => {
    mocks.submitRestore.mockRejectedValue(failedJob('Database(demodb) is active state.'));
    await render();
    await runRestore();
    expect(container.textContent).toContain(CM.restoreFailed);
    expect(container.textContent).toContain('Database(demodb) is active state.');
    expect(container.textContent).not.toContain(CM.thingsToCheck);
    for (const line of CM.restoreDbGuidance) expect(container.textContent).not.toContain(line);
  });

  it('says the backup is of an earlier database with the same name for -633', async () => {
    mocks.submitRestore.mockRejectedValue(failedJob(OTHER_DB_BACKUP));
    await render();
    await runRestore();
    expect(container.textContent).toContain(CM.restoreFailed);
    expect(container.textContent).toContain(OTHER_DB_BACKUP);
    expect(container.textContent).toContain(CM.restoreOtherDbBackupGuidance[0]);
  });

  it('drops the -633 guidance when the next try fails for another reason', async () => {
    mocks.submitRestore.mockRejectedValueOnce(failedJob(OTHER_DB_BACKUP));
    mocks.submitRestore.mockRejectedValueOnce(failedJob('Database(demodb) is active state.'));
    await render();
    await runRestore();
    await act(async () => container.querySelector('[data-testid="modal-status-retry-btn"]').click());
    await agree();
    expect(mocks.submitRestore).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Database(demodb) is active state.');
    expect(container.textContent).not.toContain(CM.restoreOtherDbBackupGuidance[0]);
  });
});
