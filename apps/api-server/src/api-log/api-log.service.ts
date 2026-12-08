import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createReadStream } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { createInterface } from 'readline';
import { ApiLogBucket, ApiLogEntry, ApiLogPage, ApiLogQuery, ApiLogSummary } from '@api-interfaces';
import { ConfigService } from '@config/config.service';
import { getHost } from '@host/host-group.util';
import { UserRepositoryService } from '@repository';
import { getStoragePath } from '@util';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_MIN_FREE_MB = 512;
/** Longest range one query reads. */
export const MAX_RANGE_DAYS = 92;
export const MAX_PAGE = 5000;
const HOST_NAME_TTL_MS = 60_000;
const FILE_NAME = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const CURSOR = /^(\d{4}-\d{2}-\d{2}):(\d{1,15})$/;
/** Refused requests from clients not signed in are counted over this long, one line per group. */
export const GROUP_WINDOW_MS = MINUTE_MS;
/** Groups in one window; past it, the rest are counted in one group. */
export const MAX_GROUPS = 200;
const GROUP_FLUSH_EVERY_MS = 10_000;
const SPACE_CHECK_EVERY_MS = MINUTE_MS;
const READ_CHUNK = 64 * 1024;
const NEWLINE = 0x0a;

/** API_LOG_RETENTION_DAYS (1–3650), else 90. */
export function retentionDays(): number {
  const days = Number(process.env.API_LOG_RETENTION_DAYS);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : DEFAULT_RETENTION_DAYS;
}

/** API_LOG_MIN_FREE_MB (0–1048576; 0 turns the check off), else 512. */
export function minFreeBytes(): number {
  const raw = process.env.API_LOG_MIN_FREE_MB;
  const mb = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return (Number.isInteger(mb) && mb >= 0 && mb <= 1048576 ? mb : DEFAULT_MIN_FREE_MB) * 1024 * 1024;
}

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

type Group = ApiLogEntry & { count: number };

/**
 * The API log store: one JSON line per action, a file per UTC day in
 * storage/admin/api-log/, files older than API_LOG_RETENTION_DAYS deleted.
 * Writes never fail or slow the request that made them: they are queued
 * and a failure is only logged. Plain JSON, not encrypted: it holds no
 * passwords or request bodies, only who did what to which host.
 *
 * Anyone can send a request, so what a client that is not signed in does
 * is counted per client, route and status for a minute and written as one
 * line (recordGrouped): an attack stays on record, in bounded space. When
 * free disk space falls below API_LOG_MIN_FREE_MB, nothing is written until
 * it is back; then one `gap` line says how long and how many were lost.
 */
