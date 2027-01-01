import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../host/hostApi', () => ({ hostApi: { getHostEnv: vi.fn() } }));
vi.mock('../database/databaseApi', () => {
  const databaseApi = { getStartInfo: vi.fn(), getVolumeInfo: vi.fn() };
  databaseApi.readStartInfo = (hostUid) => Promise.resolve()
    .then(() => databaseApi.getStartInfo(hostUid))
    .then((value) => ({ ok: true, value, seq: 0 }), (error) => ({ ok: false, error, seq: 0 }));
  return { databaseApi };
});
vi.mock('../broker/brokerApi', () => ({ brokerApi: { getBrokerList: vi.fn() } }));
vi.mock('./monitoringApi', () => ({ default: { getHostStat: vi.fn() } }));

import { hostApi } from '../host/hostApi';
import { databaseApi } from '../database/databaseApi';
import { brokerApi } from '../broker/brokerApi';
import monitoringApi from './monitoringApi';
import reducer, { fetchHostSummary } from './globalMonitoringSlice';

const makeStore = () => configureStore({ reducer: { globalMonitoring: reducer } });
const summary = (store) => store.getState().globalMonitoring.summaries.h1;
const brokerList = (tran, query) => [{ broker: [{ name: 'query_editor', tran: String(tran), query: String(query), error_query: '2', port: '30000' }] }];

let now;
beforeEach(() => {
  vi.resetAllMocks();
  now = vi.spyOn(Date, 'now');
  monitoringApi.getHostStat.mockResolvedValue({ cpu_user: '1', cpu_kernel: '1', cpu_idle: '1', cpu_iowait: '0' });
  databaseApi.getStartInfo.mockResolvedValue({ dblist: { dbs: [] }, activelist: { active: [] } });
  hostApi.getHostEnv.mockResolvedValue({});
});
afterEach(() => now.mockRestore());

describe('fetchHostSummary broker rates', () => {
  it('reports TPS/QPS as per-second rates, not lifetime totals', async () => {
    const store = makeStore();

    now.mockReturnValue(100_000);
    brokerApi.getBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    await store.dispatch(fetchHostSummary('h1')).unwrap();
    expect(summary(store)).toMatchObject({ tps: null, qps: null, errorQ: 2, brokerPorts: '30000' });

    now.mockReturnValue(104_000);
    brokerApi.getBrokerList.mockResolvedValueOnce(brokerList(1040, 5200));
    await store.dispatch(fetchHostSummary('h1')).unwrap();
    expect(summary(store)).toMatchObject({ tps: 10, qps: 50 });
  });

  it('has no rate when the broker list could not be fetched', async () => {
    const store = makeStore();
    now.mockReturnValue(100_000);
    brokerApi.getBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    await store.dispatch(fetchHostSummary('h1')).unwrap();

    now.mockReturnValue(104_000);
    brokerApi.getBrokerList.mockRejectedValueOnce(new Error('timeout'));
    await store.dispatch(fetchHostSummary('h1')).unwrap();
    expect(summary(store)).toMatchObject({ tps: null, qps: null });

    // The earlier baseline survives the failed poll.
    now.mockReturnValue(108_000);
    brokerApi.getBrokerList.mockResolvedValueOnce(brokerList(1080, 5000));
    await store.dispatch(fetchHostSummary('h1')).unwrap();
    expect(summary(store)).toMatchObject({ tps: 10, qps: 0 });
  });
});

describe('fetchHostSummary volumes', () => {
  it('requests volume info only for running databases that are logged in', async () => {
    databaseApi.getStartInfo.mockResolvedValue({
      dblist: { dbs: [{ dbname: 'a' }, { dbname: 'b' }, { dbname: 'c' }] },
      activelist: { active: [{ dbname: 'a', isLoggedIn: true }, { dbname: 'b', isLoggedIn: false }] },
    });
    databaseApi.getVolumeInfo.mockResolvedValue({
      freespace: '1',
      spaceinfo: [{ type: 'PERMANENT', purpose: 'PERMANENT', totalpage: '100', freepage: '25' }],
    });
    brokerApi.getBrokerList.mockResolvedValue(null);
    now.mockReturnValue(100_000);

    const store = makeStore();
    await store.dispatch(fetchHostSummary('h1')).unwrap();

    expect(databaseApi.getVolumeInfo.mock.calls).toEqual([['h1', 'a']]);
    expect(summary(store)).toMatchObject({ permUsed: 75, dbOn: 2, dbOff: 1 });
  });
});

describe('fetchHostSummary host figures', () => {
  it('counts kernel time in CPU use and gives memory use in percent for the bar', async () => {
    const store = makeStore();
    brokerApi.getBrokerList.mockResolvedValue(brokerList(0, 0));
    monitoringApi.getHostStat.mockResolvedValueOnce({ cpu_user: '100', cpu_kernel: '100', cpu_idle: '700', cpu_iowait: '100', mem_phy_total: '1000', mem_phy_free: '250' });
    await store.dispatch(fetchHostSummary('h1')).unwrap();
    // No CPU use before two samples can be compared (shown as "-").
    expect(summary(store).cpu).toBeNull();
    monitoringApi.getHostStat.mockResolvedValueOnce({ cpu_user: '150', cpu_kernel: '150', cpu_idle: '800', cpu_iowait: '100', mem_phy_total: '1000', mem_phy_free: '250' });
    await store.dispatch(fetchHostSummary('h1')).unwrap();

    expect(summary(store)).toMatchObject({ cpu: 50, memTotal: 1000, memUsed: 750, memory: 75 });
  });

  it('counts a running database missing from dblist as ON, not as a negative OFF', async () => {
    brokerApi.getBrokerList.mockResolvedValue(brokerList(0, 0));
    databaseApi.getStartInfo.mockResolvedValue({
      dblist: { dbs: [{ dbname: 'a' }, { dbname: 'b' }] },
      activelist: { active: [{ dbname: 'a' }, { dbname: 'elsewhere' }, { dbname: 'other' }] },
    });
    const store = makeStore();
    await store.dispatch(fetchHostSummary('h1')).unwrap();

    expect(summary(store)).toMatchObject({ dbOn: 3, dbOff: 1 });
  });
});

describe('fetchHostSummary without the status-monitor permission', () => {
  it('reads the rest of the summary instead of reporting the host unreachable', async () => {
    const store = configureStore({
      reducer: {
        globalMonitoring: reducer,
        host: (s = { cmsPermissions: { h1: { admin: false, casauth: 'none', dbcreate: 'none', statusmonitorauth: 'none', dbnames: [] } } }) => s,
      },
    });
    now.mockReturnValue(100_000);
    brokerApi.getBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    await store.dispatch(fetchHostSummary('h1')).unwrap();

    expect(monitoringApi.getHostStat).not.toHaveBeenCalled();
    // Memory is unknown (shown as "—"), not 0 B / 0 B.
    expect(summary(store)).toMatchObject({ cpu: null, memTotal: null, memUsed: null, memory: null, errorQ: 2 });
  });

  it('still reports the host unreachable when host status fails for another reason', async () => {
    const store = makeStore();
    monitoringApi.getHostStat.mockRejectedValueOnce(new Error('timeout'));
    brokerApi.getBrokerList.mockResolvedValueOnce(brokerList(1000, 5000));
    await expect(store.dispatch(fetchHostSummary('h1')).unwrap()).rejects.toBeDefined();
  });
});
