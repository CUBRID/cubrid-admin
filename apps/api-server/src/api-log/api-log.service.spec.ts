import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ApiLogEntry } from '@api-interfaces';
import { ApiLogService, GROUP_WINDOW_MS, linesBackward, MAX_GROUPS, minFreeBytes, retentionDays, summarize } from './api-log.service';

const NOW = Date.parse('2026-11-26T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const entry = (over: Partial<ApiLogEntry> = {}): ApiLogEntry => ({
  at: new Date(NOW - HOUR).toISOString(),
  requestId: 'abcd1234',
  user: 'alice',
  action: 'database.start',
  category: 'database',
  method: 'POST',
  path: '/api/h1/database/start/demodb',
  hostUid: 'h1',
  target: 'demodb',
  status: 200,
  ok: true,
  durationMs: 12,
  ...over,
});

describe('ApiLogService', () => {
  let dir: string;
  const previous = { storage: process.env.STORAGE_PATH, retention: process.env.API_LOG_RETENTION_DAYS, minFree: process.env.API_LOG_MIN_FREE_MB };
  let repository: { loadUserById: jest.Mock };
  let desktop: boolean;
  const make = () => new ApiLogService({ isDesktopMode: () => desktop } as any, repository as any);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cwm-api-log-'));
    process.env.STORAGE_PATH = dir;
    delete process.env.API_LOG_RETENTION_DAYS;
    delete process.env.API_LOG_MIN_FREE_MB;
    desktop = false;
    repository = {
      loadUserById: jest.fn(async () => ({
        host_groups: { g: { hosts: { h1: { uid: 'h1', alias: 'prod-01' } } } },
      })),
    };
  });

  afterEach(async () => {
    for (const [key, value] of [['STORAGE_PATH', previous.storage], ['API_LOG_RETENTION_DAYS', previous.retention], ['API_LOG_MIN_FREE_MB', previous.minFree]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('writes one line per entry in a file per day, with the host name', async () => {
    const log = make();
    log.record(entry());
    log.record(entry({ at: new Date(NOW - 2 * DAY).toISOString() }));
    await log.flush();

    const files = (await fs.readdir(ApiLogService.dir())).sort();
    expect(files).toEqual(['2026-11-24.jsonl', '2026-11-26.jsonl']);
    const [line] = (await fs.readFile(path.join(ApiLogService.dir(), '2026-11-26.jsonl'), 'utf8')).trim().split('\n');
    expect(JSON.parse(line)).toMatchObject({ user: 'alice', host: 'prod-01', action: 'database.start' });
  });

  it('keeps writing when the host name cannot be read', async () => {
    repository.loadUserById.mockRejectedValue(new Error('gone'));
    const log = make();
    log.record(entry());
    await log.flush();
    const page = await log.query({}, NOW);
    expect(page.total).toBe(1);
    expect(page.entries[0].host).toBeUndefined();
  });

  it('records nothing in the desktop app', async () => {
    desktop = true;
    const log = make();
    log.record(entry());
    await log.flush();
    await expect(fs.readdir(ApiLogService.dir())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads the last 24 hours by default, newest first, a page at a time', async () => {
    const log = make();
    log.record(entry({ at: new Date(NOW - 30 * HOUR).toISOString(), requestId: 'old' }));
    for (let i = 3; i >= 1; i--) log.record(entry({ at: new Date(NOW - i * HOUR).toISOString(), requestId: `r${i}` }));
    await log.flush();

    const page = await log.query({ limit: 2 }, NOW);
    expect(page.total).toBe(3);
    expect(page.summary?.actions).toBe(3);
    expect(page.entries.map((e) => e.requestId)).toEqual(['r1', 'r2']);
    expect(page.nextCursor).toBeDefined();
    const next = await log.query({ limit: 2, cursor: page.nextCursor }, NOW);
    expect(next.entries.map((e) => e.requestId)).toEqual(['r3']);
    expect(next.nextCursor).toBeUndefined();
    // Only the newest page reads the whole range for the totals.
    expect(next.total).toBeUndefined();
    expect(next.summary).toBeUndefined();
  });

  it('pages back across day files, and a cursor still holds after new entries', async () => {
    const log = make();
    const days = [3, 2, 1, 0].map((d) => new Date(NOW - d * DAY - HOUR).toISOString());
    days.forEach((at, i) => log.record(entry({ at, requestId: `d${i}` })));
    await log.flush();

    const range = { from: new Date(NOW - 5 * DAY).toISOString(), limit: 1 };
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await log.query({ ...range, cursor }, NOW);
      seen.push(...page.entries.map((e) => e.requestId));
      if (seen.length === 1) {
        // Written after the first page: the next pages are not moved by it.
        log.record(entry({ at: new Date(NOW - 10 * 60_000).toISOString(), requestId: 'late' }));
        await log.flush();
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['d3', 'd2', 'd1', 'd0']);
  });

  it('starts from the newest page for a cursor outside the range or not one', async () => {
    const log = make();
    log.record(entry({ requestId: 'a' }));
    await log.flush();
    for (const cursor of ['nonsense', '2020-01-01:10', '2099-01-01:10']) {
      const page = await log.query({ cursor }, NOW);
      expect(page.entries.map((e) => e.requestId)).toEqual(['a']);
    }
  });

  it('filters by user, category, result and target', async () => {
    const log = make();
    log.record(entry());
    log.record(entry({ user: 'bob', action: 'auth.sign_in', category: 'auth', ok: false, status: 401, target: undefined, path: '/api/auth/login' }));
    log.record(entry({ user: 'carol', action: 'broker.stop', category: 'broker', target: 'query_editor' }));
    await log.flush();

    const ids = async (q: object) => (await log.query(q, NOW)).entries.map((e) => e.user);
    expect(await ids({ user: 'ALI' })).toEqual(['alice']);
    expect(await ids({ category: 'broker' })).toEqual(['carol']);
    expect(await ids({ result: 'failed' })).toEqual(['bob']);
    expect((await ids({ result: 'ok' })).sort()).toEqual(['alice', 'carol']);
    expect(await ids({ target: 'query' })).toEqual(['carol']);
    expect((await ids({ target: 'prod-01' })).sort()).toEqual(['alice', 'bob', 'carol']);
  });

  it('skips a line cut short by a crash', async () => {
    const log = make();
    log.record(entry());
    await log.flush();
    await fs.appendFile(path.join(ApiLogService.dir(), '2026-11-26.jsonl'), '{"at":"2026-11-26T1');
    expect((await log.query({}, NOW)).total).toBe(1);
  });

  describe('requests from clients not signed in', () => {
    const minute = Math.floor(NOW / GROUP_WINDOW_MS) * GROUP_WINDOW_MS;
    const stranger = (over: Partial<ApiLogEntry> = {}) =>
      entry({ user: undefined, hostUid: undefined, ip: '203.0.113.9', action: undefined, category: 'other', method: 'POST', path: '/api/x', status: 404, ok: false, ...over });

    it('counts them per address, route and status, one line a minute', async () => {
      const log = make();
      for (let i = 0; i < 500; i++) log.recordGrouped(stranger({ path: `/api/scan/${i}` }), '(no route)', minute + 1000);
      log.recordGrouped(stranger({ ip: '198.51.100.1' }), '(no route)', minute + 2000);
      log.recordGrouped(stranger({ status: 401 }), '/api/:hostUid/x', minute + 3000);
      // Not yet: the minute has not ended.
      log.flushGroups(minute + 30_000);
      await log.flush();
      await expect(fs.readdir(ApiLogService.dir())).rejects.toMatchObject({ code: 'ENOENT' });

      log.flushGroups(minute + GROUP_WINDOW_MS);
      await log.flush();
      const page = await log.query({}, NOW);
      expect(page.total).toBe(3);
      const scan = page.entries.find((e) => e.ip === '203.0.113.9' && e.status === 404);
      expect(scan).toMatchObject({ kind: 'group', count: 500, path: '/api/scan/0', at: new Date(minute).toISOString(), until: new Date(minute + GROUP_WINDOW_MS).toISOString() });
      expect(scan?.user).toBeUndefined();
      // A group counts as its requests in the totals.
      expect(page.summary).toMatchObject({ actions: 502, failed: 502 });
    });

    it('starts new groups in the next minute', async () => {
      const log = make();
      log.recordGrouped(stranger(), '/api/x', minute - GROUP_WINDOW_MS + 1000);
      log.recordGrouped(stranger(), '/api/x', minute + 1000);
      log.flushGroups(Infinity);
      await log.flush();
      expect((await log.query({}, NOW)).entries.map((e) => e.count)).toEqual([1, 1]);
    });

    it('counts past MAX_GROUPS in one group for the rest', async () => {
      const log = make();
      for (let i = 0; i < MAX_GROUPS + 50; i++) log.recordGrouped(stranger({ ip: `10.0.${i >> 8}.${i & 255}` }), '/api/x', minute + 1000);
      log.flushGroups(Infinity);
      await log.flush();
      const page = await log.query({ limit: 1000 }, NOW);
      expect(page.total).toBe(MAX_GROUPS + 1);
      expect(page.entries.find((e) => e.path === '*')).toMatchObject({ count: 50, method: '*' });
      expect(page.entries.find((e) => e.path === '*')?.ip).toBeUndefined();
    });
  });

  describe('when the disk is low', () => {
    it('stops writing, then writes one gap line with what was lost', async () => {
      // More free space than any test machine has.
      process.env.API_LOG_MIN_FREE_MB = '1048576';
      const log = make();
      log.record(entry({ requestId: 'lost1', at: new Date(NOW - 3 * HOUR).toISOString() }));
      log.record(entry({ requestId: 'lost2', at: new Date(NOW - 2 * HOUR).toISOString(), count: 4 }));
      await log.flush();
      await expect(fs.readdir(ApiLogService.dir())).resolves.toEqual([]);

      process.env.API_LOG_MIN_FREE_MB = '0';
      log.record(entry({ requestId: 'kept' }));
      await log.flush();
      const page = await log.query({}, NOW);
      expect(page.entries.map((e) => e.requestId)).toEqual(['kept', '-']);
      expect(page.entries[1]).toMatchObject({
        kind: 'gap', count: 5, action: 'system.log_gap', ok: false,
        at: new Date(NOW - 3 * HOUR).toISOString(), until: new Date(NOW - HOUR).toISOString(),
      });
      // Shown with every filter but a user's, and not counted as actions.
      expect((await log.query({ category: 'database', result: 'ok' }, NOW)).entries).toHaveLength(2);
      expect((await log.query({ user: 'alice' }, NOW)).entries).toHaveLength(1);
      expect(page.summary?.actions).toBe(1);
    });

    it('shows a gap in a range it overlaps, also one it began before', async () => {
      process.env.API_LOG_MIN_FREE_MB = '1048576';
      const log = make();
      log.record(entry({ at: new Date(NOW - 25 * HOUR).toISOString() }));
      await log.flush();
      process.env.API_LOG_MIN_FREE_MB = '0';
      log.record(entry({ requestId: 'kept' }));
      await log.flush();

      // Written in the file of the day it ended.
      await expect(fs.readdir(ApiLogService.dir())).resolves.toEqual(['2026-11-26.jsonl']);
      expect((await log.query({}, NOW)).entries.map((e) => e.kind ?? e.requestId)).toEqual(['kept', 'gap']);
      const before = await log.query({ from: new Date(NOW - 30 * HOUR).toISOString(), to: new Date(NOW - 26 * HOUR).toISOString() }, NOW);
      expect(before.entries).toEqual([]);
    });

    it('still deletes old files when a new day starts', async () => {
      process.env.API_LOG_MIN_FREE_MB = '1048576';
      process.env.API_LOG_RETENTION_DAYS = '7';
      const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
      try {
        const log = make();
        log.record(entry());
        await log.flush();
        const old = path.join(ApiLogService.dir(), '2026-11-19.jsonl');
        await fs.writeFile(old, '');

        now.mockReturnValue(NOW + DAY);
        log.record(entry({ at: new Date(NOW + DAY).toISOString() }));
        await log.flush();
        await expect(fs.readdir(ApiLogService.dir())).resolves.toEqual([]);
      } finally {
        now.mockRestore();
      }
    });

    it.each([[undefined, 512], ['0', 0], ['2048', 2048], ['-1', 512], ['abc', 512]])('reads API_LOG_MIN_FREE_MB=%s as %d MiB', (value, mb) => {
      if (value === undefined) delete process.env.API_LOG_MIN_FREE_MB;
      else process.env.API_LOG_MIN_FREE_MB = value;
      expect(minFreeBytes()).toBe(mb * 1024 * 1024);
    });
  });

  describe('linesBackward', () => {
    it('reads lines from the end, past chunk ends and multi-byte characters', async () => {
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, 'lines.txt');
      const lines = ['first', 'ü'.repeat(70_000), '', 'third 한국', 'last'];
      await fs.writeFile(file, lines.join('\n') + '\n');
      const read: { line: string; start: number }[] = [];
      for await (const l of linesBackward(file)) read.push(l);
      expect(read.map((l) => l.line)).toEqual(['last', 'third 한국', 'ü'.repeat(70_000), 'first']);

      // From a line's start offset, the lines before it.
      const before: string[] = [];
      for await (const l of linesBackward(file, read[1].start)) before.push(l.line);
      expect(before).toEqual(['ü'.repeat(70_000), 'first']);
    });

    it('reads nothing for a missing file', async () => {
      const read = [];
      for await (const l of linesBackward(path.join(dir, 'none.jsonl'))) read.push(l);
      expect(read).toEqual([]);
    });
  });

  it('deletes day files past the retention period', async () => {
    process.env.API_LOG_RETENTION_DAYS = '7';
    await fs.mkdir(ApiLogService.dir(), { recursive: true });
    for (const day of ['2026-11-10', '2026-11-19', '2026-11-25']) {
      await fs.writeFile(path.join(ApiLogService.dir(), `${day}.jsonl`), '');
    }
    await fs.writeFile(path.join(ApiLogService.dir(), 'notes.txt'), '');
    await make().prune(NOW);
    expect((await fs.readdir(ApiLogService.dir())).sort()).toEqual(['2026-11-19.jsonl', '2026-11-25.jsonl', 'notes.txt']);
  });

  it.each([['0', 90], ['abc', 90], ['30', 30], ['4000', 90]])('reads API_LOG_RETENTION_DAYS=%s as %d', (value, days) => {
    process.env.API_LOG_RETENTION_DAYS = value;
    expect(retentionDays()).toBe(days);
  });
});

describe('summarize', () => {
  it('counts actions, failures, failed sign-ins and active users, by hour', () => {
    const from = NOW - DAY;
    const s = summarize(
      [
        entry({ at: new Date(NOW - 90 * 60_000).toISOString() }),
        entry({ at: new Date(NOW - 80 * 60_000).toISOString(), user: 'bob', ok: false, action: 'auth.sign_in' }),
        entry({ at: new Date(NOW - 10 * 60_000).toISOString(), user: 'carol', ok: false }),
      ],
      from,
      NOW
    );
    expect(s).toMatchObject({ actions: 3, failed: 2, failedSignIns: 1, activeUsers: 1, bucket: 'hour' });
    expect(s.buckets).toHaveLength(25);
    const nonEmpty = s.buckets.filter((b) => b.ok || b.failed);
    expect(nonEmpty).toEqual([
      { start: '2026-11-26T10:00:00.000Z', ok: 1, failed: 1 },
      { start: '2026-11-26T11:00:00.000Z', ok: 0, failed: 1 },
    ]);
  });

  it("uses day buckets past two days, starting at the viewer's midnight", () => {
    // UTC+9: getTimezoneOffset() is -540.
    const s = summarize([entry({ at: '2026-11-25T16:00:00.000Z' })], NOW - 7 * DAY, NOW, -540);
    expect(s.bucket).toBe('day');
    // 16:00 UTC on the 25th is 01:00 on the 26th in UTC+9: that day starts at 15:00 UTC on the 25th.
    expect(s.buckets.find((b) => b.ok)?.start).toBe('2026-11-25T15:00:00.000Z');
  });
});
