import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./databaseApi', () => ({
  databaseApi: {
    getVolumeInfo: vi.fn(),
    getLockInfo: vi.fn(),
    getStatDump: vi.fn(),
    readStartInfo: vi.fn(),
  },
}));
vi.mock('../broker/brokerApi', () => ({
  brokerApi: {
    getBrokerList: vi.fn(),
    getBrokerStatus: vi.fn(),
    // Used instead of getBrokerStatus once the bulk status route lands
    // (fix/broker-status-bulk-fetch); unused before that.
    getBrokerStatusBulk: vi.fn(),
  },
}));

import { databaseApi } from './databaseApi';
import { brokerApi } from '../broker/brokerApi';
import reducer, {
  fetchDashboardCAS,
  fetchDashboardData,
  fetchDashboardLocks,
  fetchDashboardPerformance,
  fetchDatabaseSpaceInfo,
  fetchDatabaseVolumes,
  pollDatabaseSpaceInfo,
} from './databaseMonitoringSlice';

const HOST = 'host1';
const DB = 'demodb';
const KEY = `${HOST}:${DB}`;

const makeStore = () => configureStore({ reducer: { databaseMonitoring: reducer } });
const entry = (store) => store.getState().databaseMonitoring.dashboardData[KEY];

// getBrokerStatus's resolved value after apiClient's response interceptor has
// unwrapped the server's { data, status, note } envelope: asinfo is top-level.
const brokerStatus = (asinfo) => ({
  bname: 'broker1',
  time: '2026/10/26 10:00:00',
  asinfo,
  jobinfo: [],
  note: 'success',
  httpStatus: 200,
  status: 200,
});

const cas = (overrides = {}) => ({
  as_id: '1',
  as_pid: '4321',
  as_dbname: DB,
  as_num_query: '10',
  as_long_query: '0',
  as_status: 'IDLE',
  as_lct: '2026/10/26 09:59:00',
  as_cpu: '0.5',
  as_psize: '2048',
  ...overrides,
});

const lockInfo = (lot) => ({ lockinfo: [{ esc: '100000', lot }] });

beforeEach(() => {
  vi.resetAllMocks();
  // Answer a bulk status request from the per-broker mock, so the CAS tests
  // below hold with either status fetch path.
  brokerApi.getBrokerStatusBulk.mockImplementation(async (hostUid, names) => ({
    brokers: (await Promise.all(names.map((bname) => brokerApi.getBrokerStatus(hostUid, bname)
      .then((status) => ({ ...status, bname }))
      .catch(() => null)))).filter(Boolean),
  }));
});

describe('fetchDashboardCAS', () => {
  it('reads asinfo from the unwrapped getBrokerStatus result and keeps only CAS on this db', async () => {
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [{ name: 'broker1' }] }]);
    brokerApi.getBrokerStatus.mockResolvedValue(
      brokerStatus([cas(), cas({ as_id: '2', as_dbname: 'otherdb' })])
    );
    const store = makeStore();

    const { brokersCAS } = await store.dispatch(fetchDashboardCAS({ hostUid: HOST, dbname: DB })).unwrap();

    expect(brokerApi.getBrokerStatus).toHaveBeenCalledWith(HOST, 'broker1');
    expect(brokersCAS).toHaveLength(1);
    expect(brokersCAS[0]).toMatchObject({ broker: 'broker1', id: '1', pid: '4321', status: 'IDLE' });
    expect(entry(store).brokersCAS).toHaveLength(1);
  });

  it('skips a broker whose status request failed', async () => {
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [{ name: 'broker1' }, { name: 'broker2' }] }]);
    brokerApi.getBrokerStatus
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(brokerStatus([cas({ as_id: '7' })]));
    const store = makeStore();

    const { brokersCAS } = await store.dispatch(fetchDashboardCAS({ hostUid: HOST, dbname: DB })).unwrap();

    expect(brokersCAS).toEqual([expect.objectContaining({ broker: 'broker2', id: '7' })]);
  });
});

