import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
// The selected host's lists are given below; nothing is read from a server.
vi.mock('../sidebar/useRefillNavigatorLists', () => ({ useRefillNavigatorLists: () => undefined }));
const activateHost = vi.fn();
vi.mock('../../host/useHostActivation', () => ({ useHostActivation: () => activateHost }));
vi.mock('../../../infrastructure/hooks/useCmsJobs', () => ({
  useCmsJobs: () => ({ jobs: [], activeCount: 0, panelExpanded: false, setPanelExpanded: () => undefined, dismissJob: () => undefined, clearCompleted: () => undefined }),
}));

import Sidebar from './Sidebar';
import { ConfirmProvider } from '../../../infrastructure/context/ConfirmContext';
import layout from '../layoutSlice';
import appBar from '../appBarSlice';
import server from '../../server/serverSlice';
import database from '../../database/databaseCoreSlice';
import databaseMonitoring from '../../database/databaseMonitoringSlice';
import databaseOperation from '../../database/databaseOperationSlice';
import databaseUI from '../../database/databaseUISlice';
import databaseConfiguration from '../../database/databaseConfigurationSlice';
import broker from '../../broker/brokerSlice';
import host from '../../host/hostSlice';
import user from '../../user/userSlice';
import auth from '../../auth/authSlice';
import monitoring from '../../server/monitoringSlice';
import globalMonitoring from '../../server/globalMonitoringSlice';

let container;
let root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  activateHost.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const hostRow = (uid) => ({ uid, id: 'admin', alias: uid, address: '10.0.0.1', port: 8001 });

const render = async (hostState) => {
  const reducer = combineReducers({
    auth, layout, appBar, server, monitoring, globalMonitoring, database, databaseMonitoring,
    databaseOperation, databaseUI, databaseConfiguration, broker, host, user,
  });
  const base = reducer(undefined, { type: 'init' });
  const store = configureStore({
    reducer,
    preloadedState: {
      ...base,
      user: { ...base.user, preferences: { ...base.user?.preferences, uiLocale: 'en' } },
      host: {
        ...base.host,
        hostGroups: { g: { name: 'G', hosts: { a: hostRow('a'), b: hostRow('b') } } },
        hosts: [hostRow('a'), hostRow('b')],
        authorizedHosts: ['a'],
        selectedHostUid: 'a',
        selectedGroupUid: 'g',
        ...hostState,
      },
      database: { ...base.database, navigatorDatabasesByHost: { a: [{ dbname: 'demodb_of_a' }] }, navigatorActiveDatabasesByHost: { a: ['demodb_of_a'] } },
    },
    middleware: (getDefault) => getDefault({ serializableCheck: false, immutableCheck: false }),
  });
  await act(async () => root.render(
    <Provider store={store}><MemoryRouter><ConfirmProvider><Sidebar isCollapsed={false} onAddHost={() => undefined} /></ConfirmProvider></MemoryRouter></Provider>
  ));
};
const treeSection = () => container.querySelector('#tree-section-container');

it("shows the selected host's databases while it is the highlighted host", async () => {
  await render({ highlightedHostUid: 'a' });
  expect(treeSection().textContent).toContain('demodb_of_a');
});

it('shows a not-connected host instead of the previous host once it is highlighted', async () => {
  await render({ highlightedHostUid: 'b' });
  expect(treeSection().textContent).not.toContain('demodb_of_a');
  expect(treeSection().textContent).toContain('Not Connected');
  expect(treeSection().textContent).toContain('Double-click the host to connect.');

  await act(async () => [...treeSection().querySelectorAll('button')].find((b) => b.textContent === 'Connect').click());
  expect(activateHost).toHaveBeenCalledWith('b');
});

it('shows the login of the highlighted host while it logs in', async () => {
  await render({ highlightedHostUid: 'b', loggingInHosts: ['b'], isLoggingIntoHost: true });
  expect(treeSection().textContent).not.toContain('demodb_of_a');
  expect(treeSection().textContent).toContain('Host login');
});
