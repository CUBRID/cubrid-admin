import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

vi.mock('./brokerApi', () => ({
  brokerApi: {
    getBrokerList: vi.fn(),
    getBrokerStatus: vi.fn(),
    getBrokerStatusBulk: vi.fn(),
    getBrokerLogs: vi.fn(),
    viewLog: vi.fn(),
  },
}));

import { brokerApi } from './brokerApi';
import reducer, { fetchBrokerList, readSharedBrokerList, fetchDetailedBrokerStatus, fetchBrokerLogs, fetchLogContent } from './brokerSlice';
import { hostKey } from '../host/hostKey';
import { closeTab } from '../layout/layoutSlice';
import { setAppSession } from '../../api/apiClient';
import { closeHostTabs } from '../layout/layoutSlice';

// List reads are shared per login session (appSessionKey); a new session
// per test keeps one test's unfinished read away from the next.
beforeEach(() => {
  vi.resetAllMocks();
  setAppSession(null);
});

const makeStore = () => configureStore({ reducer: { broker: reducer } });

const rawBroker = (name) => ({
  name,
  state: 'ON',
  pid: '123',
  port: '30000',
  jq: '2',
  auto: 'ON',
  sqll: 'ERROR',
  long_tran_time: '1',
  long_query_time: '1',
});

describe('fetchBrokerList skipStatusEnrichment', () => {
  it('skips the per-broker getBrokerStatus call and returns the plain list fields', async () => {
    brokerApi.getBrokerList.mockResolvedValue({ result: [rawBroker('query_editor'), rawBroker('broker1')] });
    const store = makeStore();

    const result = await store.dispatch(fetchBrokerList({ hostUid: 'host1', skipStatusEnrichment: true })).unwrap();

    expect(brokerApi.getBrokerStatus).not.toHaveBeenCalled();
    expect(brokerApi.getBrokerStatusBulk).not.toHaveBeenCalled();
    expect(result).toHaveLength(2);
    // Basic Information's fields must all already be present without enrichment.
    expect(result[0]).toMatchObject({
      name: 'query_editor',
      pid: '123',
      port: '30000',
      jq: '2',
      auto: 'ON',
      sqll: 'ERROR',
      long_tran_time: '1',
      long_query_time: '1',
    });
    expect(store.getState().broker.brokersByHost.host1).toHaveLength(2);
  });

  it('still enriches with broker status when the flag is not set (default behavior)', async () => {
    brokerApi.getBrokerList.mockResolvedValue({ result: [rawBroker('broker1')] });
    brokerApi.getBrokerStatusBulk.mockResolvedValue({
      brokers: [{ bname: 'broker1', asinfo: [{ as_id: '1', as_num_query: '10', as_num_tran: '2' }] }],
    });
    const store = makeStore();

    await store.dispatch(fetchBrokerList({ hostUid: 'host1' })).unwrap();

    expect(brokerApi.getBrokerStatusBulk).toHaveBeenCalledTimes(1);
    expect(brokerApi.getBrokerStatusBulk).toHaveBeenCalledWith('host1', ['broker1']);
    expect(brokerApi.getBrokerStatus).not.toHaveBeenCalled();
  });

  it('skipping enrichment still issues only a single list call, unaffected by broker count', async () => {
    brokerApi.getBrokerList.mockResolvedValue({
      result: [rawBroker('b1'), rawBroker('b2'), rawBroker('b3')],
    });
    const store = makeStore();

    await store.dispatch(fetchBrokerList({ hostUid: 'host1', skipStatusEnrichment: true })).unwrap();

    expect(brokerApi.getBrokerList).toHaveBeenCalledTimes(1);
    expect(brokerApi.getBrokerStatus).not.toHaveBeenCalled();
    expect(brokerApi.getBrokerStatusBulk).not.toHaveBeenCalled();
  });
});

