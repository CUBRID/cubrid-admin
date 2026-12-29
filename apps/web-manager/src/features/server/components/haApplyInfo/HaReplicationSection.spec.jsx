import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
const mocks = vi.hoisted(() => ({ all: vi.fn() }));
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../../monitoringApi', () => ({ monitoringApi: { haApplyInfoAll: mocks.all } }));
import HaReplicationSection from './HaReplicationSection';

let container;
let root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.resetAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const render = ({ isTabActive = true, loggedIn = ['h1:hadb'], haDbs = ['hadb', 'hadb2'], intervalSec = 10, refreshKey = 0 } = {}) => act(async () => {
  const fixed = {
    user: { preferences: { uiLocale: 'en' } },
    database: { haDbNamesByHost: { h1: haDbs }, loggedInDatabases: loggedIn },
  };
  const store = configureStore({ reducer: Object.fromEntries(Object.entries(fixed).map(([k, v]) => [k, () => v])) });
  root.render(<Provider store={store}><HaReplicationSection hostUid="h1" isTabActive={isTabActive} intervalSec={intervalSec} refreshKey={refreshKey} /></Provider>);
});
const q = (id) => container.querySelector(`[data-testid="${id}"]`);
const click = (id) => act(async () => q(id).click());
const answer = (t, copied, behind) => ({
  collected_at: String(t), elapsed_ms: 900,
  host: { current_node: 'haslave', current_node_state: 'slave', heartbeat: 'running' },
  databases: [{
    dbname: 'hadb', server_state: 'standby',
    peers: [{
      node: 'hamaster', node_state: 'master', kind: 'node', applies: true, result: 'ok', errors: [],
      copy_log_path: '/d/hadb_hamaster',
      copylogdb: { state: 'registered', pid: 31 }, applylogdb: { state: 'registered', pid: 32 },
      applied: { insert_count: '10', update_count: '2', delete_count: '0', commit_count: '12', fail_count: '0', last_committed_lsa: '95|0' },
      copied_active: { eof_lsa: `${copied}|0`, ha_file_status: 'SYNCHRONIZED' },
      active: { append_lsa: `${copied + 5}|0`, ha_server_state: 'active' },
      copy_delay: { delayed_log_page_count: String(behind), estimated_delay_sec: null },
      apply_delay: { delayed_log_page_count: '0', estimated_delay_sec: null },
      raw_stdout: 'Applied Info. ...', raw_stderr: '',
    }],
  }],
  not_logged_in: ['hadb2'],
});

it('shows an apply tab and a copy tab for the databases logged in to, and works out the delay on the next read', async () => {
  mocks.all.mockResolvedValueOnce(answer(100, 100, 20)).mockResolvedValueOnce(answer(110, 120, 20));
  await render();
  expect(mocks.all).toHaveBeenCalledWith('h1', { dbNames: ['hadb'], includeReplicaPeers: false }, { signal: expect.any(AbortSignal) });
  expect(q('ha-repl-apply-db-hadb2').textContent).toContain('Log in first');
  expect(q('ha-repl-apply-hadb|hamaster').textContent).toContain('10/2/0/12/0');
  expect(q('ha-repl-apply-hadb|hamaster').textContent).toContain('applying · applylogdb registered');
  expect(q('ha-repl-copy')).toBeNull();
  await click('ha-repl-tab-copy');
  expect(q('ha-repl-apply')).toBeNull();
  expect(q('ha-repl-copy-db-hadb2').textContent).toContain('Log in first');
  expect(q('ha-repl-copy-hadb|hamaster').textContent).toContain('copylogdb registered');
  expect(q('ha-repl-copy-hadb|hamaster').textContent).toContain('active · SYNCHRONIZED');
  expect(q('ha-repl-copy-delay-hadb|hamaster').textContent).toBe('20 pages · after the next read');
  await act(async () => { await vi.advanceTimersByTimeAsync(10_100); });
  expect(mocks.all).toHaveBeenCalledTimes(2);
  expect(q('ha-repl-copy-delay-hadb|hamaster').textContent).toBe('20 pages · 10 s');
});