describe('dashboard lock status', () => {
  const mockOtherSections = () => {
    databaseApi.getVolumeInfo.mockResolvedValue({ spaceinfo: [{ spacename: 'demodb' }], dbinfo: [], fileinfo: [] });
    databaseApi.getStatDump.mockResolvedValue({});
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [] }]);
  };

  it('marks locks as loaded when the lock request succeeds with no locks', async () => {
    mockOtherSections();
    databaseApi.getLockInfo.mockResolvedValue(lockInfo([]));
    const store = makeStore();

    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();

    expect(entry(store).locks).toEqual([]);
    expect(entry(store).locksStatus).toBe('loaded');
  });

  it('asks the server for grouped locks and keeps its rows as they are', async () => {
    const rows = [{ index: '1', user: 'DBA', host: 'app1', pid: '111', program: 'loader', obj: 'Instance of class = dba.t1', mode: 'X_LOCK', count: 30000 }];
    databaseApi.getLockInfo.mockResolvedValue({ summary: { rows, totalLocks: 30000 } });
    const store = makeStore();

    await store.dispatch(fetchDashboardLocks({ hostUid: HOST, dbname: DB })).unwrap();

    expect(databaseApi.getLockInfo).toHaveBeenLastCalledWith(HOST, DB, { summary: true });
    expect(entry(store).locks).toEqual(rows);
  });

  it('marks locks as errored when only the lock request fails, keeping the rest of the dashboard', async () => {
    mockOtherSections();
    databaseApi.getLockInfo.mockRejectedValue({ response: { data: { message: 'timeout' } } });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = makeStore();

    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();

    expect(entry(store).locks).toEqual([]);
    expect(entry(store).locksStatus).toBe('error');
    expect(entry(store).volumes).toHaveLength(1);
  });

  it('leaves locksStatus unset before any lock fetch has finished', async () => {
    databaseApi.getVolumeInfo.mockResolvedValue({ spaceinfo: [], dbinfo: [], fileinfo: [] });
    const store = makeStore();

    await store.dispatch(fetchDatabaseSpaceInfo({ hostUid: HOST, dbname: DB })).unwrap();

    expect(entry(store).locksStatus).toBeUndefined();
  });

  it('a failed lock refresh flags the error and a later success clears it', async () => {
    const store = makeStore();

    databaseApi.getLockInfo.mockRejectedValueOnce(new Error('timeout'));
    await store.dispatch(fetchDashboardLocks({ hostUid: HOST, dbname: DB }));
    expect(entry(store).locksStatus).toBe('error');

    databaseApi.getLockInfo.mockResolvedValueOnce(lockInfo([]));
    await store.dispatch(fetchDashboardLocks({ hostUid: HOST, dbname: DB }));
    expect(entry(store).locksStatus).toBe('loaded');
  });
});

