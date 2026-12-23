import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
vi.mock('../../../broker/brokerApi', () => ({ brokerApi: { getEngineLogs: vi.fn() } }));
import { brokerApi } from '../../../broker/brokerApi';
import brokerReducer from '../../../broker/brokerSlice';
import layoutReducer from '../../layoutSlice';
import { CM } from '../../../../constants/cmLabels';
import EngineLogTree from './EngineLogTree';

let container;
let root;
let store;
const file = (dir, name, db) => ({ name, path: `/home/cubrid/CUBRID/${dir}/${name}`, ...(db ? { db } : {}) });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });
const node = (id) => container.querySelector(`[data-testid="tree-node-${id}"]`);
const open = async (id) => {
  await act(async () => { node(id).open = true; });
  await settle();
};

const mount = async ({ connected = true, loggedIn = [] } = {}) => {
  store = configureStore({
    reducer: combineReducers({
      broker: brokerReducer,
      layout: layoutReducer,
      user: (s = { preferences: { uiLocale: 'en' } }) => s,
      host: (s = { authorizedHosts: connected ? ['h1'] : [], reconnectQueue: [] }) => s,
      database: (s = { loggedInDatabases: loggedIn }, action) => (action.type === 'test/logins' ? { ...s, loggedInDatabases: action.payload } : s),
    }),
  });
  await act(async () => root.render(<Provider store={store}><EngineLogTree hostUid="h1" /></Provider>));
};

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  brokerApi.getEngineLogs.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

it('reads the list only when opened, and shows the HA groups only on a host that has their files', async () => {
  await mount();
  brokerApi.getEngineLogs.mockResolvedValue({
    copylogdb: [], applylogdb: [], master: [file('log', 'hamaster_master.err')], ddlAudit: [], client: [file('log', 'cub_client.err')],
  });
  expect(brokerApi.getEngineLogs).not.toHaveBeenCalled();
  await open('engine-logs');
  expect(brokerApi.getEngineLogs).toHaveBeenCalledWith('h1');
  expect(node('engine-logs-copylogdb')).toBeNull();
  expect(node('engine-logs-applylogdb')).toBeNull();
  expect(node('engine-logs-master').textContent).toContain('hamaster_master.err');
  expect(node('engine-logs-ddlAudit').textContent).toContain(CM.emptyListLabel);
  expect(node('engine-logs-client').textContent).toContain('cub_client.err');
});

it('shows the HA groups when there are copylogdb and applylogdb logs, and opens a file in the log viewer', async () => {
  await mount({ loggedIn: ['h1:hadb'] });
  brokerApi.getEngineLogs.mockResolvedValue({
    copylogdb: [file('log', 'hadb@haslave_copylogdb.err', 'hadb')], applylogdb: [file('log', 'hadb@localhost_applylogdb_hadb_haslave.err', 'hadb')],
    master: [], ddlAudit: [file('log/ddl_audit', 'csql_hadb_ddl.log', 'hadb')], client: [],
  });
  await open('engine-logs');
  expect(node('engine-logs-copylogdb').textContent).toContain(CM.engineLogCopylogdb);
  expect(node('engine-logs-applylogdb').textContent).toContain('hadb@localhost_applylogdb_hadb_haslave.err');
  const leaf = [...node('engine-logs-ddlAudit').querySelectorAll('*')].find((el) => el.textContent === 'csql_hadb_ddl.log' && el.closest('[role="treeitem"], div'));
  await act(async () => leaf.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(store.getState().layout.openTabs).toContain('enginelog:h1:/home/cubrid/CUBRID/log/ddl_audit/csql_hadb_ddl.log');
});

it('says why when the list cannot be read', async () => {
  await mount();
  brokerApi.getEngineLogs.mockRejectedValue(new Error('Network Error'));
  await open('engine-logs');
  expect(node('engine-logs').querySelector('[role="alert"]').textContent).toContain('Network Error');
});

it('hides a database\'s own files until the user is logged in to it, and reads nothing while the host is disconnected', async () => {
  await mount({ loggedIn: ['h1:demodb'] });
  brokerApi.getEngineLogs.mockResolvedValue({
    copylogdb: [file('log', 'hadb@haslave_copylogdb.err', 'hadb')], applylogdb: [],
    master: [], ddlAudit: [], client: [file('log', 'hadb_createdb.err', 'hadb'), file('log', 'demodb_createdb.err', 'demodb'), file('log', 'cub_client.err')],
  });
  await open('engine-logs');
  expect(node('engine-logs-copylogdb')).toBeNull();
  const client = node('engine-logs-client').textContent;
  expect(client).toContain('demodb_createdb.err');
  expect(client).toContain('cub_client.err');
  expect(client).not.toContain('hadb_createdb.err');

  await act(async () => root.unmount());
  root = createRoot(container);
  brokerApi.getEngineLogs.mockClear();
  await mount({ connected: false });
  await open('engine-logs');
  expect(brokerApi.getEngineLogs).not.toHaveBeenCalled();
});

it('reads the list again when a database is logged in to after it was shown', async () => {
  await mount();
  brokerApi.getEngineLogs
    .mockResolvedValueOnce({ copylogdb: [], applylogdb: [], master: [], ddlAudit: [], client: [file('log', 'cub_client.err')] })
    .mockResolvedValueOnce({ copylogdb: [], applylogdb: [], master: [], ddlAudit: [], client: [file('log', 'cub_client.err'), file('log', 'hadb_createdb.err', 'hadb')] });
  await open('engine-logs');
  expect(node('engine-logs-client').textContent).not.toContain('hadb_createdb.err');
  await act(async () => store.dispatch({ type: 'test/logins', payload: ['h1:hadb'] }));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(2);
  expect(node('engine-logs-client').textContent).toContain('hadb_createdb.err');
  // A login on another host changes nothing here.
  await act(async () => store.dispatch({ type: 'test/logins', payload: ['h1:hadb', 'h2:other'] }));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(2);
});

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const withClient = (...names) => ({
  copylogdb: [], applylogdb: [], master: [], ddlAudit: [],
  client: names.map((name) => file('log', name, name === 'cub_client.err' ? undefined : name.split('_')[0])),
});

it('reads the list again after the first read when a database is logged in to while it is in flight', async () => {
  await mount();
  const first = deferred();
  brokerApi.getEngineLogs
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(withClient('cub_client.err', 'hadb_createdb.err'));
  await open('engine-logs');
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(1);
  await act(async () => store.dispatch({ type: 'test/logins', payload: ['h1:hadb'] }));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(1);
  // The first answer was made before the login.
  await act(async () => first.resolve(withClient('cub_client.err')));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(2);
  expect(node('engine-logs-client').textContent).toContain('hadb_createdb.err');
});

it('reads the list again after a refresh when the logins change while it is in flight', async () => {
  await mount();
  const refresh = deferred();
  brokerApi.getEngineLogs
    .mockResolvedValueOnce(withClient('cub_client.err'))
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValueOnce(withClient('cub_client.err', 'hadb_createdb.err', 'demodb_createdb.err'));
  await open('engine-logs');
  await act(async () => store.dispatch({ type: 'test/logins', payload: ['h1:hadb'] }));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(2);
  await act(async () => store.dispatch({ type: 'test/logins', payload: ['h1:hadb', 'h1:demodb'] }));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(2);
  await act(async () => refresh.resolve(withClient('cub_client.err', 'hadb_createdb.err')));
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(3);
  expect(node('engine-logs-client').textContent).toContain('demodb_createdb.err');
  // Nothing more once the logins stay the same.
  await settle();
  expect(brokerApi.getEngineLogs).toHaveBeenCalledTimes(3);
});
