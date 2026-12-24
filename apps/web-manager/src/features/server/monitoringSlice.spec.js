import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./monitoringApi', () => ({
  default: {
    getHostStat: vi.fn(),
    getHaHeartbeatList: vi.fn(),
    getSysDiskInfo: vi.fn(),
  },
}));

// The broker list is the host dashboard's shared read (brokerSlice).
vi.mock('../broker/brokerSlice', () => ({ readSharedBrokerList: vi.fn() }));

import monitoringApi from './monitoringApi';
import { readSharedBrokerList } from '../broker/brokerSlice';
import reducer, { fetchMonitoringData, fetchHaHeartbeatOnly, fetchHaNodesOnly } from './monitoringSlice';
import { setAppSession } from '../../api/apiClient';

const HOST = 'h1';
const makeStore = () => configureStore({
  reducer: {
    monitoring: reducer,
    host: (s = { haInfo: {} }) => s,
  },
});
const hostData = (store) => store.getState().monitoring.hostsData[HOST];

const hostStat = (user, idle) => ({
  cpu_user: String(user), cpu_kernel: '0', cpu_idle: String(idle), cpu_iowait: '0',
  mem_phy_total: '1000', mem_phy_free: '250',
});
const brokerList = (tran, query) => [{ broker: [{ name: 'query_editor', tran: String(tran), query: String(query) }] }];

let now;
beforeEach(() => {
  vi.resetAllMocks();
  // Reads are shared per login session; a new one per test keeps them apart.
  setAppSession(null);
  now = vi.spyOn(Date, 'now');
  monitoringApi.getSysDiskInfo.mockResolvedValue({ disk_info: [{ name: '/', total_size: '1000', free_size: '400' }] });
});
afterEach(() => now.mockRestore());

const poll = async (store, at, { stat, brokers }) => {
  now.mockReturnValue(at);
  monitoringApi.getHostStat.mockResolvedValueOnce(stat);
  readSharedBrokerList.mockResolvedValueOnce(brokers);
  await store.dispatch(fetchMonitoringData(HOST)).unwrap();
};

describe('fetchMonitoringData', () => {
  it('reports no TPS/QPS/CPU on the first poll and real per-second rates after the second', async () => {
    const store = makeStore();
    await poll(store, 100_000, { stat: hostStat(100, 900), brokers: brokerList(1000, 5000) });
    expect(hostData(store).currentStatus).toMatchObject({ cpu: null, tps: null, qps: null, memory: 75 });

    await poll(store, 102_000, { stat: hostStat(150, 950), brokers: brokerList(1100, 5400) });
    expect(hostData(store).currentStatus).toMatchObject({ cpu: 50, tps: 50, qps: 200 });
  });

  it('counts kernel time in CPU use, not only user time', async () => {
    const store = makeStore();
    await poll(store, 100_000, { stat: { ...hostStat(100, 900), cpu_kernel: '100' }, brokers: brokerList(1000, 5000) });
    await poll(store, 102_000, { stat: { ...hostStat(150, 1000), cpu_kernel: '150' }, brokers: brokerList(1000, 5000) });

    expect(hostData(store).currentStatus.cpu).toBe(50);
  });

  it('averages only real rates, not the first sample', async () => {
    const store = makeStore();
    await poll(store, 100_000, { stat: hostStat(100, 900), brokers: brokerList(1000, 5000) });
    await poll(store, 102_000, { stat: hostStat(150, 950), brokers: brokerList(1100, 5400) });
    await poll(store, 104_000, { stat: hostStat(150, 1050), brokers: brokerList(1300, 5400) });

    expect(hostData(store).averages).toMatchObject({ tps: 75, qps: 100, cpu: 25 });
  });

  it('maps getsysdiskinfo to disk usage and refreshes it at most every 30s', async () => {
    const store = makeStore();
    await poll(store, 100_000, { stat: hostStat(1, 1), brokers: brokerList(0, 0) });
    expect(hostData(store).disk).toEqual({ total: 1000, used: 600, pct: 60, names: ['/'] });

    await poll(store, 110_000, { stat: hostStat(1, 1), brokers: brokerList(0, 0) });
    expect(monitoringApi.getSysDiskInfo).toHaveBeenCalledTimes(1);

    await poll(store, 131_000, { stat: hostStat(1, 1), brokers: brokerList(0, 0) });
    expect(monitoringApi.getSysDiskInfo).toHaveBeenCalledTimes(2);
  });

  it('keeps the last disk value and the rest of the poll when the disk call fails', async () => {
    const store = makeStore();
    await poll(store, 100_000, { stat: hostStat(1, 1), brokers: brokerList(0, 0) });

    monitoringApi.getSysDiskInfo.mockRejectedValueOnce(new Error('timeout'));
    await poll(store, 131_000, { stat: hostStat(1, 1), brokers: brokerList(0, 0) });

    expect(hostData(store).disk).toMatchObject({ used: 600 });
    expect(hostData(store).error).toBeNull();
  });
});