describe('fetchBrokerList bulk status enrichment', () => {
  const asinfo = (numQuery, numTran) => [{ as_id: '1', as_num_query: String(numQuery), as_num_tran: String(numTran) }];

  it('fetches every broker status with one bulk request instead of one per broker', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `broker${i}`);
    brokerApi.getBrokerList.mockResolvedValue({ result: names.map(rawBroker) });
    brokerApi.getBrokerStatusBulk.mockResolvedValue({
      brokers: names.map((bname) => ({ bname, time: 't', asinfo: asinfo(1, 1) })),
    });

    const result = await makeStore().dispatch(fetchBrokerList({ hostUid: 'bulk-host-1' })).unwrap();

    expect(brokerApi.getBrokerStatusBulk).toHaveBeenCalledTimes(1);
    expect(brokerApi.getBrokerStatusBulk).toHaveBeenCalledWith('bulk-host-1', names);
    expect(brokerApi.getBrokerStatus).not.toHaveBeenCalled();
    expect(result.map((b) => b.name)).toEqual(names);
  });

  it('computes qps/tps per broker from consecutive polls of the bulk response', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-26T00:00:00Z'));
      brokerApi.getBrokerList.mockResolvedValue({ result: [rawBroker('b1'), rawBroker('b2')] });
      brokerApi.getBrokerStatusBulk.mockResolvedValueOnce({
        brokers: [{ bname: 'b1', asinfo: asinfo(100, 10) }, { bname: 'b2', asinfo: asinfo(0, 0) }],
      });
      const store = makeStore();
      const first = await store.dispatch(fetchBrokerList({ hostUid: 'bulk-host-2' })).unwrap();
      expect(first.map((b) => b.qps)).toEqual([null, null]);

      vi.setSystemTime(new Date('2026-10-26T00:00:10Z'));
      brokerApi.getBrokerStatusBulk.mockResolvedValueOnce({
        brokers: [{ bname: 'b1', asinfo: asinfo(200, 30) }, { bname: 'b2', asinfo: asinfo(50, 5) }],
      });
      const second = await store.dispatch(fetchBrokerList({ hostUid: 'bulk-host-2' })).unwrap();

      expect(second).toEqual([
        expect.objectContaining({ name: 'b1', qps: '10.0', tps: '2.0' }),
        expect.objectContaining({ name: 'b2', qps: '5.0', tps: '0.5' }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps every broker, without rates for one missing from the status response', async () => {
    brokerApi.getBrokerList.mockResolvedValue({ result: [rawBroker('running'), rawBroker('stopped'), rawBroker('missing')] });
    brokerApi.getBrokerStatusBulk.mockResolvedValue({
      brokers: [{ bname: 'running', time: 't', asinfo: asinfo(1, 1) }, { bname: 'stopped', time: 't' }],
    });

    const result = await makeStore().dispatch(fetchBrokerList({ hostUid: 'bulk-host-3' })).unwrap();

    expect(result.map((b) => b.name)).toEqual(['running', 'stopped', 'missing']);
    expect(result[1]).not.toHaveProperty('qps');
    expect(result[2]).not.toHaveProperty('qps');
  });

  it('keeps every broker, without rates, when the bulk status request fails', async () => {
    brokerApi.getBrokerList.mockResolvedValue({ result: [rawBroker('b1'), rawBroker('b2')] });
    brokerApi.getBrokerStatusBulk.mockRejectedValue(new Error('CMS down'));

    const result = await makeStore().dispatch(fetchBrokerList({ hostUid: 'bulk-host-4' })).unwrap();

    expect(brokerApi.getBrokerStatusBulk).toHaveBeenCalledTimes(1);
    expect(result.map((b) => b.name)).toEqual(['b1', 'b2']);
    expect(result[0]).not.toHaveProperty('qps');
  });

  it('makes no status request when the host has no brokers', async () => {
    brokerApi.getBrokerList.mockResolvedValue({ result: [] });

    const result = await makeStore().dispatch(fetchBrokerList({ hostUid: 'bulk-host-5' })).unwrap();

    expect(result).toEqual([]);
    expect(brokerApi.getBrokerStatusBulk).not.toHaveBeenCalled();
  });
});

