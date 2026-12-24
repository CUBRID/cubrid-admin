import { Injectable } from '@nestjs/common';
import { HaJobRecord, HaJobRegistry } from './ha-job-registry';

export type HaJobKind = 'add-nodes' | 'restart';

/** The job that holds an HA group: the NCA host it runs on, its uuid, its CMS task and kind of job, and its state. */
export interface HaLockOwner {
  hostUid: string;
  uuid: string;
  task: string;
  job: string;
  status: string;
}

/** A start refused because another job holds the group, as data for the screen (like CMS's busy). */
export interface HaBusyAnswer {
  busy: true;
  error: 'busy';
  message: string;
  lock_owner: HaLockOwner;
}

/** A job's state as CMS gives it, as far as the guard reads it. */
export type HaJobState = { job_status?: unknown; nodes?: unknown; lock_held?: unknown } | null | undefined;
export type HaStatusOf = (userId: string, hostUid: string, uuid: string, kind: HaJobKind) => Promise<HaJobState>;

// The states in which CMS keeps a job's lock: going on, or stopped until it is undone.
const HOLDING = new Set(['running', 'interrupted', 'rollback_blocked']);
// How far back this user's kept runs are looked at (after this server restarted, the runs it started are not known).
const RECENT_MS = 12 * 60 * 60 * 1000;
const JOB: Record<HaJobKind, string> = { 'add-nodes': 'add_nodes', restart: 'restart' };

/** The kind of job of CMS's `job` field (restart, else node add). */
export const kindOfJob = (job: unknown): HaJobKind => (job === 'restart' ? 'restart' : 'add-nodes');

/** Whether a job's state keeps its HA lock: going on, stopped until undone, or CMS says it holds it (lock_held). */
export const holdsLock = (state: HaJobState) => {
  const status = typeof state?.job_status === 'string' ? state.job_status : '';
  return HOLDING.has(status) || state?.lock_held === true;
};

// `at`: when the run started (epoch ms); a run older than RECENT_MS is no longer looked at.
type Run = { userId: string; hostUid: string; kind: HaJobKind; nodes: string[]; at: number };
const hostsOf = (record: HaJobRecord) => [...(record.newNodes ?? []), ...(record.existingNodes ?? [])].map((n) => n?.host).filter(Boolean);

/**
 * POC (HA node add, HA restart): refuses a plan or run while another job holds the same HA group,
 * which CMS cannot see when that job runs on another node's CMS (another host in NCA). The group of a job
 * is its host and every node of it (its request, and the nodes its status names); a start conflicts when
 * it goes to the same host or names one of those nodes. A job counts while CMS says it holds its lock.
 * It knows the runs this server started (any user) and, after a restart, this user's runs kept in the
 * registry; a job whose state cannot be read is not counted (best effort: CMS's own lock still guards
 * its host).
 */
@Injectable()
export class HaGroupGuard {
  private readonly runs = new Map<string, Run>();

  constructor(private readonly registry: HaJobRegistry) {}

  /** The NCA host a job runs on, by its uuid: a run this server started, or one of this user's kept runs. */
  async hostOf(userId: string, uuid: string): Promise<string | undefined> {
    const run = this.runs.get(uuid);
    if (run) return run.hostUid;
    const kept = await this.registry.recent(userId, 0).catch(() => []);
    return kept.find((k) => k.record.uuid === uuid)?.hostUid;
  }

  /** A job CMS no longer has (no such job): not looked at again. */
  forget(uuid: string) {
    this.runs.delete(uuid);
  }

  started(userId: string, hostUid: string, kind: HaJobKind, uuid: string, nodes: string[]) {
    this.runs.set(uuid, { userId, hostUid, kind, nodes: nodes.filter(Boolean), at: Date.now() });
  }

  async check(userId: string, hostUid: string, nodeNames: string[], statusOf: HaStatusOf): Promise<HaBusyAnswer | null> {
    const since = Date.now() - RECENT_MS;
    // A run this server started is looked at for as long as one kept in the registry: a host that does not answer
    // must not make every later start wait for it.
    for (const [uuid, run] of this.runs) {
      if (run.at < since) this.runs.delete(uuid);
    }
    const candidates = new Map(this.runs);
    for (const kept of await this.registry.recent(userId, since).catch(() => [])) {
      if (!candidates.has(kept.record.uuid)) {
        candidates.set(kept.record.uuid, {
          userId, hostUid: kept.hostUid, kind: kept.kind, nodes: hostsOf(kept.record), at: Date.parse(kept.record.startedAt),
        });
      }
    }
    const asked = new Set(nodeNames.filter(Boolean));
    // Every state asked at once (one slow host does not hold up the others), then looked at in order.
    const states = await Promise.all([...candidates].map(([uuid, run]) => statusOf(run.userId, run.hostUid, uuid, run.kind)
      .then((state): { state: HaJobState } => ({ state }), () => null)));
    for (const [i, [uuid, run]] of [...candidates].entries()) {
      const answer = states[i];
      if (!answer) continue;
      const { state } = answer;
      const status = typeof state?.job_status === 'string' ? state.job_status : '';
      // CMS says itself whether a stopped job keeps the lock (lock_held: changes not undone, the group stopped).
      if (!holdsLock(state)) {
        if (status) this.runs.delete(uuid);
        continue;
      }
      const named = Array.isArray(state?.nodes) ? state.nodes.map((n) => (n as { host?: unknown })?.host).filter((h): h is string => typeof h === 'string') : [];
      const group = new Set([...run.nodes, ...named]);
      if (run.hostUid === hostUid || [...asked].some((name) => group.has(name))) {
        return {
          busy: true,
          error: 'busy',
          message: `another HA job holds this group: ${JOB[run.kind]} ${uuid} on ${run.hostUid} (${status})`,
          lock_owner: { hostUid: run.hostUid, uuid, task: 'ha_task', job: JOB[run.kind], status },
        };
      }
    }
    return null;
  }
}