describe('dashboard section status', () => {
  const okVolumeInfo = (spacename = 'demodb') => ({
    spaceinfo: [{ spacename }],
    dbinfo: [{ type: 'PERMANENT' }],
    fileinfo: [{ data_type: 'INDEX' }],
    pagesize: '16384',
    logpagesize: '16384',
  });
  const okAll = () => {
    databaseApi.getVolumeInfo.mockResolvedValue(okVolumeInfo());
    databaseApi.getLockInfo.mockResolvedValue(lockInfo([]));
    databaseApi.getStatDump.mockResolvedValue({});
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [{ name: 'broker1' }] }]);
    brokerApi.getBrokerStatus.mockResolvedValue(brokerStatus([cas()]));
  };

  it('leaves every section status unset before the first fetch settles', () => {
    const store = makeStore();
    expect(entry(store)).toBeUndefined();
  });

  it('marks each section loaded after a successful dashboard fetch', async () => {
    okAll();
    const store = makeStore();

    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();

    expect(entry(store)).toMatchObject({
      volumesStatus: 'loaded',
      spaceInfoStatus: 'loaded',
      casStatus: 'loaded',
      locksStatus: 'loaded',
    });
  });

  it('marks only the failed sections as errored', async () => {
    okAll();
    brokerApi.getBrokerList.mockRejectedValue(new Error('timeout'));
    const store = makeStore();

    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();

    expect(entry(store).casStatus).toBe('error');
    expect(entry(store).volumesStatus).toBe('loaded');
    expect(entry(store).spaceInfoStatus).toBe('loaded');
  });

  it('keeps the previously loaded rows when a later refresh of that section fails', async () => {
    okAll();
    const store = makeStore();
    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();
    expect(entry(store).brokersCAS).toHaveLength(1);

    databaseApi.getLockInfo.mockResolvedValue(lockInfo([]));
    brokerApi.getBrokerList.mockRejectedValue(new Error('timeout'));
    databaseApi.getStatDump.mockResolvedValue({});
    // The one volume read fails too: the refresh as a whole is reported as
    // failed, and every section keeps its rows.
    databaseApi.getVolumeInfo.mockRejectedValueOnce(new Error('timeout'));
    const action = await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB }));

    expect(action.type).toBe('database/fetchDashboardData/rejected');
    expect(entry(store).casStatus).toBe('error');
    expect(entry(store).brokersCAS).toHaveLength(1);
    expect(entry(store).volumesStatus).toBe('error');
    expect(entry(store).volumes).toEqual([{ spacename: 'demodb' }]);
    expect(entry(store).spaceInfoStatus).toBe('error');
  });

  it('flags a failed space-info fetch without creating rows', async () => {
    databaseApi.getVolumeInfo.mockRejectedValue(new Error('timeout'));
    const store = makeStore();

    await store.dispatch(fetchDatabaseSpaceInfo({ hostUid: HOST, dbname: DB }));

    expect(entry(store).spaceInfoStatus).toBe('error');
    expect(entry(store).spaceInfo).toEqual([]);
    expect(store.getState().databaseMonitoring.spaceInfo[KEY]).toBeUndefined();
  });
});

describe('fetchDatabaseVolumes', () => {
  it('rejects when every database volume request failed', async () => {
    databaseApi.getVolumeInfo.mockRejectedValue(new Error('timeout'));
    const store = makeStore();

    const action = await store.dispatch(fetchDatabaseVolumes({ hostUid: HOST, activeDatabases: ['a', 'b'] }));

    expect(action.type).toBe('database/fetchDatabaseVolumes/rejected');
  });

  it('keeps the databases that answered when only some failed', async () => {
    databaseApi.getVolumeInfo
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ spaceinfo: [] });
    const store = makeStore();

    const result = await store.dispatch(fetchDatabaseVolumes({ hostUid: HOST, activeDatabases: ['a', 'b'] })).unwrap();

    expect(result).toEqual([{ spaceinfo: [], dbname: 'b' }]);
  });

  it('resolves an empty list when no database is active', async () => {
    const store = makeStore();
    const result = await store.dispatch(fetchDatabaseVolumes({ hostUid: HOST, activeDatabases: [] })).unwrap();
    expect(result).toEqual([]);
  });
});

// One volume-info read feeds both dashboard sections (volumes and file space).
describe('dashboard volume read', () => {
  const okVolumeInfo = () => ({
    spaceinfo: [{ spacename: 'demodb', type: 'PERMANENT' }],
    dbinfo: [{ type: 'PERMANENT', total_size: '10' }],
    fileinfo: [{ data_type: 'TABLE', file_count: '3' }],
    pagesize: '16384',
    logpagesize: '16384',
  });

  it('fills the dashboard volumes and file space from one fetchDatabaseSpaceInfo', async () => {
    databaseApi.getVolumeInfo.mockResolvedValue(okVolumeInfo());
    const store = makeStore();

    await store.dispatch(fetchDatabaseSpaceInfo({ hostUid: HOST, dbname: DB })).unwrap();

    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
    expect(entry(store).volumes).toEqual([{ spacename: 'demodb', type: 'PERMANENT' }]);
    expect(entry(store).pagesize).toBe('16384');
    expect(entry(store).logpagesize).toBe('16384');
    expect(entry(store).volumesStatus).toBe('loaded');
    expect(entry(store).spaceInfo).toEqual([{ data_type: 'TABLE', file_count: '3' }]);
    expect(entry(store).volumeSummary).toEqual([{ type: 'PERMANENT', total_size: '10' }]);
    expect(entry(store).spaceInfoStatus).toBe('loaded');
  });

  it('marks both sections as errored when the one read fails', async () => {
    databaseApi.getVolumeInfo.mockRejectedValue(new Error('timeout'));
    const store = makeStore();

    await store.dispatch(fetchDatabaseSpaceInfo({ hostUid: HOST, dbname: DB }));

    expect(entry(store).volumesStatus).toBe('error');
    expect(entry(store).spaceInfoStatus).toBe('error');
  });

  it('fetchDashboardData reads volume-info once per refresh', async () => {
    databaseApi.getVolumeInfo.mockResolvedValue(okVolumeInfo());
    databaseApi.getLockInfo.mockResolvedValue(lockInfo([]));
    databaseApi.getStatDump.mockResolvedValue({});
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [] }]);
    const store = makeStore();

    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();

    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
    expect(entry(store).volumes).toHaveLength(1);
    expect(entry(store).spaceInfo).toHaveLength(1);
  });

  it('fetchDashboardData fails when the volume read fails, keeping the other sections', async () => {
    databaseApi.getVolumeInfo.mockRejectedValue(new Error('timeout'));
    databaseApi.getLockInfo.mockResolvedValue(lockInfo([]));
    databaseApi.getStatDump.mockResolvedValue({});
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [] }]);
    const store = makeStore();

    const action = await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB }));

    expect(action.type).toBe('database/fetchDashboardData/rejected');
    expect(entry(store).volumesStatus).toBe('error');
    expect(entry(store).locksStatus).toBe('loaded');
  });
});