describe('fetchBrokerList.rejected', () => {
  it('clears brokersByHost[hostUid] on failure (documents existing shared behavior relied on elsewhere)', async () => {
    brokerApi.getBrokerList.mockResolvedValueOnce({ result: [rawBroker('broker1')] });
    brokerApi.getBrokerStatusBulk.mockResolvedValue({ brokers: [{ bname: 'broker1', asinfo: [] }] });
    const store = makeStore();
    await store.dispatch(fetchBrokerList({ hostUid: 'host1' })).unwrap();
    expect(store.getState().broker.brokersByHost.host1).toHaveLength(1);

    brokerApi.getBrokerList.mockRejectedValueOnce(new Error('network down'));
    await store.dispatch(fetchBrokerList({ hostUid: 'host1' }));

    expect(store.getState().broker.brokersByHost.host1).toEqual([]);
  });
});

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

describe('fetchBrokerList stale-response guard is scoped per host', () => {
  // The guard discards a response whose requestId no longer matches the
  // latest one dispatched for that SAME host — but it used to be keyed by a
  // single shared id for every host. A request for ANY host would then mark
  // every other host's in-flight request as superseded the instant it was
  // dispatched, discarding that other host's own, perfectly current
  // response as if it were stale.
  it("does not let a request for one host discard another host's in-flight response", async () => {
    const hostA = deferred();
    const hostB = deferred();
    brokerApi.getBrokerList.mockImplementation((hostUid) => (hostUid === 'hostA' ? hostA.promise : hostB.promise));
    const store = configureStore({ reducer: { broker: reducer } });

    const dispatchA = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    // hostB's request starts while hostA's is still in flight — with a
    // single shared requestId, this would mark hostA's own request stale.
    store.dispatch(fetchBrokerList({ hostUid: 'hostB', skipStatusEnrichment: true }));

    hostA.resolve({ result: [{ name: 'broker1', pid: '123' }] });
    await dispatchA;

    expect(store.getState().broker.brokersByHost.hostA).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'broker1', pid: '123' })])
    );
  });

  it('sends a second foreground read for the same host only after the first, applying both in order', async () => {
    const first = deferred();
    const second = deferred();
    let call = 0;
    brokerApi.getBrokerList.mockImplementation(() => (++call === 1 ? first.promise : second.promise));
    const store = configureStore({ reducer: { broker: reducer } });

    const dispatchFirst = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    const dispatchSecond = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    await Promise.resolve();
    expect(brokerApi.getBrokerList).toHaveBeenCalledTimes(1);

    first.resolve({ result: [{ name: 'older', pid: '1' }] });
    await dispatchFirst;
    second.resolve({ result: [{ name: 'newer', pid: '2' }] });
    await dispatchSecond;

    const brokers = store.getState().broker.brokersByHost.hostA;
    expect(brokerApi.getBrokerList).toHaveBeenCalledTimes(2);
    expect(brokers).toHaveLength(1);
    expect(brokers[0]).toEqual(expect.objectContaining({ name: 'newer', pid: '2' }));
  });

});

