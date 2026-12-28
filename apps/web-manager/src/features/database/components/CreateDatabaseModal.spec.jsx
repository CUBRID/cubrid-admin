import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
vi.mock('../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../databaseJobApi', async (importOriginal) => ({
  ...await importOriginal(),
  databaseJobApi: { submitCreate: vi.fn(), listRecent: async () => [] },
}));
const startInfo = vi.hoisted(() => ({ fails: false }));
// The create info read: failing, held until the test resolves it, or answered.
const createInfo = vi.hoisted(() => ({ fails: false, hold: false, resolve: null }));
vi.mock('../databaseSlice', () => {
  const settle = (p) => Object.assign(p, { unwrap: () => p });
  return {
    closeCreateDatabaseModal: () => ({ type: 'test/close' }),
    fetchCreateDatabaseInfo: () => () => settle(
      createInfo.fails ? Promise.reject(new Error('no answer'))
        : createInfo.hold ? new Promise((resolve) => { createInfo.resolve = () => resolve({ default_db_dir: '/db' }); })
          : Promise.resolve({ default_db_dir: '/db' })
    ),
    fetchDatabaseStartInfo: () => () => settle(startInfo.fails ? Promise.reject(new Error('no answer')) : Promise.resolve({})),
  };
});

import { CmsJobProvider } from '../../../infrastructure/context/CmsJobContext';
import CreateDatabaseModal from './CreateDatabaseModal';