@Injectable()
export class ApiLogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApiLogService.name);
  private queue: Promise<void> = Promise.resolve();
  private lastDay?: string;
  private prunedDay?: string;
  private readonly hostNames = new Map<string, { at: number; name?: string }>();
  private groups = new Map<string, Group>();
  private groupWindow?: number;
  private groupTimer?: NodeJS.Timeout;
  private space = { checkedAt: -Infinity, low: false };
  private gap?: { at: string; count: number };

  constructor(
    private readonly config: ConfigService,
    private readonly repository: UserRepositoryService
  ) {}

  static dir(): string {
    return path.join(getStoragePath(), 'admin', 'api-log');
  }

  /** The desktop app has one user and no User Administration to read this. */
  get enabled(): boolean {
    return !this.config.isDesktopMode();
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) return;
    await this.pruneDaily();
    this.groupTimer = setInterval(() => this.flushGroups(), GROUP_FLUSH_EVERY_MS);
    this.groupTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.groupTimer) clearInterval(this.groupTimer);
    this.flushGroups(Infinity);
    if (this.gap) this.queue = this.queue.then(() => this.endGap()).catch(() => undefined);
    await this.flush();
  }

  record(entry: ApiLogEntry): void {
    if (!this.enabled) return;
    this.queue = this.queue
      .then(() => this.write(entry))
      .catch((err) => this.logger.warn(`Could not write the API log: ${String(err)}`));
  }

  /**
   * A request from a client that is not signed in: counted with the others
   * from the same address to the same `route` (its pattern, so a scan of
   * made-up paths is one group) with the same status in this minute.
   */
  recordGrouped(entry: ApiLogEntry, route: string = entry.path, now = Date.now()): void {
    if (!this.enabled) return;
    const window = Math.floor(now / GROUP_WINDOW_MS) * GROUP_WINDOW_MS;
    if (this.groupWindow !== undefined && window !== this.groupWindow) this.flushGroups(Infinity);
    this.groupWindow = window;

    let key = [entry.ip ?? '', entry.method, route, entry.status].join('\n');
    let group = this.groups.get(key);
    if (!group && this.groups.size >= MAX_GROUPS) {
      // Past the cap (many addresses or routes at once): one group for the rest.
      key = '*';
      group = this.groups.get(key);
      entry = { ...entry, ip: undefined, method: '*', path: '*', action: undefined, category: 'other', target: undefined, errorCode: undefined, error: undefined };
    }
    if (group) {
      group.count++;
      group.durationMs = Math.max(group.durationMs, entry.durationMs);
      return;
    }
    const { user: _user, hostUid: _hostUid, host: _host, ...rest } = entry;
    this.groups.set(key, {
      ...rest,
      at: new Date(window).toISOString(),
      until: new Date(window + GROUP_WINDOW_MS).toISOString(),
      kind: 'group',
      count: 1,
    });
  }

  /** Writes the groups of a minute that has ended (all of them with `now` = Infinity). */
  flushGroups(now = Date.now()): void {
    if (this.groupWindow === undefined || this.groupWindow + GROUP_WINDOW_MS > now) return;
    const groups = [...this.groups.values()];
    this.groups = new Map();
    this.groupWindow = undefined;
    if (groups.length === 0) return;
    // One console line a minute, in place of one per request (those are at debug level).
    const requests = groups.reduce((n, g) => n + g.count, 0);
    const top = groups.reduce((a, b) => (b.count > a.count ? b : a));
    this.logger.warn(
      `Not signed in, ${top.at.slice(11, 16)} UTC: ${requests} requests in ${groups.length} groups, most ${top.count}× ${top.method} ${top.path} ${top.status} from ${top.ip ?? 'other addresses'}`
    );
    for (const group of groups) this.record(group);
  }

  /** For tests and shutdown: resolves once every queued entry is written. */
  flush(): Promise<void> {
    return this.queue;
  }

  private async write(entry: ApiLogEntry): Promise<void> {
    // Before the space check: old files deleted may be the room it needs.
    await this.pruneDaily();
    if (!(await this.hasRoom())) {
      if (!this.gap) {
        this.gap = { at: entry.at, count: 0 };
        this.logger.warn(
          `Free disk space is below API_LOG_MIN_FREE_MB (${Math.round(minFreeBytes() / 1048576)} MiB): the API log stops until there is room again.`
        );
      }
      this.gap.count += entry.count ?? 1;
      return;
    }
    if (this.gap) await this.endGap(entry.at);
    await this.append(entry);
  }

  /** The `gap` line for the time the log was stopped: from the first entry lost to `until`. */
  private async endGap(until = new Date().toISOString()): Promise<void> {
    const gap = this.gap;
    if (!gap) return;
    this.gap = undefined;
    this.logger.warn(`The API log is written again. ${gap.count} requests from ${gap.at} to ${until} were not.`);
    await this.append({
      at: gap.at,
      until,
      kind: 'gap',
      count: gap.count,
      requestId: '-',
      action: 'system.log_gap',
      category: 'other',
      method: '-',
      path: '-',
      status: 507,
      ok: false,
      durationMs: 0,
      errorCode: 'LOW_DISK_SPACE',
    });
  }

  private async append(entry: ApiLogEntry): Promise<void> {
    if (entry.hostUid && entry.user && !entry.host) {
      entry.host = await this.hostName(entry.user, entry.hostUid);
    }
    // A gap goes in the file of the day it ended, where it was written, so a
    // range that holds its end finds it, also when it began days before.
    const day = dayOf(Date.parse(entry.kind === 'gap' && entry.until ? entry.until : entry.at));
    const dir = ApiLogService.dir();
    if (day !== this.lastDay) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      this.lastDay = day;
    }
    await fs.appendFile(path.join(dir, `${day}.jsonl`), JSON.stringify(entry) + '\n', { mode: 0o600 });
  }

  /** Whether free space is above API_LOG_MIN_FREE_MB; asked of the file system once a minute. */
  private async hasRoom(now = Date.now()): Promise<boolean> {
    const min = minFreeBytes();
    if (min === 0) return true;
    if (now - this.space.checkedAt >= SPACE_CHECK_EVERY_MS) {
      this.space.checkedAt = now;
      try {
        const dir = ApiLogService.dir();
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        const stats = await fs.statfs(dir);
        this.space.low = Number(stats.bavail) * Number(stats.bsize) < min;
      } catch {
        // A file system that cannot say: write, as before this check.
        this.space.low = false;
      }
    }
    return !this.space.low;
  }

  private async hostName(userId: string, hostUid: string): Promise<string | undefined> {
    const key = `${userId}\n${hostUid}`;
    const cached = this.hostNames.get(key);
    if (cached && Date.now() - cached.at < HOST_NAME_TTL_MS) return cached.name;
    let name: string | undefined;
    try {
      name = getHost(await this.repository.loadUserById(userId), hostUid)?.alias;
    } catch {
      name = undefined;
    }
    this.hostNames.set(key, { at: Date.now(), name });
    return name;
  }

  /** prune() once a day, whether or not there is room to write. */
  private async pruneDaily(now = Date.now()): Promise<void> {
    const today = dayOf(now);
    if (today === this.prunedDay) return;
    this.prunedDay = today;
    try {
      await this.prune(now);
    } catch (err: unknown) {
      this.logger.warn(`Could not delete old API log files: ${String(err)}`);
    }
    // What was deleted may be room again.
    this.space.checkedAt = -Infinity;
  }

  /** Deletes day files older than the retention period. */
  async prune(now = Date.now()): Promise<void> {
    const oldest = dayOf(now - retentionDays() * DAY_MS);
    let names: string[];
    try {
      names = await fs.readdir(ApiLogService.dir());
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw err;
    }
    for (const name of names) {
      const day = FILE_NAME.exec(name)?.[1];
      if (day && day < oldest) {
        await fs.rm(path.join(ApiLogService.dir(), name), { force: true });
      }
    }
  }

  /**
   * A page of the entries the filters match, newest first (in the order they
   * were written), read back from the end of the newest day file only as far
   * as the page needs. `cursor` continues from the page before. The newest
   * page (no cursor) also has the total and the summary, which read the whole
   * range a line at a time, keeping only counts. `tzOffsetMinutes`
   * (Date#getTimezoneOffset in the browser) puts day buckets on the viewer's
   * own midnight.
   */
  async query(q: ApiLogQuery & { tzOffsetMinutes?: number }, now = Date.now()): Promise<ApiLogPage> {
    const to = Math.min(validTime(q.to) ?? now, now);
    let from = validTime(q.from) ?? to - DAY_MS;
    from = Math.max(from, to - MAX_RANGE_DAYS * DAY_MS);
    const limit = Math.min(Math.max(Math.trunc(Number(q.limit) || 50), 1), MAX_PAGE);
    const matches = matcher(q, from, to);

    const page: ApiLogPage = { entries: [] };
    const cursor = parseCursor(q.cursor, from, to);
    let last: { day: string; start: number } | undefined;
    pages: for (let day = cursor?.day ?? dayOf(to); day >= dayOf(from); day = dayOf(Date.parse(day) - DAY_MS)) {
      for await (const { line, start } of linesBackward(dayFile(day), day === cursor?.day ? cursor.end : undefined)) {
        const entry = parse(line);
        if (!entry || !matches(entry)) continue;
        if (last && page.entries.length === limit) {
          // One more matches: there is a next page, starting before the last one shown.
          page.nextCursor = `${last.day}:${last.start}`;
          break pages;
        }
        page.entries.push(entry);
        last = { day, start };
      }
    }

    if (!cursor) {
      const summary = new Summary(from, to, Number(q.tzOffsetMinutes) || 0);
      let total = 0;
      for (let day = dayOf(from); day <= dayOf(to); day = dayOf(Date.parse(day) + DAY_MS)) {
        for await (const line of linesForward(dayFile(day))) {
          const entry = parse(line);
          if (!entry || !matches(entry)) continue;
          total++;
          summary.add(entry);
        }
      }
      page.total = total;
      page.summary = summary.result();
    }
    return page;
  }
}