describe('broker lists are stored per host, not in one shared array', () => {
  // Per-host dedup alone isn't enough: even a response that correctly
  // passes the per-host staleness guard (nothing else for THAT host
  // superseded it) can still be "late" relative to the user's own
  // navigation — they switched away to a different host's tab before it
  // resolved. If all hosts wrote into one shared `brokers` array, that
  // host's perfectly-valid-for-itself response would still overwrite
  // whatever the UI is currently showing for the NEW, currently-viewed
  // host. Storing each host's list in its own slot makes that physically
  // impossible instead of relying on timing.
  it("a host's slow response that resolves after the user has moved on to a different host does not affect that other host's stored list", async () => {
    const hostA = deferred();
    brokerApi.getBrokerList.mockImplementation((hostUid) => (hostUid === 'hostA' ? hostA.promise : Promise.resolve({ result: [{ name: 'hostB-broker', pid: '9' }] })));
    const store = configureStore({ reducer: { broker: reducer } });

    // hostA's request is dispatched and still in flight...
    const dispatchA = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    // ...the user switches to hostB (no further hostA dispatch happens —
    // hostA's in-flight request is simply never superseded by anything).
    await store.dispatch(fetchBrokerList({ hostUid: 'hostB', skipStatusEnrichment: true }));

    expect(store.getState().broker.brokersByHost.hostB).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'hostB-broker' })])
    );

    // hostA's slow response finally arrives, well after the switch.
    hostA.resolve({ result: [{ name: 'hostA-broker', pid: '1' }] });
    await dispatchA;

    // It's stored in hostA's own slot...
    expect(store.getState().broker.brokersByHost.hostA).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'hostA-broker' })])
    );
    // ...and hostB's displayed list is completely unaffected by it.
    expect(store.getState().broker.brokersByHost.hostB).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'hostB-broker' })])
    );
  });

  it("a response in flight when its host is deleted/disconnected does not resurrect that host's evicted slot", async () => {
    const hostA = deferred();
    brokerApi.getBrokerList.mockImplementation(() => hostA.promise);
    const store = configureStore({ reducer: { broker: reducer } });

    const dispatchA = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    // Host A is deleted/disconnected while its own fetch is still in
    // flight — nothing else for host A will ever supersede this request,
    // so the per-host dedup alone wouldn't catch it as stale.
    store.dispatch(closeHostTabs('hostA'));
    expect(store.getState().broker.brokersByHost.hostA).toBeUndefined();

    hostA.resolve({ result: [{ name: 'hostA-broker', pid: '1' }] });
    await dispatchA;

    // The deleted host's slot must stay gone — nothing will ever clean it
    // up again once the host itself is gone.
    expect(store.getState().broker.brokersByHost.hostA).toBeUndefined();
  });

  it("an after-action response from before a disconnect is not shown after the host reconnects", async () => {
    const before = deferred();
    const after = deferred();
    brokerApi.getBrokerList.mockImplementationOnce(() => before.promise).mockImplementationOnce(() => after.promise);
    const store = configureStore({ reducer: { broker: reducer } });

    const stale = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    store.dispatch(closeHostTabs('hostA'));
    // Reconnected: a new list request is in flight for the same host.
    const fresh = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));

    before.resolve({ result: [{ name: 'old-broker', pid: '1' }] });
    await stale;
    expect(store.getState().broker.brokersByHost.hostA).toBeUndefined();

    after.resolve({ result: [{ name: 'new-broker', pid: '2' }] });
    await fresh;
    expect(store.getState().broker.brokersByHost.hostA).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'new-broker' })])
    );
  });

  it('clears loading when its host is deleted/disconnected mid-fetch, instead of leaving it stuck', async () => {
    const hostA = deferred();
    brokerApi.getBrokerList.mockImplementation(() => hostA.promise);
    const store = configureStore({ reducer: { broker: reducer } });

    const dispatchA = store.dispatch(fetchBrokerList('hostA'));
    expect(store.getState().broker.loadingByHost.hostA).toBe(true);

    // Host A is deleted/disconnected while its fetch is still in flight.
    // Its eventual response will be discarded (evicted requestId never
    // matches again), but that discard path returns before ever reaching
    // the loadingByHost write — nothing else is fetching FOR HOST A, so
    // nothing would otherwise clear it.
    store.dispatch(closeHostTabs('hostA'));
    expect(store.getState().broker.loadingByHost.hostA).toBeUndefined();

    hostA.resolve({ result: [{ name: 'hostA-broker', pid: '1' }] });
    await dispatchA;

    expect(store.getState().broker.loadingByHost.hostA).toBeUndefined();
  });

  it("closing one host's tabs does not clear a different host's own in-flight loading", async () => {
    const hostA = deferred();
    const hostB = deferred();
    brokerApi.getBrokerList.mockImplementation((hostUid) => (hostUid === 'hostA' ? hostA.promise : hostB.promise));
    const store = configureStore({ reducer: { broker: reducer } });

    store.dispatch(fetchBrokerList('hostA'));
    const dispatchB = store.dispatch(fetchBrokerList('hostB'));
    expect(store.getState().broker.loadingByHost.hostB).toBe(true);

    // Host A is deleted/disconnected while host B's own, unrelated fetch is
    // still genuinely in flight — this must not touch host B's loading
    // flag (a single shared flag would have, since both would have set the
    // same one).
    store.dispatch(closeHostTabs('hostA'));
    expect(store.getState().broker.loadingByHost.hostB).toBe(true);

    hostB.resolve({ result: [{ name: 'hostB-broker', pid: '2' }] });
    await dispatchB;
    expect(store.getState().broker.loadingByHost.hostB).toBe(false);
  });
});