let container;
let root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  startInfo.fails = false;
  createInfo.fails = false;
  createInfo.hold = false;
  createInfo.resolve = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const render = (dbs, hostEnvs = {}) => {
  const state = {
    auth: { isAuthenticated: true },
    databaseUI: { isCreateDatabaseModalOpen: true },
    database: { databasesByHost: { h1: dbs } },
    host: { selectedHostUid: 'h1', hostEnvs },
    user: { preferences: { uiLocale: 'en' } },
    layout: { statusModal: { isOpen: false } },
  };
  const store = configureStore({ reducer: (s = state) => s });
  return act(async () => root.render(<Provider store={store}><CmsJobProvider><CreateDatabaseModal /></CmsJobProvider></Provider>));
};
const typeInto = (testId, value) => act(async () => {
  const input = container.querySelector(`[data-testid="${testId}"]`);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const typeName = (value) => typeInto('create-database-name-input', value);
const pathOf = (testId) => container.querySelector(`[data-testid="${testId}"]`).value;
const next = () => container.querySelector('[data-testid="create-database-next-btn"]');

it("refuses a name the host's database list already has, replica ones too, as the engine compares (case-sensitive)", async () => {
  await render([{ dbname: 'demodb' }, { dbname: 'repdb', cmsListed: false }]);

  await typeName('demodb');
  expect(container.textContent).toContain('A database with this name already exists on this host');
  expect(next().disabled).toBe(true);

  await typeName('repdb');
  expect(container.textContent).toContain('A database with this name already exists on this host');
  expect(next().disabled).toBe(true);

  await typeName('DemoDB');
  expect(container.textContent).not.toContain('already exists');
  expect(next().disabled).toBe(false);
});

it('does not refuse a listed name when the database list could not be read again (it may have been deleted since)', async () => {
  startInfo.fails = true;
  await render([{ dbname: 'demodb' }]);

  await typeName('demodb');
  expect(container.textContent).not.toContain('already exists');
  expect(next().disabled).toBe(false);
});

it("takes the folder from the host's cached environment when the create info cannot be read, and the paths follow the name typed", async () => {
  createInfo.fails = true;
  await render([], { h1: { CUBRID_DATABASES: '/cached' } });
  const genericPath = () => container.querySelector('[data-testid="create-database-generic-path-input"]').value;
  expect(genericPath()).toBe('/cached');

  await typeName('newdb');
  expect(genericPath()).toBe('/cached/newdb');
});

it('derives the paths from the name typed before the default folder arrived', async () => {
  createInfo.hold = true;
  await render([]);
  await typeName('newdb');
  expect(pathOf('create-database-generic-path-input')).toBe('');

  await act(async () => createInfo.resolve());
  expect(pathOf('create-database-generic-path-input')).toBe('/db/newdb');
  expect(pathOf('create-database-log-path-input')).toBe('/db/newdb');
});

it('keeps a path the user typed when the default folder arrives later', async () => {
  createInfo.hold = true;
  await render([]);
  await typeName('newdb');
  await typeInto('create-database-generic-path-input', '/custom/newdb');

  await act(async () => createInfo.resolve());
  expect(pathOf('create-database-generic-path-input')).toBe('/custom/newdb');
  expect(pathOf('create-database-log-path-input')).toBe('/db/newdb');
});

it('lets an extra volume be Temp as well as Permanent, and names it for its type', async () => {
  await render([]);
  await typeName('newdb');
  await act(async () => next().click());
  const addBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim().endsWith('Add Volume'));
  await act(async () => addBtn.click());
  const choice = (value) => document.body.querySelector(`[data-testid="create-database-extra-volume-type-0-${value}"]`);
  const name = () => document.body.querySelector('[data-testid="create-database-extra-volume-size-0"]').closest('div.grid').querySelector('input').value;
  expect(choice('data').getAttribute('aria-checked')).toBe('true');
  expect(choice('temp').getAttribute('aria-checked')).toBe('false');
  expect(name()).toBe('newdb_data_001');

  await act(async () => choice('temp').click());
  expect(choice('temp').getAttribute('aria-checked')).toBe('true');
  expect(choice('data').getAttribute('aria-checked')).toBe('false');
  expect(name()).toBe('newdb_temp_001');
});

it('keeps a volume name the user typed when the volumes are numbered again', async () => {
  await render([]);
  await typeName('newdb');
  await act(async () => next().click());
  const addBtn = () => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim().endsWith('Add Volume'));
  await act(async () => addBtn().click());
  await act(async () => addBtn().click());
  const nameInput = (i) => document.body.querySelector(`[data-testid="create-database-extra-volume-size-${i}"]`).closest('div.grid').querySelector('input');
  const typeVolumeName = (i, value) => act(async () => {
    const input = nameInput(i);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const choice = (i, value) => document.body.querySelector(`[data-testid="create-database-extra-volume-type-${i}-${value}"]`);

  await typeVolumeName(0, 'archive');
  await act(async () => choice(1, 'temp').click());
  expect(nameInput(0).value).toBe('archive');
  expect(nameInput(1).value).toBe('newdb_temp_001');

  await act(async () => addBtn().click());
  expect(nameInput(0).value).toBe('archive');
  expect(nameInput(2).value).toBe('newdb_data_002');

  // Emptied, the name is automatic again.
  await typeVolumeName(0, '');
  await act(async () => choice(1, 'data').click());
  expect(nameInput(0).value).toBe('newdb_data_001');
});

const volumeHelpers = () => {
  const addBtn = () => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim().endsWith('Add Volume'));
  const nameInput = (i) => document.body.querySelector(`[data-testid="create-database-extra-volume-size-${i}"]`).closest('div.grid').querySelector('input');
  const typeVolumeName = (i, value) => act(async () => {
    const input = nameInput(i);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { addBtn, nameInput, typeVolumeName };
};

it('gives a new volume a number no typed name has, so two volumes never share a name', async () => {
  await render([]);
  await typeName('newdb');
  await act(async () => next().click());
  const { addBtn, nameInput, typeVolumeName } = volumeHelpers();
  await act(async () => addBtn().click());
  await act(async () => addBtn().click());
  await typeVolumeName(1, 'newdb_data_003');

  await act(async () => addBtn().click());
  expect(nameInput(0).value).toBe('newdb_data_001');
  expect(nameInput(1).value).toBe('newdb_data_003');
  expect(nameInput(2).value).toBe('newdb_data_004');
});

it('names a volume whose name was emptied before the volume step is left', async () => {
  await render([]);
  await typeName('newdb');
  await act(async () => next().click());
  const { addBtn, nameInput, typeVolumeName } = volumeHelpers();
  await act(async () => addBtn().click());
  await typeVolumeName(0, '');
  expect(nameInput(0).value).toBe('');

  await act(async () => next().click());
  await act(async () => container.querySelector('[data-testid="create-database-back-btn"]').click());
  expect(nameInput(0).value).toBe('newdb_data_001');
});