describe('fetchDashboardPerformance rates', () => {
  it('stores per-second rates from consecutive statdump samples of the same db', async () => {
    const now = vi.spyOn(Date, 'now');
    const store = makeStore();

    now.mockReturnValue(100_000);
    databaseApi.getStatDump.mockResolvedValueOnce({ num_tran_commits: '100', num_data_page_fetches: '10' });
    await store.dispatch(fetchDashboardPerformance({ hostUid: HOST, dbname: DB })).unwrap();
    expect(entry(store).performance.calculatedRates.tps).toBeNull();

    now.mockReturnValue(102_000);
    databaseApi.getStatDump.mockResolvedValueOnce({ num_tran_commits: '140', num_data_page_fetches: '30' });
    await store.dispatch(fetchDashboardPerformance({ hostUid: HOST, dbname: DB })).unwrap();
    expect(entry(store).performance.calculatedRates).toMatchObject({ tps: 20, fetchPerSec: 10 });
    expect(entry(store).performance.num_tran_commits).toBe('140');

    now.mockRestore();
  });
});

describe('dashboard refresh of collapsed sections', () => {
  it('does not read the sections the user collapsed', async () => {
    databaseApi.getVolumeInfo.mockResolvedValue({ spaceinfo: [], dbinfo: [], fileinfo: [] });
    databaseApi.getLockInfo.mockResolvedValue({});
    databaseApi.getStatDump.mockResolvedValue({});
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [] }]);
    const store = makeStore();

    await store.dispatch(fetchDashboardData({
      hostUid: HOST, dbname: DB, collapsed: { locks: true, performance: true, cas: true, volumes: true, files: false },
    })).unwrap();
    expect(databaseApi.getLockInfo).not.toHaveBeenCalled();
    expect(databaseApi.getStatDump).not.toHaveBeenCalled();
    expect(brokerApi.getBrokerList).not.toHaveBeenCalled();
    // The file section still shows the space read.
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);

    await store.dispatch(fetchDashboardData({
      hostUid: HOST, dbname: DB, collapsed: { volumes: true, files: true },
    })).unwrap();
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getLockInfo).toHaveBeenCalledTimes(1);
  });
});