const dayFile = (day: string) => path.join(ApiLogService.dir(), `${day}.jsonl`);

function parse(line: string): ApiLogEntry | undefined {
  if (!line) return undefined;
  try {
    const entry = JSON.parse(line) as ApiLogEntry;
    return typeof entry?.at === 'string' ? entry : undefined;
  } catch {
    // A line cut short by a crash mid-write; the rest of the file is fine.
    return undefined;
  }
}

function matcher(q: ApiLogQuery, from: number, to: number): (entry: ApiLogEntry) => boolean {
  const user = q.user?.trim().toLowerCase();
  const target = q.target?.trim().toLowerCase();
  return (entry) => {
    const at = Date.parse(entry.at);
    // A gap is missing from every filtered view, so it shows in all but one for a
    // user: in every range it overlaps, also one it began before.
    if (entry.kind === 'gap') return !user && at <= to && Date.parse(entry.until ?? entry.at) >= from;
    if (!(at >= from && at <= to)) return false;
    if (user && !(entry.user ?? '').toLowerCase().includes(user)) return false;
    if (q.category && entry.category !== q.category) return false;
    if (q.result === 'ok' && !entry.ok) return false;
    if (q.result === 'failed' && entry.ok) return false;
    if (target && ![entry.host, entry.target, entry.path].some((v) => v?.toLowerCase().includes(target))) return false;
    return true;
  };
}

