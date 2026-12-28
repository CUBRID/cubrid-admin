import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UnloadDatabaseModal from './UnloadDatabaseModal';
import { CM } from '../../../constants/cmLabels';

const mocks = vi.hoisted(() => ({ submitUnload: vi.fn(), getClassInfo: vi.fn() }));
vi.mock('../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../databaseApi', () => ({ databaseApi: { getClassInfo: mocks.getClassInfo } }));
vi.mock('../databaseJobApi', () => ({ databaseJobApi: { submitUnload: mocks.submitUnload } }));
vi.mock('../../../infrastructure/hooks/useCmsJob', () => ({
  useCmsJob: () => ({ runJob: submit => submit(), background: () => {}, wasBackgrounded: () => false }),
}));

const classInfo = (...names) => ({ userclass: [{ class: names.map(classname => ({ classname })) }] });

let root, container;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.getClassInfo.mockResolvedValue(classInfo('t1', 't2'));
  mocks.submitUnload.mockResolvedValue({ result: {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const render = async ({ dbdir = '/db/testdb', active = {} } = {}) => {
  const fixed = {
    user: { preferences: { uiLocale: 'en' } },
    host: { selectedHostUid: 'host-1' },
    databaseUI: { isUnloadDatabaseModalOpen: true },
    database: {
      selectedDatabase: 'testdb',
      databasesByHost: { 'host-1': [{ dbname: 'testdb', dbdir }] },
      activeDatabasesByHost: active,
    },
  };
  const store = configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])) });
  await act(async () => root.render(<Provider store={store}><UnloadDatabaseModal /></Provider>));
};
const click = element => act(async () => element.click());
const byTestId = id => container.querySelector(`[data-testid="${id}"]`);

describe('the unload table list', () => {
  it('shows the error and a retry button when the list could not be read, not "no tables"', async () => {
    mocks.getClassInfo.mockRejectedValueOnce(new Error('CMS is not reachable'));
    await render();
    expect(byTestId('unload-tables-error').textContent).toContain(CM.tableListLoadFailed);
    expect(byTestId('unload-tables-error').textContent).toContain('CMS is not reachable');
    expect(container.textContent).not.toContain(CM.noTablesAvailableMsg);

    await click(byTestId('unload-tables-retry-btn'));
    expect(mocks.getClassInfo).toHaveBeenCalledTimes(2);
    expect(byTestId('unload-tables-error')).toBeNull();
    expect(container.textContent).toContain('t1');
    expect(container.textContent).not.toContain(CM.noTablesAvailableMsg);
  });

  it('shows the latest read\'s list when an earlier read fails after it', async () => {
    let failFirst;
    mocks.getClassInfo
      .mockReturnValueOnce(new Promise((_, reject) => { failFirst = reject; }))
      .mockResolvedValueOnce(classInfo('t1', 't2'));
    await render();
    // The database starts while the first read is still waiting: the list is read again.
    await render({ active: { 'host-1': ['testdb'] } });
    expect(mocks.getClassInfo).toHaveBeenCalledTimes(2);
    await act(async () => failFirst(new Error('CMS is not reachable')));
    expect(byTestId('unload-tables-error')).toBeNull();
    expect(container.textContent).toContain('t1');
    expect(container.textContent).not.toContain(CM.noTablesAvailableMsg);
  });

  it('says "no tables" only when the list was read and is empty', async () => {
    mocks.getClassInfo.mockResolvedValue(classInfo());
    await render();
    expect(byTestId('unload-tables-error')).toBeNull();
    expect(container.textContent).toContain(CM.noTablesAvailableMsg);
  });
});
