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

const render = async ({ dbdir = '/db/testdb' } = {}) => {
  const fixed = {
    user: { preferences: { uiLocale: 'en' } },
    host: { selectedHostUid: 'host-1' },
    databaseUI: { isUnloadDatabaseModalOpen: true },
    database: {
      selectedDatabase: 'testdb',
      databasesByHost: { 'host-1': [{ dbname: 'testdb', dbdir }] },
      activeDatabasesByHost: {},
    },
  };
  const store = configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, () => value])) });
  await act(async () => root.render(<Provider store={store}><UnloadDatabaseModal /></Provider>));
};
const click = element => act(async () => element.click());
const byTestId = id => container.querySelector(`[data-testid="${id}"]`);

const radio = (name, value) => container.querySelector(`input[type="radio"][name="${name}"][value="${value}"]`);
const pick = element => act(async () => {
  element.click();
});
const type = (element, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('why the unload cannot run', () => {
  it('shows no reason while it can run', async () => {
    await render();
    expect(byTestId('unload-database-run-btn').disabled).toBe(false);
    expect(byTestId('unload-database-blocked-reason')).toBeNull();
  });

  it('shows the first reason next to the disabled run button', async () => {
    await render();
    await pick(radio('schemaScope', 'none'));
    await pick(radio('dataScope', 'none'));
    expect(byTestId('unload-database-run-btn').disabled).toBe(true);
    expect(byTestId('unload-database-blocked-reason').textContent).toBe(CM.unloadNeedsScope);

    await pick(radio('dataScope', 'selected'));
    expect(byTestId('unload-database-blocked-reason')).toBeNull();
    const selectAll = [...container.querySelectorAll('label')]
      .find(label => label.textContent.trim() === CM.selectAll).querySelector('input[type="checkbox"]');
    await pick(selectAll);
    expect(byTestId('unload-database-run-btn').disabled).toBe(true);
    expect(byTestId('unload-database-blocked-reason').textContent).toBe(CM.unloadNeedsTables);
  });

  it('says the table list is being read, not to choose a table, until it comes', async () => {
    let answer;
    mocks.getClassInfo.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await render();
    const reason = byTestId('unload-database-blocked-reason');
    expect(reason.textContent).toBe(CM.unloadTablesLoading);
    expect(reason.parentElement.className).not.toContain('text-rose');
    expect(byTestId('unload-database-run-btn').disabled).toBe(true);
    await act(async () => answer(classInfo('t1')));
    expect(byTestId('unload-database-blocked-reason')).toBeNull();
  });

  it('says there is no table to choose when the database has none', async () => {
    mocks.getClassInfo.mockResolvedValue(classInfo());
    await render();
    expect(byTestId('unload-database-blocked-reason').textContent).toBe(CM.unloadNoTables);
    expect(byTestId('unload-database-run-btn').disabled).toBe(true);
  });

  it('says the table list could not be read, not that there is no table, when the read fails', async () => {
    mocks.getClassInfo.mockRejectedValue(new Error('CMS is not reachable'));
    await render();
    expect(byTestId('unload-database-blocked-reason').textContent).toBe(CM.tableListLoadFailed);
    expect(byTestId('unload-database-run-btn').disabled).toBe(true);
  });

  it('names a missing target directory', async () => {
    await render();
    await type(container.querySelector('input[name="targetDirectory"]'), '');
    expect(byTestId('unload-database-run-btn').disabled).toBe(true);
    expect(byTestId('unload-database-blocked-reason').textContent).toBe(CM.unloadNeedsTargetDirectory);
  });
});

describe('a failed unload', () => {
  it('shows the error CMS gave instead of a fixed checklist', async () => {
    mocks.submitUnload.mockRejectedValue(Object.assign(new Error('Permission denied: /out'), { jobTerminalFailure: true }));
    await render();
    await click(byTestId('unload-database-run-btn'));
    expect(container.textContent).toContain('Permission denied: /out');
    expect(container.textContent).not.toContain(CM.thingsToCheck);
    expect(byTestId('modal-status-retry-btn')).not.toBeNull();
  });
});
