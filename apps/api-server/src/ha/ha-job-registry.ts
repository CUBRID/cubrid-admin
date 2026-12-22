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
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw err;
    }
    const found: { hostUid: string; kind: HaJobKind; record: HaJobRecord }[] = [];
    // A file of the settings apply runs (removed) is not read: its runs are not of any kind kept now.
    for (const name of names.filter((n) => n.endsWith('.json') && !n.endsWith('.apply-config.json'))) {
      const restart = name.endsWith('.restart.json');
      const hostUid = decodeURIComponent(name.slice(0, -(restart ? '.restart.json' : '.json').length));
      let records: unknown;
      try {
        records = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
      } catch {
        continue;
      }
      for (const record of Array.isArray(records) ? records : []) {
        const started = Date.parse(record?.startedAt);
        if (typeof record?.uuid === 'string' && !record.gone && Number.isFinite(started) && started >= sinceMs) {
          found.push({ hostUid, kind: restart ? 'restart' : 'add-nodes', record });
        }
      }
    }
    return found;
  }

  async add(userId: string, hostUid: string, record: HaJobRecord, kind: HaJobKind = 'add-nodes'): Promise<void> {
    const file = this.file(userId, hostUid, kind);
    const records = [record, ...(await this.list(userId, hostUid, kind)).filter((r) => r.uuid !== record.uuid)].slice(0, KEEP);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
  }

  /** Marks a run CMS no longer has (no such job): kept in the list as such, no longer asked about. */
  async markGone(userId: string, hostUid: string, uuid: string, kind: HaJobKind = 'add-nodes'): Promise<boolean> {
    const records = await this.list(userId, hostUid, kind);
    const record = records.find((r) => r.uuid === uuid);
    if (!record || record.gone) return false;
    record.gone = new Date().toISOString();
    await fs.writeFile(this.file(userId, hostUid, kind), JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
    return true;
  }
}