it('opens a pair for its -v values and raw output', async () => {
  mocks.all.mockResolvedValue(answer(100, 100, 0));
  await render();
  await click('ha-repl-tab-copy');
  await click('ha-repl-copy-toggle-hadb|hamaster');
  const detail = q('ha-repl-copy-detail-hadb|hamaster');
  expect(detail.textContent).toContain('Copied Active Info');
  expect(detail.textContent).not.toContain('Applied Info');
  expect(q('ha-repl-copy-toggle-hadb|hamaster').textContent).toBe('Hide');
  await click('ha-repl-raw-toggle');
  expect(q('ha-repl-raw').textContent).toContain('Applied Info. ...');
  // The apply tab keeps its own open pair (none); back on copy the pair is still open.
  await click('ha-repl-tab-apply');
  expect(q('ha-repl-apply-detail-hadb|hamaster')).toBeNull();
  await click('ha-repl-apply-toggle-hadb|hamaster');
  expect(q('ha-repl-apply-detail-hadb|hamaster').textContent).toContain('95|0');
  await click('ha-repl-tab-copy');
  expect(q('ha-repl-copy-detail-hadb|hamaster')).not.toBeNull();
  await click('ha-repl-copy-toggle-hadb|hamaster');
  expect(q('ha-repl-copy-detail-hadb|hamaster')).toBeNull();
});

it('shows one pair\'s details at a time', async () => {
  const a = answer(100, 100, 0);
  a.databases[0].peers.push({ ...a.databases[0].peers[0], node: 'harep' });
  mocks.all.mockResolvedValue(a);
  await render();
  await click('ha-repl-apply-toggle-hadb|hamaster');
  await click('ha-repl-apply-toggle-hadb|harep');
  expect(q('ha-repl-apply-detail-hadb|hamaster')).toBeNull();
  expect(q('ha-repl-apply-detail-hadb|harep').textContent).toContain('hadb · harep');
});

it('says applying is unknown, not "for reference", when CMS could not tell (applies null, no process)', async () => {
  const a = answer(100, 100, 0);
  Object.assign(a.databases[0].peers[0], { applies: null, node_state: null, applylogdb: null, copylogdb: null });
  a.databases[0].peers.push({ ...a.databases[0].peers[0], node: 'harep', applies: false, node_state: 'slave' });
  mocks.all.mockResolvedValue(a);
  await render();
  expect(q('ha-repl-apply-hadb|hamaster').textContent).toContain('unknown · applylogdb -');
  expect(q('ha-repl-apply-hadb|hamaster').textContent).not.toContain('for reference');
  expect(q('ha-repl-apply-hadb|harep').textContent).toContain('for reference');
  await click('ha-repl-tab-copy');
  expect(q('ha-repl-copy-hadb|hamaster').textContent).toContain('copylogdb -');
});

it('reads nothing while the dashboard is not in view or no database is logged in to, and hides on a host with no HA database', async () => {
  await render({ isTabActive: false });
  expect(mocks.all).not.toHaveBeenCalled();
  await render({ loggedIn: [] });
  expect(mocks.all).not.toHaveBeenCalled();
  expect(q('ha-repl-apply-db-hadb').textContent).toContain('Log in first');
  await render({ haDbs: [] });
  expect(q('ha-replication')).toBeNull();
});

it('names the first error at once in the result', async () => {
  const a = answer(100, 100, 0);
  a.databases[0].peers[0].result = 'partial';
  a.databases[0].peers[0].errors = [{ section: 'active', code: 'peer_server_down', message: 'Failed to connect' }];
  mocks.all.mockResolvedValue(a);
  await render();
  expect(q('ha-repl-apply-result-hadb|hamaster').textContent).toBe("partial (1)Cannot reach the peer's database server");
  await click('ha-repl-tab-copy');
  expect(q('ha-repl-copy-result-hadb|hamaster').textContent).toBe("partial (1)Cannot reach the peer's database server");
});