describe('reads shared between views of the same host', () => {
  const deferred = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  };
  const haStore = () => configureStore({
    reducer: {
      monitoring: reducer,
      host: (s = { haInfo: { [HOST]: { isHA: true } } }) => s,
    },
  });

  it('applies a sample shared by two views once, so its history and rates are not doubled', async () => {
    const store = makeStore();
    await poll(store, 100_000, { stat: hostStat(100, 900), brokers: brokerList(1000, 5000) });

    now.mockReturnValue(102_000);
    monitoringApi.getHostStat.mockResolvedValueOnce(hostStat(150, 950));
    readSharedBrokerList.mockResolvedValueOnce(brokerList(1100, 5400));
    await Promise.all([store.dispatch(fetchMonitoringData(HOST)), store.dispatch(fetchMonitoringData(HOST))]);

    expect(monitoringApi.getHostStat).toHaveBeenCalledTimes(2);
    expect(hostData(store).history).toHaveLength(2);
    expect(hostData(store).currentStatus).toMatchObject({ cpu: 50, tps: 50, qps: 200 });
  });

  it('lets the HA failover watch share a heartbeatlist already in flight', async () => {
    const store = haStore();
    const heartbeat = deferred();
    monitoringApi.getHaHeartbeatList.mockReturnValue(heartbeat.promise);
    monitoringApi.getHostStat.mockResolvedValue(hostStat(100, 900));
    readSharedBrokerList.mockResolvedValue(brokerList(1000, 5000));
    now.mockReturnValue(100_000);

    const full = store.dispatch(fetchMonitoringData(HOST));
    const watch = [1, 2, 3].map(() => store.dispatch(fetchHaHeartbeatOnly(HOST)));
    heartbeat.resolve({ currentnode: 'node1' });
    await Promise.all([full, ...watch]);

    expect(monitoringApi.getHaHeartbeatList).toHaveBeenCalledTimes(1);
    expect(hostData(store).haHeartbeat).toEqual({ currentnode: 'node1' });
  });
});

