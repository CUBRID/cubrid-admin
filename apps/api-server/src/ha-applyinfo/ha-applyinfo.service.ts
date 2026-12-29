import { Injectable } from '@nestjs/common';
import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { BaseService, HandleCmsErrors } from '@common';
import { HostService } from '@host';
import { DatabaseUserService } from '@database/user/database-user.service';
import { HaApplyInfoAllDto } from './ha-applyinfo.dto';

// CMS gethaapplyinfo all=yes runs the pairs 4 at a time, 60 s a pair, 300 s in all (pairs not started by then:
// not_run), within the manager's 360 s; the browser waits a little longer than this.
export const APPLYINFO_TIMEOUT_MS = 330_000;

/**
 * The databases to read, in the request (gethaapplyinfo all=yes): only those logged in to, as a JSON array (CMS
 * requires it with all=yes and refuses an empty one, so it is not called without a database). The one place that
 * names CMS's key and its form.
 */
export const applyInfoDbList = (dbNames: string[]) => ({ db_names: dbNames });

type CmsRequest = { task: string } & Record<string, unknown>;
type Row = Record<string, unknown>;
type Database = { dbname: string; server_state: unknown; peers: Row[]; skipped?: { reason: unknown; message: unknown } };

/**
 * CMS's pairs (one per database and peer node: dbname, remotehostname, copylogpath, server_state and the run's
 * fields) by database, in the order asked for, each peer with its node and copy_log_path: the shape the dashboard
 * reads. A database CMS gave no pair for (no peer) comes with none; a pair of a database not asked for is dropped.
 */
export function pairsByDatabase(pairs: unknown, dbNames: string[]): Database[] {
  const byName = new Map<string, Database>(dbNames.map((dbname) => [dbname, { dbname, server_state: null, peers: [] }]));
  for (const pair of Array.isArray(pairs) ? (pairs as Row[]) : []) {
    if (!pair || typeof pair.dbname !== 'string') continue;
    const { dbname, remotehostname, copylogpath, server_state, ...run } = pair;
    const db = byName.get(dbname as string);
    // A database not asked for (one not logged in to, should CMS read more than the list) is left out.
    if (!db) continue;
    if (server_state !== undefined && server_state !== null) db.server_state = server_state;
    db.peers.push({ ...run, node: remotehostname, copy_log_path: copylogpath });
  }
  return [...byName.values()];
}

/**
 * The databases with what CMS said of the ones it did not read (its skipped[]: {dbname, reason, message}, reason
 * not_ha_db for a database that is not an HA database of the host), each as `skipped` on its own entry.
 */
export function withSkipped(databases: Database[], skipped: unknown): Database[] {
  const byName = new Map<string, Row>();
  for (const s of Array.isArray(skipped) ? (skipped as Row[]) : []) {
    if (s && typeof s.dbname === 'string') byName.set(s.dbname, s);
  }
  return databases.map((db) => {
    const s = byName.get(db.dbname);
    return s ? { ...db, skipped: { reason: s.reason ?? null, message: s.message ?? null } } : db;
  });
}

/**
 * HA copy and apply state (cubrid applyinfo -v) of this
 * host's HA databases against each peer node, from CMS. Only the databases
 * the user is logged in to now are asked for; the others come back as
 * not_logged_in and nothing is read from them.
 */
@Injectable()
export class HaApplyInfoService extends BaseService {
  constructor(
    protected readonly hostService: HostService,
    protected readonly cmsClient: CmsHttpsClientService,
    private readonly databaseUserService: DatabaseUserService
  ) {
    super(hostService, cmsClient);
  }

  private async splitByLogin(userId: string, hostUid: string, dbNames: string[]) {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    const live = dbNames.filter((db) => this.databaseUserService.isDbLoginActive(userId, hostUid, db, host.token));
    return { live, notLoggedIn: dbNames.filter((db) => !live.includes(db)) };
  }

  // One CMS reading per host at a time: a reading the browser stopped waiting for still holds one of the host's
  // CMS request slots until CMS answers (up to APPLYINFO_TIMEOUT_MS). The same request while one runs takes its
  // answer; another waits for it to end.
  private readonly readings = new Map<string, { ask: string; done: Promise<unknown> }>();

  private async callOnce(userId: string, hostUid: string, request: CmsRequest) {
    const ask = JSON.stringify([userId, request]);
    for (let current = this.readings.get(hostUid); current; current = this.readings.get(hostUid)) {
      if (current.ask === ask) return current.done;
      await current.done.catch(() => undefined);
    }
    const entry = { ask, done: this.call(userId, hostUid, request) };
    this.readings.set(hostUid, entry);
    try {
      return await entry.done;
    } finally {
      if (this.readings.get(hostUid) === entry) this.readings.delete(hostUid);
    }
  }

  private async call(userId: string, hostUid: string, request: CmsRequest) {
    const response = await this.executeCmsRequest<CmsRequest, Record<string, unknown>>(userId, hostUid, request, { timeoutMs: APPLYINFO_TIMEOUT_MS });
    return this.extractDomainData(response as { __EXEC_TIME?: unknown; note?: unknown; status?: unknown; task?: unknown });
  }

  /**
   * Every peer of each database the user is logged in to, in one request (CMS gethaapplyinfo all=yes with the
   * databases listed; detail=yes for the parsed applyinfo -v, raw=yes for its output), by database.
   */
  @HandleCmsErrors()
  async applyInfoAll(userId: string, hostUid: string, request: HaApplyInfoAllDto) {
    const { live, notLoggedIn } = await this.splitByLogin(userId, hostUid, request.dbNames);
    if (live.length === 0) return { databases: [], not_logged_in: notLoggedIn };
    const data = (await this.callOnce(userId, hostUid, {
      task: 'gethaapplyinfo',
      all: 'yes',
      ...applyInfoDbList(live),
      include_replica_peers: request.includeReplicaPeers ? 'yes' : 'no',
      detail: 'yes',
      raw: 'yes',
    })) as Row;
    const { pairs, skipped, ...rest } = data ?? {};
    return { ...rest, databases: withSkipped(pairsByDatabase(pairs, live), skipped), not_logged_in: notLoggedIn };
  }
}