/** `day:byteOffset`, within the range; else none (the newest page). */
function parseCursor(cursor: string | undefined, from: number, to: number): { day: string; end: number } | undefined {
  const m = cursor ? CURSOR.exec(cursor) : null;
  if (!m || m[1] > dayOf(to) || m[1] < dayOf(from) || !Number.isFinite(Date.parse(m[1]))) return undefined;
  return { day: m[1], end: Number(m[2]) };
}

/**
 * The lines of a file from its end back, each with the byte offset it starts
 * at, beginning with the line that ends before `end`. Split on the newline
 * byte, which is never part of a longer UTF-8 character. None for a missing file.
 */
export async function* linesBackward(file: string, end?: number): AsyncGenerator<{ line: string; start: number }> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, 'r');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw err;
  }
  try {
    const size = (await handle.stat()).size;
    let pos = Math.min(end ?? size, size);
    const chunk = Buffer.alloc(READ_CHUNK);
    // The bytes from `pos` up to the end of the line being read back.
    let rest = Buffer.alloc(0);
    while (pos > 0) {
      const n = Math.min(READ_CHUNK, pos);
      pos -= n;
      await handle.read(chunk, 0, n, pos);
      const buf = Buffer.concat([chunk.subarray(0, n), rest]);
      let lineEnd = buf.length;
      for (let nl = buf.lastIndexOf(NEWLINE, lineEnd - 1); nl >= 0; nl = lineEnd > 0 ? buf.lastIndexOf(NEWLINE, lineEnd - 1) : -1) {
        if (nl + 1 < lineEnd) yield { line: buf.toString('utf8', nl + 1, lineEnd), start: pos + nl + 1 };
        lineEnd = nl;
      }
      rest = buf.subarray(0, lineEnd);
    }
    if (rest.length) yield { line: rest.toString('utf8'), start: 0 };
  } finally {
    await handle.close();
  }
}

/** The lines of a file, first to last, one at a time. None for a missing file. */
async function* linesForward(file: string): AsyncGenerator<string> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  try {
    await new Promise<void>((resolve, reject) => {
      stream.once('open', () => resolve());
      stream.once('error', reject);
    });
  } catch (err: unknown) {
    stream.destroy();
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw err;
  }
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) yield line;
  } finally {
    lines.close();
    stream.destroy();
  }
}

function validTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

/**
 * Totals and chart buckets over entries added one at a time: hour buckets
 * up to two days, day buckets beyond. A group counts as its requests; a
 * gap is not counted.
 */
class Summary {
  private readonly bucket: ApiLogSummary['bucket'];
  private readonly floor: (t: number) => number;
  private readonly buckets = new Map<number, ApiLogBucket>();
  private actions = 0;
  private failed = 0;
  private failedSignIns = 0;
  private readonly users = new Set<string>();

  constructor(from: number, to: number, tzOffsetMinutes: number) {
    this.bucket = to - from <= 2 * DAY_MS ? 'hour' : 'day';
    const shift = -tzOffsetMinutes * 60_000;
    const size = this.bucket === 'hour' ? HOUR_MS : DAY_MS;
    // Day buckets start at the viewer's midnight: floor in local time, then back to UTC.
    this.floor = (t: number) => Math.floor((t + shift) / size) * size - shift;
    for (let start = this.floor(from); start <= to; start += size) {
      this.buckets.set(start, { start: new Date(start).toISOString(), ok: 0, failed: 0 });
    }
  }

  add(e: ApiLogEntry): void {
    if (e.kind === 'gap') return;
    const n = e.count ?? 1;
    this.actions += n;
    if (!e.ok) this.failed += n;
    if (!e.ok && e.action === 'auth.sign_in') this.failedSignIns += n;
    if (e.user && e.ok) this.users.add(e.user);
    const b = this.buckets.get(this.floor(Date.parse(e.at)));
    if (b && e.ok) b.ok += n;
    else if (b) b.failed += n;
  }

  result(): ApiLogSummary {
    return {
      actions: this.actions,
      failed: this.failed,
      failedSignIns: this.failedSignIns,
      activeUsers: this.users.size,
      bucket: this.bucket,
      buckets: [...this.buckets.values()],
    };
  }
}

export function summarize(entries: ApiLogEntry[], from: number, to: number, tzOffsetMinutes = 0): ApiLogSummary {
  const summary = new Summary(from, to, tzOffsetMinutes);
  for (const e of entries) summary.add(e);
  return summary.result();
}