describe('HA failover watch: nodes only (dbmodeall n)', () => {
  const haStore = () => configureStore({
    reducer: {
      monitoring: reducer,
      host: (s = { haInfo: { [HOST]: { isHA: true } } }) => s,
    },
  });
  const node = (hostname, state) => ({ hostname, ip: hostname, priority: '1', state });
  const dbInfo = [{ server: [{ dbmode: { dbname: 'demodb', server_mode: 'active' }, dbprocinfo: { dbname: 'demodb', pid: '1', state: 'registered_and_active' } }] }];
  const full = (nodes) => ({ currentnode: 'a', currentnodestate: 'slave', hanodelist: [{ node: nodes }], hadbinfolist: dbInfo });
  // CMS's dbmodeall=n answer has no database part; the server sends it as {}.
  const nodesOnly = (nodes) => ({ currentnode: 'a', currentnodestate: 'slave', hanodelist: [{ node: nodes }], hadbinfolist: {} });

  const loadFull = async (store, nodes) => {
    monitoringApi.getHostStat.mockResolvedValueOnce(hostStat(100, 900));
    readSharedBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    monitoringApi.getHaHeartbeatList.mockResolvedValueOnce(full(nodes));
    now.mockReturnValue(100_000);
    await store.dispatch(fetchMonitoringData(HOST)).unwrap();
  };

  it('asks for the nodes only and keeps the database part of the last full read', async () => {
    const store = haStore();
    await loadFull(store, [node('a', 'slave'), node('b', 'slave')]);

    monitoringApi.getHaHeartbeatList.mockResolvedValueOnce(nodesOnly([node('a', 'slave'), node('b', 'slave')]));
    await store.dispatch(fetchHaNodesOnly(HOST)).unwrap();

    expect(monitoringApi.getHaHeartbeatList).toHaveBeenLastCalledWith(HOST, { nodesOnly: true });
    expect(hostData(store).haHeartbeat.hadbinfolist).toEqual(dbInfo);
    expect(hostData(store).haDbInfoStale).toBeFalsy();
  });

  it('marks the databases stale when the nodes change, and a full read clears it', async () => {
    const store = haStore();
    await loadFull(store, [node('a', 'slave'), node('b', 'slave')]);

    monitoringApi.getHaHeartbeatList.mockResolvedValueOnce(nodesOnly([node('a', 'master'), node('b', 'slave')]));
    await store.dispatch(fetchHaNodesOnly(HOST)).unwrap();
    expect(hostData(store).haDbInfoStale).toBe(true);
    expect(hostData(store).haHeartbeat.hanodelist[0].node[0].state).toBe('master');
    expect(hostData(store).haHeartbeat.hadbinfolist).toEqual(dbInfo);

    monitoringApi.getHaHeartbeatList.mockResolvedValueOnce(full([node('a', 'master'), node('b', 'slave')]));
    await store.dispatch(fetchHaHeartbeatOnly(HOST)).unwrap();
    expect(monitoringApi.getHaHeartbeatList).toHaveBeenLastCalledWith(HOST);
    expect(hostData(store).haDbInfoStale).toBe(false);
  });

  it('keeps the database part of a full read that answers after a newer nodes-only read', async () => {
    const store = haStore();
    await loadFull(store, [node('a', 'slave'), node('b', 'slave')]);
    let answerFull;
    monitoringApi.getHaHeartbeatList
      .mockReturnValueOnce(new Promise((r) => { answerFull = r; }))
      .mockResolvedValueOnce(nodesOnly([node('a', 'master'), node('b', 'slave')]));
    const slowFull = store.dispatch(fetchHaHeartbeatOnly(HOST));
    await store.dispatch(fetchHaNodesOnly(HOST)).unwrap();
    const newerDb = [{ server: [{ dbmode: { dbname: 'demodb', server_mode: 'standby' } }] }];
    answerFull({ ...full([node('a', 'slave'), node('b', 'slave')]), hadbinfolist: newerDb });
    await slowFull;

    // The nodes stay as the newer read saw them; the databases take the full read.
    expect(hostData(store).haHeartbeat.hanodelist[0].node[0].state).toBe('master');
    expect(hostData(store).haHeartbeat.hadbinfolist).toEqual(newerDb);
  });
});

describe('fetchMonitoringData without the status-monitor permission', () => {
  const noStatusMonitor = { username: 'qatest01', admin: false, casauth: 'admin', dbcreate: 'admin', statusmonitorauth: 'none', dbnames: [] };
  const storeWith = (cmsPermissions) => configureStore({
    reducer: { monitoring: reducer, host: (s = { haInfo: {}, cmsPermissions }) => s },
  });

  it('keeps the broker figures and shows no CPU or memory, without asking for host status', async () => {
    const store = storeWith({ [HOST]: noStatusMonitor });
    now.mockReturnValue(100_000);
    readSharedBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    await store.dispatch(fetchMonitoringData(HOST)).unwrap();

    expect(monitoringApi.getHostStat).not.toHaveBeenCalled();
    expect(hostData(store).error).toBeNull();
    expect(hostData(store).currentStatus).toMatchObject({ cpu: null, memory: null, memTotal: null });
  });

  it('goes on the same way when the server refuses host status', async () => {
    const store = storeWith({});
    now.mockReturnValue(100_000);
    monitoringApi.getHostStat.mockRejectedValueOnce({ response: { status: 403, data: { type: '/errors/resource/cms_permission_required' } } });
    readSharedBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    await store.dispatch(fetchMonitoringData(HOST)).unwrap();

    expect(hostData(store).currentStatus).toMatchObject({ cpu: null, memory: null });
  });
});
