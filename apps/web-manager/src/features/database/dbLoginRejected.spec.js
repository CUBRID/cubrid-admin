import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
vi.mock('./databaseApi', () => ({
  databaseApi: { loginDatabase: vi.fn(), loginDatabaseWithProfile: vi.fn() },
}));
import { databaseApi } from './databaseApi';
import { isDbLoginRejected } from './dbLoginRejected';
import databaseCore, { loginDatabase } from './databaseCoreSlice';
import databaseUI, { openLoginDatabaseModal, closeLoginDatabaseModal } from './databaseUISlice';

const rejection = (reason) => ({
  response: {
    status: 400,
    data: {
      data: { code: 'MISSING_DB_CREDENTIALS', dbname: 'demodb', reason, message: 'The password for database demodb no longer works. Log in again.' },
      status: 400,
    },
  },
});

const makeStore = (selectedHostUid = 'host') => configureStore({
  reducer: { database: databaseCore, databaseUI, host: (state = { selectedHostUid }) => state },
});

beforeEach(() => vi.resetAllMocks());

describe('isDbLoginRejected', () => {
  it('matches MISSING_DB_CREDENTIALS with reason credentialsRejected', () => {
    expect(isDbLoginRejected(rejection('credentialsRejected'))).toBe(true);
  });

  it('does not match another reason or another error', () => {
    expect(isDbLoginRejected(rejection('notLoggedIn'))).toBe(false);
    expect(isDbLoginRejected({ response: { data: { data: { code: 'REQUEST_FAILED' } } } })).toBe(false);
    expect(isDbLoginRejected(new Error('network'))).toBe(false);
  });
});

describe('loginDatabase with a rejected saved password', () => {
  it('opens the login dialog for the database, saying the password no longer works', async () => {
    databaseApi.loginDatabaseWithProfile.mockRejectedValue(rejection('credentialsRejected'));
    const store = makeStore();

    const action = await store.dispatch(loginDatabase({ hostUid: 'host', dbname: 'demodb', promptOnRejected: true }));

    expect(action.meta.loginRejected).toBe(true);
    expect(store.getState().databaseUI).toMatchObject({
      isLoginDatabaseModalOpen: true,
      loginDatabaseName: 'demodb',
      loginDatabaseHostUid: 'host',
      loginDatabaseRejected: true,
    });
  });

  it('opens nothing once another host is selected', async () => {
    databaseApi.loginDatabaseWithProfile.mockRejectedValue(rejection('credentialsRejected'));
    const store = makeStore('other-host');

    const action = await store.dispatch(loginDatabase({ hostUid: 'host', dbname: 'demodb', promptOnRejected: true }));

    expect(action.meta.loginRejected).toBe(true);
    expect(store.getState().databaseUI.isLoginDatabaseModalOpen).toBe(false);
  });

  it('opens nothing unless asked to (a login of several databases at once)', async () => {
    databaseApi.loginDatabaseWithProfile.mockRejectedValue(rejection('credentialsRejected'));
    const store = makeStore();

    const action = await store.dispatch(loginDatabase({ hostUid: 'host', dbname: 'demodb' }));

    expect(action.meta.loginRejected).toBe(true);
    expect(store.getState().databaseUI.isLoginDatabaseModalOpen).toBe(false);
  });

  it('treats a wrong password typed in the dialog as an ordinary failure', async () => {
    databaseApi.loginDatabase.mockRejectedValue(rejection('credentialsRejected'));
    const store = makeStore();

    const action = await store.dispatch(loginDatabase({
      hostUid: 'host', dbname: 'demodb', payload: { id: 'dba', password: 'typo' }, promptOnRejected: true,
    }));

    expect(action.meta.loginRejected).toBe(false);
    expect(store.getState().databaseUI.isLoginDatabaseModalOpen).toBe(false);
  });
});

describe('the login dialog', () => {
  it('opens without the notice for a plain dbname, and closing clears the notice', () => {
    const store = makeStore();
    store.dispatch(openLoginDatabaseModal({ hostUid: 'host', dbname: 'demodb', loginRejected: true }));
    store.dispatch(closeLoginDatabaseModal());
    store.dispatch(openLoginDatabaseModal('demodb'));

    expect(store.getState().databaseUI).toMatchObject({
      isLoginDatabaseModalOpen: true,
      loginDatabaseName: 'demodb',
      loginDatabaseHostUid: null,
      loginDatabaseRejected: false,
    });
  });
});
