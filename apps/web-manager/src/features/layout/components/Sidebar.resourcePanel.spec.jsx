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
// A batch login gives what the test sets, without a server.
const batch = vi.hoisted(() => ({ result: null }));
vi.mock('../../host/hostSlice', async (importOriginal) => ({
  ...(await importOriginal()),
  loginHostsBatch: () => () => ({ unwrap: () => Promise.resolve(batch.result) }),
}));
vi.mock('../../../infrastructure/hooks/useCmsJobs', () => ({
  useCmsJobs: () => ({ jobs: [], activeCount: 0, panelExpanded: false, setPanelExpanded: () => undefined, dismissJob: () => undefined, clearCompleted: () => undefined }),
}));

import Sidebar from './Sidebar';
import { CM } from '../../../constants/cmLabels';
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
  return store;
};
const treeSection = () => container.querySelector('#tree-section-container');
// The selected host's trees: kept mounted, hidden while another host's panel is shown.
const trees = () => container.querySelector('[data-testid="resource-panel-trees"]');
const treesShown = () => Boolean(trees()) && !trees().classList.contains('hidden');

it("shows the selected host's databases while it is the highlighted host", async () => {
  await render({ highlightedHostUid: 'a' });
  expect(treesShown()).toBe(true);
  expect(trees().textContent).toContain('demodb_of_a');
});

it('shows a not-connected host instead of the previous host once it is highlighted', async () => {
  await render({ highlightedHostUid: 'b' });
  expect(treesShown()).toBe(false);
  expect(treeSection().textContent).toContain('Not Connected');
  expect(treeSection().textContent).toContain('Double-click the host to connect.');

  await act(async () => [...treeSection().querySelectorAll('button')].find((b) => b.textContent === 'Connect').click());
  expect(activateHost).toHaveBeenCalledWith('b');
});

it('shows why the highlighted host could not connect, with a retry, after its login failed', async () => {
  await render({ highlightedHostUid: 'b', hostAuthErrors: { b: 'Incorrect password' } });
  expect(treesShown()).toBe(false);
  expect(treeSection().textContent).toContain('Incorrect password');
  expect(treeSection().textContent).not.toContain('Not Connected');

  await act(async () => [...treeSection().querySelectorAll('button')].find((b) => b.textContent === 'Try Again').click());
  expect(activateHost).toHaveBeenCalledWith('b');
});

it('shows the login of the highlighted host while it logs in', async () => {
  await render({ highlightedHostUid: 'b', loggingInHosts: ['b'], isLoggingIntoHost: true });
  expect(treesShown()).toBe(false);
  expect(treeSection().textContent).toContain('Host login');
});

it("keeps the selected host's trees (and what is open in them) while a not-connected host is shown", async () => {
  const store = await render({ highlightedHostUid: 'a' });
  const tree = container.querySelector('#db-tree-container').firstElementChild;
  await act(async () => store.dispatch({ type: 'host/setHighlightedHost', payload: 'b' }));
  expect(treesShown()).toBe(false);
  await act(async () => store.dispatch({ type: 'host/setHighlightedHost', payload: 'a' }));
  expect(container.querySelector('#db-tree-container').firstElementChild).toBe(tree);
  expect(treesShown()).toBe(true);
});

it('selects the highlighted host once a batch login has connected it', async () => {
  batch.result = { successCount: 1, failed: [], attempted: 1, results: [{ uid: 'b', name: 'b', status: 'connected' }] };
  await render({ highlightedHostUid: 'b' });
  await act(async () => container.querySelector('.server-toolbar-login-action').click());
  expect(activateHost).toHaveBeenCalledWith('b', { openDashboard: false });
});

it('leaves the selection when the batch login did not connect the highlighted host', async () => {
  batch.result = { successCount: 0, failed: [{ name: 'b', reason: 'x' }], attempted: 1, results: [{ uid: 'b', name: 'b', status: 'failed', reason: 'x' }] };
  await render({ highlightedHostUid: 'b' });
  await act(async () => container.querySelector('.server-toolbar-login-action').click());
  expect(activateHost).not.toHaveBeenCalled();
});

// Disabled for this release: the HA group restart is not in the host menu; the restart of one node stays.
it('offers the HA restart of this node in the host menu, and no restart of the whole HA group', async () => {
  await render({ highlightedHostUid: 'a', haInfo: { a: { isHA: true } } });
  await act(async () => {
    container.querySelector('[data-testid="host-item-a"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  });
  // The host's menu is open: its other HA items are there.
  expect(document.body.textContent).toContain(CM.haAddSlave.menu);
  expect(document.body.textContent).toContain(CM.haNodeRestart.menu);
  expect(document.body.textContent).not.toContain(CM.haRestart.menu);
});