it('says a database CMS did not read is not an HA database of this host, and gives another reason as CMS wrote it', async () => {
  mocks.all.mockResolvedValue({
    collected_at: '100', elapsed_ms: 10, host: {},
    databases: [
      { dbname: 'hadb', server_state: null, peers: [], skipped: { reason: 'not_ha_db', message: 'not in ha_db_list' } },
      { dbname: 'hadb2', server_state: null, peers: [], skipped: { reason: 'other', message: 'some reason' } },
    ],
    not_logged_in: [],
  });
  await render({ loggedIn: ['h1:hadb', 'h1:hadb2'] });
  expect(q('ha-repl-apply-db-hadb').textContent).toBe('hadbNot an HA database of this host: not read');
  expect(q('ha-repl-apply-db-hadb2').textContent).toBe('hadb2Not read: some reason');
  await click('ha-repl-tab-copy');
  expect(q('ha-repl-copy-db-hadb').textContent).toBe('hadbNot an HA database of this host: not read');
});

it('ends the reading still waiting when the databases change, and does not show its late answer over the new one', async () => {
  // The first reading waits; the second (another database logged in) answers at once.
  let lateAnswer;
  let firstSignal;
  mocks.all
    .mockImplementationOnce((_h, _ask, { signal }) => { firstSignal = signal; return new Promise((resolve) => { lateAnswer = resolve; }); })
    .mockResolvedValueOnce(answer(200, 300, 7));
  await render();
  await click('ha-repl-tab-copy');
  expect(firstSignal.aborted).toBe(false);
  await render({ loggedIn: ['h1:hadb', 'h1:hadb2'] });
  expect(firstSignal.aborted).toBe(true);
  expect(mocks.all).toHaveBeenLastCalledWith('h1', { dbNames: ['hadb', 'hadb2'], includeReplicaPeers: false }, { signal: expect.any(AbortSignal) });
  expect(q('ha-repl-copy-delay-hadb|hamaster').textContent).toContain('7 pages');
  // The first reading's answer comes late: not shown.
  await act(async () => lateAnswer(answer(100, 111, 99)));
  expect(q('ha-repl-copy-delay-hadb|hamaster').textContent).toContain('7 pages');
  expect(q('ha-repl-copy-delay-hadb|hamaster').textContent).not.toContain('99 pages');
});

it('ends the reading still waiting when the section closes', async () => {
  let firstSignal;
  mocks.all.mockImplementationOnce((_h, _ask, { signal }) => { firstSignal = signal; return new Promise(() => undefined); });
  await render();
  await act(async () => root.unmount());
  expect(firstSignal.aborted).toBe(true);
  root = createRoot(container);
});

it('shows a database logged in to since the last answer as being read, not as having no peer', async () => {
  // The first answer is for hadb only; the reading with hadb2 as well waits (a peer slow to answer).
  mocks.all.mockResolvedValueOnce(answer(100, 100, 0)).mockImplementationOnce(() => new Promise(() => undefined));
  await render();
  await render({ loggedIn: ['h1:hadb', 'h1:hadb2'] });
  expect(q('ha-repl-apply-db-hadb2').textContent).toBe('hadb2Reading...');
  expect(q('ha-repl-apply-hadb|hamaster').textContent).toContain('10/2/0/12/0');
});

it('says "log in first" for a database the server found not logged in to', async () => {
  const a = answer(100, 100, 0);
  a.not_logged_in = ['hadb2'];
  mocks.all.mockResolvedValue(a);
  await render({ loggedIn: ['h1:hadb', 'h1:hadb2'] });
  expect(q('ha-repl-apply-db-hadb2').textContent).toContain('Log in first');
});

it('drops "reading", the host line and the master note when every database is logged out during a reading', async () => {
  const a = answer(100, 100, 0);
  a.host.current_node_state = 'master';
  // The first answer comes; the next reading waits when every database is logged out.
  mocks.all.mockResolvedValueOnce(a).mockImplementationOnce(() => new Promise(() => undefined));
  await render();
  expect(q('ha-repl-master-note')).not.toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_100); });
  expect(mocks.all).toHaveBeenCalledTimes(2);
  expect(q('ha-repl-reading')).not.toBeNull();
  await render({ loggedIn: [] });
  expect(q('ha-repl-reading')).toBeNull();
  expect(q('ha-repl-host')).toBeNull();
  expect(q('ha-repl-master-note')).toBeNull();
  expect(q('ha-repl-apply-db-hadb').textContent).toContain('Log in first');
  expect(q('ha-repl-apply-hadb|hamaster')).toBeNull();
});

