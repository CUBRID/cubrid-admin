import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The screen's onFetch is taken from the polling hook and run by hand.
let captured;
vi.mock('../../../infrastructure/hooks/usePollingRefresh', () => ({
  usePollingRefresh: (options) => {
    captured = options;
    return { isManualRefreshing: false, lastRefreshed: new Date(0), handleRefresh: vi.fn(), isDbLoggedIn: true };
  },
}));
vi.mock('../databaseApi', () => ({
  databaseApi: { getVolumeInfo: vi.fn(), readStartInfo: vi.fn() },
}));
vi.mock('../../user/components/MonitoringSettingsPopover', () => ({ default: () => null }));
vi.mock('../../layout/layoutSlice', () => ({ openTab: vi.fn((tabId) => ({ type: 'openTab', payload: tabId })) }));

import DatabaseSpaceMonitor from './DatabaseSpaceMonitor';
import { databaseApi } from '../databaseApi';

const HOST = 'host1';
const DB = 'demodb';

const startInfoRunning = (names) => ({ ok: true, seq: 1, value: { activelist: { active: names.map((dbname) => ({ dbname })) } } });

// `running`: the host's running-database list; a start-info read replaces it.
const makeStore = (running) => configureStore({
  reducer: {
    user: (s = { preferences: { uiLocale: 'en', dashboardInterval: 0 } }) => s,
    database: (s = { activeDatabasesByHost: { [HOST]: running } }, action) => {
      if (action.type !== 'database/fetchDatabaseStartInfo/fulfilled') return s;
      const names = (action.payload.activelist.active || []).map((d) => d.dbname);
      return { activeDatabasesByHost: { [HOST]: names } };
    },
  },
});

let container;
let root;

beforeEach(() => {
  vi.clearAllMocks();
  captured = undefined;
  databaseApi.getVolumeInfo.mockResolvedValue({ dbinfo: [], pagesize: '16384', logpagesize: '16384' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const renderWith = async (store) => {
  await act(async () => {
    root.render(<Provider store={store}><DatabaseSpaceMonitor hostUid={HOST} dbname={DB} /></Provider>);
  });
};

const run = (store, silent) => act(async () => { await store.dispatch(captured.onFetch(silent)); });

describe('DatabaseSpaceMonitor polls of a stopped database', () => {
  it('a poll skips dbspaceinfo when start-info shows the database stopped, even if the list still says running', async () => {
    databaseApi.readStartInfo.mockResolvedValue(startInfoRunning([]));
    const store = makeStore([DB]);
    await renderWith(store);

    await run(store, true);
    expect(databaseApi.readStartInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getVolumeInfo).not.toHaveBeenCalled();
  });

  it('a poll reads again once start-info shows the database was started from outside', async () => {
    databaseApi.readStartInfo.mockResolvedValue(startInfoRunning([DB]));
    const store = makeStore([]);
    await renderWith(store);

    await run(store, true);
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
  });

  it('opening or refreshing the screen still reads a stopped database', async () => {
    const store = makeStore([]);
    await renderWith(store);

    await run(store, false);
    expect(databaseApi.readStartInfo).not.toHaveBeenCalled();
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
  });
});