describe('polls of a stopped database', () => {
  // `running`: the host's running-database list, as databaseCoreSlice keeps
  // it; a start-info read replaces it, as there.
  const storeWithRunning = (running) => configureStore({
    reducer: {
      databaseMonitoring: reducer,
      database: (s = { activeDatabasesByHost: running === undefined ? {} : { [HOST]: running } }, action) => {
        if (action.type !== 'database/fetchDatabaseStartInfo/fulfilled') return s;
        const names = (action.payload.activelist.active || []).map((d) => d.dbname);
        return { activeDatabasesByHost: { [HOST]: names } };
      },
    },
  });
  const startInfoRunning = (names) => ({ ok: true, seq: 1, value: { activelist: { active: names.map((dbname) => ({ dbname })) } } });

  beforeEach(() => {
    vi.clearAllMocks();
    databaseApi.getVolumeInfo.mockResolvedValue({ spaceinfo: [], dbinfo: [], fileinfo: [] });
    databaseApi.getLockInfo.mockResolvedValue({});
    databaseApi.getStatDump.mockResolvedValue({});
    databaseApi.readStartInfo.mockResolvedValue(startInfoRunning([]));
    brokerApi.getBrokerList.mockResolvedValue([{ broker: [] }]);
  });

  it('a dashboard poll skips the reads of the database files but still reads the brokers', async () => {
    const store = storeWithRunning([]);
    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB, isBackground: true })).unwrap();

    expect(databaseApi.readStartInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getVolumeInfo).not.toHaveBeenCalled();
    expect(databaseApi.getLockInfo).not.toHaveBeenCalled();
    expect(databaseApi.getStatDump).not.toHaveBeenCalled();
    expect(brokerApi.getBrokerList).toHaveBeenCalled();
  });

  it('a poll reads the files again once start-info shows the database was started from outside', async () => {
    databaseApi.readStartInfo.mockResolvedValue(startInfoRunning([DB]));
    const store = storeWithRunning([]);
    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB, isBackground: true })).unwrap();

    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getLockInfo).toHaveBeenCalledTimes(1);
  });

  it('opening or refreshing the dashboard still reads a stopped database once', async () => {
    const store = storeWithRunning([]);
    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB })).unwrap();

    expect(databaseApi.readStartInfo).not.toHaveBeenCalled();
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getLockInfo).toHaveBeenCalledTimes(1);
  });

  it('a poll reads a database that start-info shows running', async () => {
    databaseApi.readStartInfo.mockResolvedValue(startInfoRunning([DB]));
    await storeWithRunning([DB]).dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB, isBackground: true })).unwrap();

    expect(databaseApi.readStartInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
  });

  it('a poll skips the files of a database stopped from outside while the list still says running', async () => {
    const store = storeWithRunning([DB]);
    await store.dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB, isBackground: true })).unwrap();

    expect(databaseApi.readStartInfo).toHaveBeenCalledTimes(1);
    expect(databaseApi.getVolumeInfo).not.toHaveBeenCalled();
    expect(databaseApi.getLockInfo).not.toHaveBeenCalled();
    expect(databaseApi.getStatDump).not.toHaveBeenCalled();
  });

  it('a poll reads when start-info fails and the state is not known, and keeps a known list when it fails', async () => {
    databaseApi.readStartInfo.mockResolvedValue({ ok: false, seq: 1, error: new Error('down') });
    await storeWithRunning(undefined).dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB, isBackground: true })).unwrap();
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);

    await storeWithRunning([]).dispatch(fetchDashboardData({ hostUid: HOST, dbname: DB, isBackground: true })).unwrap();
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
  });

  it('pollDatabaseSpaceInfo skips a poll of a stopped database but not an explicit read', async () => {
    const store = storeWithRunning([]);
    await expect(store.dispatch(pollDatabaseSpaceInfo({ hostUid: HOST, dbname: DB, isBackground: true }))).resolves.toBeUndefined();
    expect(databaseApi.getVolumeInfo).not.toHaveBeenCalled();

    await store.dispatch(pollDatabaseSpaceInfo({ hostUid: HOST, dbname: DB, isBackground: false }));
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
  });

  it('pollDatabaseSpaceInfo resumes once start-info shows the database was started from outside', async () => {
    const store = storeWithRunning([]);
    await store.dispatch(pollDatabaseSpaceInfo({ hostUid: HOST, dbname: DB, isBackground: true }));
    expect(databaseApi.getVolumeInfo).not.toHaveBeenCalled();

    databaseApi.readStartInfo.mockResolvedValue(startInfoRunning([DB]));
    await store.dispatch(pollDatabaseSpaceInfo({ hostUid: HOST, dbname: DB, isBackground: true }));
    expect(databaseApi.getVolumeInfo).toHaveBeenCalledTimes(1);
  });
});