describe('fetchBrokerList after a broker action', () => {
  // Hold each getBrokerList call until released, to control response order.
  const holdListCalls = () => {
    const held = [];
    brokerApi.getBrokerList.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
    return held;
  };
  const list = (state) => ({ result: [{ ...rawBroker('broker1'), state }] });
  // skipStatusEnrichment keeps these independent of how statuses are fetched.
  // An action's refetch is a plain foreground read.
  const fetchAfterAction = () => fetchBrokerList({ hostUid: 'host1', skipStatusEnrichment: true });
  const backgroundPoll = () => fetchBrokerList({ hostUid: 'host1', isBackground: true, skipStatusEnrichment: true });
  const shownState = (store) => store.getState().broker.brokersByHost.host1?.[0]?.state;

  it('lets a background poll share the read made after an action instead of sending its own', async () => {
    const held = holdListCalls();
    const store = makeStore();
    const afterAction = store.dispatch(fetchAfterAction());
    const poll = store.dispatch(backgroundPoll());
    await Promise.resolve();

    held[0](list('OFF'));
    await Promise.all([afterAction, poll]);
    expect(held).toHaveLength(1);
    expect(shownState(store)).toBe('OFF');
  });

  it('reads again after a poll that was in flight when the action finished, and shows that read', async () => {
    const held = holdListCalls();
    const store = makeStore();
    const poll = store.dispatch(backgroundPoll());
    const afterAction = store.dispatch(fetchAfterAction());
    await Promise.resolve();
    expect(held).toHaveLength(1);

    held[0](list('ON'));
    await poll;
    expect(shownState(store)).toBe('ON');

    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1](list('OFF'));
    await afterAction;
    expect(shownState(store)).toBe('OFF');
  });

});

describe('reads from a closed connection', () => {
  it('does not let a read queued before the host closed repopulate it', async () => {
    const poll = deferred();
    const queued = deferred();
    let call = 0;
    brokerApi.getBrokerList.mockImplementation(() => (++call === 1 ? poll.promise : queued.promise));
    const store = makeStore();

    const dispatchPoll = store.dispatch(fetchBrokerList({ hostUid: 'hostA', isBackground: true, skipStatusEnrichment: true }));
    const dispatchQueued = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    store.dispatch(closeHostTabs('hostA'));

    poll.resolve({ result: [{ name: 'old', pid: '1' }] });
    await dispatchPoll;
    await vi.waitFor(() => expect(brokerApi.getBrokerList).toHaveBeenCalledTimes(2));
    queued.resolve({ result: [{ name: 'queued', pid: '2' }] });
    await dispatchQueued;

    expect(store.getState().broker.brokersByHost.hostA).toBeUndefined();
    expect(store.getState().broker.navigatorBrokersByHost.hostA).toBeUndefined();
    expect(store.getState().broker.loadingByHost.hostA).toBeUndefined();
  });

  it("keeps the reconnected host's spinner until its own read settles", async () => {
    const before = deferred();
    const after = deferred();
    let call = 0;
    brokerApi.getBrokerList.mockImplementation(() => (++call === 1 ? before.promise : after.promise));
    const store = makeStore();

    const dispatchBefore = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));
    store.dispatch(closeHostTabs('hostA'));
    const dispatchAfter = store.dispatch(fetchBrokerList({ hostUid: 'hostA', skipStatusEnrichment: true }));

    before.resolve({ result: [{ name: 'before', pid: '1' }] });
    await dispatchBefore;
    expect(store.getState().broker.loadingByHost.hostA).toBe(true);

    await vi.waitFor(() => expect(brokerApi.getBrokerList).toHaveBeenCalledTimes(2));
    after.resolve({ result: [{ name: 'after', pid: '2' }] });
    await dispatchAfter;
    expect(store.getState().broker.loadingByHost.hostA).toBe(false);
    expect(store.getState().broker.brokersByHost.hostA).toEqual([expect.objectContaining({ name: 'after' })]);
  });
});