it('drops "reading" when the dashboard goes out of view during a reading', async () => {
  mocks.all.mockImplementationOnce(() => new Promise(() => undefined));
  await render();
  expect(q('ha-repl-reading')).not.toBeNull();
  await render({ isTabActive: false });
  expect(q('ha-repl-reading')).toBeNull();
});

it('closes the open details of a database logged out, before the next answer', async () => {
  mocks.all.mockResolvedValueOnce(answer(100, 100, 0)).mockImplementationOnce(() => new Promise(() => undefined));
  await render({ loggedIn: ['h1:hadb', 'h1:hadb2'] });
  await click('ha-repl-apply-toggle-hadb|hamaster');
  expect(q('ha-repl-apply-detail-hadb|hamaster')).not.toBeNull();
  await render({ loggedIn: ['h1:hadb2'] });
  expect(q('ha-repl-apply-detail-hadb|hamaster')).toBeNull();
});

it('shows no delay for a pair with no page count', async () => {
  const a = answer(100, 100, 0);
  const peer = a.databases[0].peers[0];
  Object.assign(peer, { result: 'not_run', applied: null, copy_delay: null, apply_delay: null });
  mocks.all.mockResolvedValue(a);
  await render();
  expect(q('ha-repl-apply-delay-hadb|hamaster').textContent).toBe('-');
  await click('ha-repl-tab-copy');
  expect(q('ha-repl-copy-delay-hadb|hamaster').textContent).toBe('-');
});

it('paused, reads on opening and on a refresh the user asks for, and not by itself', async () => {
  mocks.all.mockResolvedValue(answer(100, 100, 0));
  await render({ intervalSec: 0 });
  expect(mocks.all).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(mocks.all).toHaveBeenCalledTimes(1);
  await render({ intervalSec: 0, refreshKey: 1 });
  expect(mocks.all).toHaveBeenCalledTimes(2);
});

it('reads again on a refresh the user asks for while reading at an interval', async () => {
  mocks.all.mockResolvedValue(answer(100, 100, 0));
  await render();
  expect(mocks.all).toHaveBeenCalledTimes(1);
  await render({ refreshKey: 1 });
  expect(mocks.all).toHaveBeenCalledTimes(2);
});

it('paused, still reads on opening in a hidden window, so no row is left being read', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  try {
    mocks.all.mockResolvedValue(answer(100, 100, 0));
    await render({ intervalSec: 0 });
    expect(mocks.all).toHaveBeenCalledTimes(1);
    expect(q('ha-repl-apply-hadb|hamaster').textContent).toContain('10/2/0/12/0');
  } finally {
    visibility.mockRestore();
  }
});

it('reads again once the reading under way ends on a refresh, not alongside it', async () => {
  let answerNow;
  mocks.all.mockImplementationOnce(() => new Promise((resolve) => { answerNow = resolve; })).mockResolvedValue(answer(110, 100, 0));
  await render({ intervalSec: 0 });
  await render({ intervalSec: 0, refreshKey: 1 });
  expect(mocks.all).toHaveBeenCalledTimes(1);
  await act(async () => answerNow(answer(100, 100, 0)));
  expect(mocks.all).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(mocks.all).toHaveBeenCalledTimes(2);
});

it('does not read alongside the reading started on coming into view when a refresh follows (a reconnect)', async () => {
  mocks.all.mockImplementation(() => new Promise(() => undefined));
  await render({ isTabActive: false });
  await render({ isTabActive: true });
  await render({ isTabActive: true, refreshKey: 1 });
  expect(mocks.all).toHaveBeenCalledTimes(1);
});
