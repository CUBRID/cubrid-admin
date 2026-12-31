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
  // The last change of each registry file still to end: a change reads the file and writes it back, so changes of one
  // file run one after another (two at once would each write what it read, and one would be lost).
  private readonly changing = new Map<string, Promise<unknown>>();

  private file(userId: string, hostUid: string): string {
    const user = createHash('sha256').update(userId).digest('hex');
    return path.join(getStoragePath(), 'ha-poc-jobs', user, `${encodeURIComponent(hostUid)}.json`);
  }

  async list(userId: string, hostUid: string): Promise<HaJobRecord[]> {
    try {
      const raw = await fs.readFile(this.file(userId, hostUid), 'utf8');
      const records = JSON.parse(raw);
      return Array.isArray(records) ? records : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw err;
    }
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

  async add(userId: string, hostUid: string, record: HaJobRecord): Promise<void> {
    const file = this.file(userId, hostUid);
    return this.changeOf(file, async () => {
      const records = [record, ...(await this.list(userId, hostUid)).filter((r) => r.uuid !== record.uuid)].slice(0, KEEP);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await this.writeRecords(file, records);
    });
  }

  /** Marks a run CMS no longer has (no such job): kept in the list as such, no longer asked about. */
  async markGone(userId: string, hostUid: string, uuid: string): Promise<boolean> {
    const file = this.file(userId, hostUid);
    return this.changeOf(file, async () => {
      const records = await this.list(userId, hostUid);
      const record = records.find((r) => r.uuid === uuid);
      if (!record || record.gone) return false;
      record.gone = new Date().toISOString();
      await this.writeRecords(file, records);
      return true;
    });
  }
}