describe('readSharedBrokerList', () => {
  it('takes the dashboard\'s broker list read in flight instead of sending another', async () => {
    brokerApi.getBrokerList.mockResolvedValue({ result: [{ ...rawBroker('broker1'), tran: '10', query: '40' }] });
    brokerApi.getBrokerStatusBulk.mockResolvedValue({});
    const store = makeStore();

    const [, shared] = await Promise.all([
      store.dispatch(fetchBrokerList({ hostUid: 'host1', isBackground: true })),
      readSharedBrokerList('host1'),
    ]);

    expect(brokerApi.getBrokerList).toHaveBeenCalledTimes(1);
    expect(shared.result[0]).toMatchObject({ name: 'broker1', tran: '10', query: '40' });
  });

  it('rejects when the read fails', async () => {
    brokerApi.getBrokerList.mockRejectedValue(new Error('No response was received from CMS'));

    await expect(readSharedBrokerList('host1')).rejects.toThrow('No response was received from CMS');
  });
});

describe('fetchDetailedBrokerStatus', () => {
  // A stopped broker's status read keeps failing; each background poll used
  // to switch the view to loading and back to the error.
  const status = (store) => store.getState().broker.detailedStatus[hostKey('h1', 'broker1')];
  const read = (store, isBackground) => store.dispatch(fetchDetailedBrokerStatus({ hostUid: 'h1', brokerName: 'broker1', isBackground }));

  it('keeps the error shown while a background poll of a failing broker waits', async () => {
    brokerApi.getBrokerStatus.mockRejectedValue({ response: { data: { message: 'broker1 is not running' } } });
    const store = makeStore();
    await read(store, false);
    expect(status(store)).toMatchObject({ loading: false, error: 'broker1 is not running' });

    let answer;
    brokerApi.getBrokerStatus.mockReturnValue(new Promise((_, reject) => { answer = reject; }));
    const poll = read(store, true);
    expect(status(store)).toMatchObject({ loading: false, error: 'broker1 is not running' });

    answer({ response: { data: { message: 'broker1 is not running' } } });
    await poll;
    expect(status(store)).toMatchObject({ loading: false, error: 'broker1 is not running' });
  });

  it('still shows loading for a read the user asked for', async () => {
    brokerApi.getBrokerStatus.mockRejectedValue({ response: { data: { message: 'broker1 is not running' } } });
    const store = makeStore();
    await read(store, false);

    brokerApi.getBrokerStatus.mockReturnValue(new Promise(() => undefined));
    read(store, false);
    expect(status(store)).toMatchObject({ loading: true, error: null });
  });

  it('clears the old error once a background poll succeeds', async () => {
    brokerApi.getBrokerStatus.mockRejectedValueOnce({ response: { data: { message: 'broker1 is not running' } } });
    const store = makeStore();
    await read(store, false);

    brokerApi.getBrokerStatus.mockResolvedValue({ asinfo: [{ as_id: '1' }] });
    await read(store, true);
    expect(status(store)).toMatchObject({ loading: false, error: null, data: { asinfo: [{ as_id: '1' }] } });
  });
});

