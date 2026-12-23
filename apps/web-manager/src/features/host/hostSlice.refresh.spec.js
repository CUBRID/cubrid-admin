import { describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
vi.mock('./hostApi', () => ({ hostApi: { getHosts: vi.fn(), getHaInfo: vi.fn(), getHostEnv: vi.fn() } }));
vi.mock('../database/databaseApi', () => ({ databaseApi: { readStartInfo: vi.fn() } }));
vi.mock('../broker/brokerApi', () => ({ brokerApi: { getBrokerList: vi.fn(), getBrokerStatusBulk: vi.fn() } }));
import reducer, { refreshServerList } from './hostSlice';
import databaseReducer from '../database/databaseCoreSlice';
import { hostApi } from './hostApi';
import { databaseApi } from '../database/databaseApi';
import brokerReducer from '../broker/brokerSlice';
import { brokerApi } from '../broker/brokerApi';

const host = (uid, cmsSessionExpiresAt) => ({ uid, id: 'admin', alias: uid, address: '10.0.0.1', port: 8001, cmsSessionExpiresAt });
const groups = (...hosts) => ({ g: { name: 'G', hosts: Object.fromEntries(hosts.map((h) => [h.uid, h])) } });

describe('refreshing the host list', () => {
  it("re-reads each connected host's databases the way that moves the resource tree", async () => {
    const now = Date.now();
    hostApi.getHosts.mockResolvedValue({ host_groups: groups(host('live', now + 60_000), host('off', null)) });
    hostApi.getHaInfo.mockResolvedValue({ success: true, isHA: false });
    hostApi.getHostEnv.mockResolvedValue({});
    databaseApi.readStartInfo.mockResolvedValue({
      ok: true,
      value: { dblist: { dbs: [{ dbname: 'demodb' }] }, activelist: { active: [{ dbname: 'demodb' }] } },
      seq: 1,
    });
    const store = configureStore({ reducer: { host: reducer, database: databaseReducer } });

    await store.dispatch(refreshServerList());

    // Only the connected host, and not a background read (which may take a
    // poll's answer already in flight and never moves the tree).
    expect(databaseApi.readStartInfo.mock.calls).toEqual([['live', { fresh: true }]]);
    const { database } = store.getState();
    expect(database.navigatorDatabasesByHost.live).toEqual([{ dbname: 'demodb' }]);
    expect(database.navigatorActiveDatabasesByHost.live).toEqual(['demodb']);
  });

  it('keeps the tree a host last gave when its read fails', async () => {
    const now = Date.now();
    hostApi.getHosts.mockResolvedValue({ host_groups: groups(host('live', now + 60_000)) });
    hostApi.getHaInfo.mockResolvedValue({ success: true, isHA: false });
    hostApi.getHostEnv.mockResolvedValue({});
    databaseApi.readStartInfo.mockReset();
    databaseApi.readStartInfo
      .mockResolvedValueOnce({
        ok: true,
        value: { dblist: { dbs: [{ dbname: 'demodb' }] }, activelist: { active: [{ dbname: 'demodb' }] } },
        seq: 1,
      })
      .mockResolvedValueOnce({ ok: false, error: new Error('timeout of 30000ms exceeded'), seq: 2 });
    const store = configureStore({ reducer: { host: reducer, database: databaseReducer } });

    await store.dispatch(refreshServerList());
    await store.dispatch(refreshServerList());

    const { database } = store.getState();
    expect(database.navigatorDatabasesByHost.live).toEqual([{ dbname: 'demodb' }]);
    expect(database.navigatorActiveDatabasesByHost.live).toEqual(['demodb']);
    expect(database.databasesByHost.live).toEqual([{ dbname: 'demodb' }]);
  });

  it("re-reads each connected host's brokers for the broker tree, and keeps them when the read fails", async () => {
    const now = Date.now();
    hostApi.getHosts.mockResolvedValue({ host_groups: groups(host('live', now + 60_000)) });
    hostApi.getHaInfo.mockResolvedValue({ success: true, isHA: false });
    hostApi.getHostEnv.mockResolvedValue({});
    databaseApi.readStartInfo.mockReset();
    databaseApi.readStartInfo.mockResolvedValue({ ok: true, value: { dblist: { dbs: [] }, activelist: { active: [] } }, seq: 1 });
    brokerApi.getBrokerStatusBulk.mockResolvedValue({});
    brokerApi.getBrokerList
      .mockResolvedValueOnce({ result: [{ name: 'query_editor', state: 'ON', port: '30000' }] })
      .mockResolvedValueOnce({ result: [{ name: 'query_editor', state: 'OFF', port: '30000' }] })
      .mockRejectedValueOnce(new Error('timeout of 30000ms exceeded'));
    const store = configureStore({ reducer: { host: reducer, database: databaseReducer, broker: brokerReducer } });
    const tree = () => store.getState().broker.navigatorBrokersByHost.live?.map((b) => [b.name, b.state]);

    await store.dispatch(refreshServerList());
    expect(tree()).toEqual([['query_editor', 'ON']]);
    // Stopped elsewhere: the next refresh shows it.
    await store.dispatch(refreshServerList());
    expect(tree()).toEqual([['query_editor', 'OFF']]);
    // A refresh the host did not answer keeps what it last gave.
    await store.dispatch(refreshServerList());
    expect(tree()).toEqual([['query_editor', 'OFF']]);
  });

  it("reads every host's databases without waiting for another host's HA read", async () => {
    const now = Date.now();
    hostApi.getHosts.mockResolvedValue({ host_groups: groups(host('a', now + 60_000), host('b', now + 60_000)) });
    let answerB;
    hostApi.getHaInfo.mockImplementation((uid) => (uid === 'b'
      ? new Promise((resolve) => { answerB = resolve; })
      : Promise.resolve({ success: true, isHA: false })));
    hostApi.getHostEnv.mockResolvedValue({});
    databaseApi.readStartInfo.mockReset();
    databaseApi.readStartInfo.mockResolvedValue({ ok: true, value: { dblist: { dbs: [{ dbname: 'demodb' }] }, activelist: { active: [] } }, seq: 1 });
    brokerApi.getBrokerList.mockReset();
    brokerApi.getBrokerList.mockResolvedValue({ result: [] });
    const store = configureStore({ reducer: { host: reducer, database: databaseReducer, broker: brokerReducer } });

    const refreshing = store.dispatch(refreshServerList());
    await vi.waitFor(() => expect(databaseApi.readStartInfo.mock.calls.map(([uid]) => uid).sort()).toEqual(['a', 'b']));
    expect(store.getState().database.navigatorDatabasesByHost.a).toEqual([{ dbname: 'demodb' }]);

    answerB({ success: true, isHA: false });
    await refreshing;
  });
});
