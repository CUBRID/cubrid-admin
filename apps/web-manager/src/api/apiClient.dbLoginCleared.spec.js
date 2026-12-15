import { beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ dispatched: [] }));
vi.mock('../app/store', () => ({
  store: {
    dispatch: (action) => { bridge.dispatched.push(action); return action; },
    getState: () => ({ host: { authorizedHosts: [HOST] } }),
  },
}));

// getHostUidFromUrl takes a first path segment longer than 15 characters.
const HOST = 'host-1-aaaaaaaaaaaaaaaa';
const failWith = (status, data) => (config) => Promise.reject(Object.assign(new Error(String(status)), {
  config,
  response: { status, data, headers: {}, config },
}));

let apiClient;
beforeEach(async () => {
  vi.resetModules();
  bridge.dispatched.length = 0;
  ({ default: apiClient } = await import('./apiClient'));
});

const get = (path, adapter) => {
  apiClient.defaults.adapter = adapter;
  return apiClient.get(path).catch((e) => e);
};
const cleared = () => bridge.dispatched.filter((a) => a.type === 'databaseCore/clearDatabaseLogin');

it('shows a database as not logged in when the server forgot its refused login', async () => {
  const err = await get(`/${HOST}/database/users/demodb`, failWith(500, {
    status: 500, note: 'Incorrect or missing password.',
    data: { type: '/errors/cms/request_failed', code: 'REQUEST_FAILED', dbname: 'demodb', dbLoginCleared: true },
  }));
  expect(err).toBeInstanceOf(Error);
  expect(cleared().map((a) => a.payload)).toEqual([{ hostUid: HOST, dbname: 'demodb' }]);
});

it('leaves the login alone on any other CMS failure', async () => {
  await get(`/${HOST}/database/users/demodb`, failWith(500, {
    status: 500, note: 'Database is not running', data: { type: '/errors/cms/request_failed', code: 'REQUEST_FAILED', dbname: 'demodb' },
  }));
  expect(cleared()).toEqual([]);
});
