import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getStoragePath } from '@util';

/** A node of a job as the registry keeps it: how to reach it, never its password. */
export interface HaJobNode {
  role?: 'slave' | 'replica';
  host: string;
  sshPort: number;
  osUser: string;
  hostKeyFingerprint: string;
  /** The address the run logged in to it at, when one was given. */
  ip?: string;
}

export interface HaJobRecord {
  uuid: string;
  action: string;
  startedAt: string;
  newNodes: HaJobNode[];
  existingNodes: HaJobNode[];
  /** When CMS answered it has no such job (its folder deleted, or another CMS now): not asked again. */
  gone?: string;
}

const KEEP = 20;

/** Which job a record is of: node add runs (the default) and HA restart runs are kept apart. */
export type HaJobKind = 'add-nodes' | 'restart';

/**
 * POC (HA node add): the runs started on each host, so that a run can be
 * found again after the browser closed (to watch it, or to undo an
 * interrupted one). CMS's status has no list of jobs and does not give the
 * nodes' logins back; this keeps the uuid and each node's address, port,
 * account and host key. Passwords are never written here: an undo asks them
 * again.
 */
@Injectable()
export class HaJobRegistry {
  // Each registry file as last read, by path: read again only when its time or size changed (recent() runs on
  // every status poll after this server restarted).
  private readonly read = new Map<string, { mtimeMs: number; size: number; records: unknown }>();
  // The last change of each registry file still to end: a change reads the file and writes it back, so changes of one
  // file run one after another (two at once would each write what it read, and one would be lost).
  private readonly changing = new Map<string, Promise<unknown>>();

  private file(userId: string, hostUid: string, kind: HaJobKind): string {
    const user = createHash('sha256').update(userId).digest('hex');
    const suffix = kind === 'add-nodes' ? '' : `.${kind}`;
    return path.join(getStoragePath(), 'ha-poc-jobs', user, `${encodeURIComponent(hostUid)}${suffix}.json`);
  }

  async list(userId: string, hostUid: string, kind: HaJobKind = 'add-nodes'): Promise<HaJobRecord[]> {
    try {
      const raw = await fs.readFile(this.file(userId, hostUid, kind), 'utf8');
      const records = JSON.parse(raw);
      return Array.isArray(records) ? records : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw err;
    }
  }

  /**
   * This user's runs on every host started since `sinceMs` (epoch ms), with the host and the kind of job
   * (a file named <host>.restart.json holds HA restart runs); not the runs CMS no longer has.
   */
  async recent(userId: string, sinceMs: number): Promise<{ hostUid: string; kind: HaJobKind; record: HaJobRecord }[]> {
    const dir = path.dirname(this.file(userId, 'x', 'add-nodes'));
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.forgetReadsIn(dir, new Set());
        return [];
      }
      throw err;
    }
    const found: { hostUid: string; kind: HaJobKind; record: HaJobRecord }[] = [];
    // A file of the settings apply runs (removed) is not read: its runs are not of any kind kept now.
    const files = names.filter((n) => n.endsWith('.json') && !n.endsWith('.apply-config.json'));
    this.forgetReadsIn(dir, new Set(files.map((name) => path.join(dir, name))));
    const contents = await Promise.all(files.map((name) => this.readRecords(path.join(dir, name))));
    for (const [i, name] of files.entries()) {
      const restart = name.endsWith('.restart.json');
      const hostUid = decodeURIComponent(name.slice(0, -(restart ? '.restart.json' : '.json').length));
      const records = contents[i];
      if (records === undefined) continue;
      for (const record of Array.isArray(records) ? records : []) {
        const started = Date.parse(record?.startedAt);
        if (typeof record?.uuid === 'string' && !record.gone && Number.isFinite(started) && started >= sinceMs) {
          found.push({ hostUid, kind: restart ? 'restart' : 'add-nodes', record });
        }
      }
    }
    return found;
  }

  /** Drops what was read of the files in `dir` that are no longer there (a host or user removed). */
  private forgetReadsIn(dir: string, present: Set<string>) {
    for (const file of [...this.read.keys()]) if (path.dirname(file) === dir && !present.has(file)) this.read.delete(file);
  }

  /** Runs `change` of `file` after the changes of it already asked for have ended. */
  private changeOf<T>(file: string, change: () => Promise<T>): Promise<T> {
    const run = (this.changing.get(file) ?? Promise.resolve()).then(change, change);
    const settled = run.catch(() => undefined);
    this.changing.set(file, settled);
    void settled.then(() => {
      if (this.changing.get(file) === settled) this.changing.delete(file);
    });
    return run;
  }

  /**
   * Writes a registry file whole or not at all: into a file beside it, then renamed over it, so a server stopped or
   * a disk filled in the middle of the write leaves the last whole file (and at most the file beside it).
   */
  private async writeRecords(file: string, records: HaJobRecord[]): Promise<void> {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /** A registry file's records (undefined when it cannot be read or parsed), from the last read while unchanged. */
  private async readRecords(file: string): Promise<unknown> {
    try {
      const stat = await fs.stat(file);
      const last = this.read.get(file);
      if (last && last.mtimeMs === stat.mtimeMs && last.size === stat.size) return last.records;
      const records: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      this.read.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, records });
      return records;
    } catch {
      this.read.delete(file);
      return undefined;
    }
  }

  async add(userId: string, hostUid: string, record: HaJobRecord, kind: HaJobKind = 'add-nodes'): Promise<void> {
    const file = this.file(userId, hostUid, kind);
    return this.changeOf(file, async () => {
      const records = [record, ...(await this.list(userId, hostUid, kind)).filter((r) => r.uuid !== record.uuid)].slice(0, KEEP);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await this.writeRecords(file, records);
    });
  }

  /** Marks a run CMS no longer has (no such job): kept in the list as such, no longer asked about. */
  async markGone(userId: string, hostUid: string, uuid: string, kind: HaJobKind = 'add-nodes'): Promise<boolean> {
    const file = this.file(userId, hostUid, kind);
    return this.changeOf(file, async () => {
      const records = await this.list(userId, hostUid, kind);
      const record = records.find((r) => r.uuid === uuid);
      if (!record || record.gone) return false;
      record.gone = new Date().toISOString();
      await this.writeRecords(file, records);
      return true;
    });
  }
}