describe('same broker name and log path on two hosts', () => {
  const PATH = '/home/cubrid/CUBRID/log/broker/query_editor.err';

  it('keeps each host its own broker status, log list and log content', async () => {
    const store = makeStore();
    brokerApi.getBrokerStatus.mockImplementation(async (hostUid) => ({ asinfo: [{ as_id: hostUid }] }));
    brokerApi.getBrokerLogs.mockImplementation(async (hostUid) => ({ logfileinfo: [{ logfile: [{ path: `${hostUid}.err` }] }] }));
    brokerApi.viewLog.mockImplementation(async (hostUid) => ({ total: hostUid === 'hostA' ? '1' : '2' }));

    for (const hostUid of ['hostA', 'hostB']) {
      await store.dispatch(fetchDetailedBrokerStatus({ hostUid, brokerName: 'query_editor' }));
      await store.dispatch(fetchBrokerLogs({ hostUid, brokerName: 'query_editor' }));
      await store.dispatch(fetchLogContent({ hostUid, path: PATH }));
    }

    const { detailedStatus, logsByBroker, viewingLogs } = store.getState().broker;
    expect(detailedStatus[hostKey('hostA', 'query_editor')].data.asinfo[0].as_id).toBe('hostA');
    expect(detailedStatus[hostKey('hostB', 'query_editor')].data.asinfo[0].as_id).toBe('hostB');
    expect(logsByBroker[hostKey('hostA', 'query_editor')]).toEqual([{ path: 'hostA.err' }]);
    expect(logsByBroker[hostKey('hostB', 'query_editor')]).toEqual([{ path: 'hostB.err' }]);
    expect(viewingLogs[hostKey('hostA', PATH)].data.total).toBe('1');
    expect(viewingLogs[hostKey('hostB', PATH)].data.total).toBe('2');
  });

  it("closing one host's tab or the host itself leaves the other host's entries", async () => {
    const store = makeStore();
    brokerApi.getBrokerStatus.mockResolvedValue({ asinfo: [] });
    brokerApi.viewLog.mockResolvedValue({ total: '1' });
    for (const hostUid of ['hostA', 'hostB']) {
      await store.dispatch(fetchDetailedBrokerStatus({ hostUid, brokerName: 'query_editor' }));
      await store.dispatch(fetchLogContent({ hostUid, path: PATH }));
    }

    store.dispatch(closeTab('broker_status:hostA:query_editor'));
    store.dispatch(closeTab(`log:hostA:${PATH}`));
    let { detailedStatus, viewingLogs } = store.getState().broker;
    expect(Object.keys(detailedStatus)).toEqual([hostKey('hostB', 'query_editor')]);
    expect(Object.keys(viewingLogs)).toEqual([hostKey('hostB', PATH)]);

    store.dispatch(closeHostTabs('hostB'));
    ({ detailedStatus, viewingLogs } = store.getState().broker);
    expect(detailedStatus).toEqual({});
    expect(viewingLogs).toEqual({});
  });
});

describe('engine logs of a database whose login is gone', () => {
  const LOG = '/home/cubrid/CUBRID/log';

  it.each([
    ['logout', { type: 'database/logoutDatabase/fulfilled', meta: { arg: { hostUid: 'hostA', dbname: 'hadb' } } }],
    ['a cleared login', { type: 'databaseCore/clearDatabaseLogin', payload: { hostUid: 'hostA', dbname: 'hadb' } }],
    ['a login start-info no longer reports', { type: 'database/loginLost', payload: { hostUid: 'hostA', dbname: 'hadb' } }],
  ])('drops what was read of that database\'s engine logs on %s, and keeps the others', async (_, gone) => {
    const store = makeStore();
    brokerApi.viewLog.mockResolvedValue({ total: '1', log: [{ line: ['CREATE TABLE t'] }] });
    // Engine logs (opened from their tree), and a broker's error log in a "log" folder of its own.
    const read = [
      ['hostA', `${LOG}/ddl_audit/csql_hadb_ddl.log`, true],
      ['hostA', `${LOG}/hadb@haslave_copylogdb.err`, true],
      ['hostA', `${LOG}/hadb_createdb.err`, true],
      ['hostA', `${LOG}/demodb_createdb.err`, true],
      ['hostA', `${LOG}/hamaster_master.err`, true],
      ['hostA', `${LOG}/broker/query_editor.err`, false],
      ['hostA', '/data/cubrid/log/hadb_1.err', false],
      ['hostB', `${LOG}/ddl_audit/csql_hadb_ddl.log`, true],
    ];
    for (const [hostUid, path, engineLog] of read) await store.dispatch(fetchLogContent({ hostUid, path, engineLog }));

    store.dispatch(gone);

    expect(Object.keys(store.getState().broker.viewingLogs).sort()).toEqual([
      hostKey('hostA', '/data/cubrid/log/hadb_1.err'),
      hostKey('hostA', `${LOG}/broker/query_editor.err`),
      hostKey('hostA', `${LOG}/demodb_createdb.err`),
      hostKey('hostA', `${LOG}/hamaster_master.err`),
      hostKey('hostB', `${LOG}/ddl_audit/csql_hadb_ddl.log`),
    ]);
  });
});
