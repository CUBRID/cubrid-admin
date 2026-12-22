import { CmsHttpsClientService } from '@cms-https-client/cms-https-client.service';
import { BaseService, HandleCmsErrors } from '@common';
import { HostError } from '@error/index';
import { HostService } from '@host';
import { Injectable } from '@nestjs/common';
import { CmsAccountPermissionsClientResponse } from '@api-interfaces';
import { GetDbmtUserInfoCmsRequest } from '@type';
import { GetDbmtUserInfoCmsResponse } from '@type/cms-response';
import { isCmsAdminHost } from './cms-admin';

export type CmsAccountPermissions = CmsAccountPermissionsClientResponse;

/** How long one account's permissions are reused before CMS is asked again. */
export const CMS_PERMISSION_TTL_MS = 30_000;

/**
 * Broker start/stop/restart: broker permission `admin`. CMS itself also lets
 * DB-create authority through on the broker tasks, so Admin checks this.
 */
export const mayControlBrokers = (p: CmsAccountPermissions): boolean => p.admin || p.casauth === 'admin';

/** Host status (gethoststat): status-monitor permission other than `none`. CMS asks nothing. */
export const mayReadHostStats = (p: CmsAccountPermissions): boolean =>
  p.admin || p.statusmonitorauth === 'admin' || p.statusmonitorauth === 'monitor';

/**
 * Database start/stop, CMS's rule for startdb/stopdb (DB-create or DB-owner
 * authority): DB creation `admin`, or the database in the DB authority list.
 */
export const mayStartStopDatabase = (p: CmsAccountPermissions, dbname: string): boolean =>
  p.admin || p.dbcreate === 'admin' || p.dbnames.includes(dbname);

/**
 * A node-wide `ha_start`/`ha_stop` (whole-service start/stop/restart on an HA
 * node): it acts on every database in `ha_db_list`, so each must pass
 * mayStartStopDatabase. When the list is empty or unreadable the engine's
 * targets are unknown, so DB creation `admin` is needed.
 */
export const mayStartStopHaNode = (p: CmsAccountPermissions, haDbNames: string[]): boolean =>
  p.admin || p.dbcreate === 'admin' || (haDbNames.length > 0 && haDbNames.every((dbname) => p.dbnames.includes(dbname)));

const field = (row: Record<string, unknown>, name: string): unknown => row[name] ?? row[`@${name}`];

const text = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;

/** Every `dbname` under the row's `dbauth`, however CMS nests it (`[{ auth_info: [...] }]`). */
function dbnamesOf(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => dbnamesOf(item, out));
  } else if (value && typeof value === 'object') {
    const entry = value as Record<string, unknown>;
    if (typeof entry.dbname === 'string' && entry.dbname !== '') out.add(entry.dbname);
    Object.entries(entry).forEach(([key, child]) => {
      if (key !== 'dbname') dbnamesOf(child, out);
    });
  }
  return out;
}

const userNameOf = (row: Record<string, unknown>): string =>
  text(field(row, 'id') ?? row.name ?? row.targetid, '');

/**
 * The account's permissions from a getdbmtuserinfo reply. A permission CMS
 * does not send counts as `none`, as CMS user management shows it; an account
 * missing from the list gets none at all.
 */
export function permissionsFromUserInfo(
  username: string,
  response: Pick<GetDbmtUserInfoCmsResponse, 'userlist'>
): CmsAccountPermissions {
  const rows = (response.userlist ?? []).flatMap((list) => list?.user ?? []);
  const row = rows.find((user) => user && userNameOf(user) === username);
  return {
    username,
    admin: false,
    casauth: text(row && field(row, 'casauth'), 'none'),
    dbcreate: text(row && field(row, 'dbcreate'), 'none'),
    statusmonitorauth: text(row && field(row, 'statusmonitorauth'), 'none'),
    dbnames: row ? [...dbnamesOf(field(row, 'dbauth'))] : [],
  };
}

/** The CMS server a host entry points at. */
const serverOf = (host: { address: string; port: number | string }): string =>
  `${String(host.address).trim().toLowerCase()}:${host.port}`;

const adminPermissions = (username: string): CmsAccountPermissions => ({
  username,
  admin: true,
  casauth: 'admin',
  dbcreate: 'admin',
  statusmonitorauth: 'admin',
  dbnames: [],
});

/**
 * What the CMS account a host is connected with may do, enforced here because
 * CMS does not: it lets broker tasks through on DB-create authority and asks
 * nothing for host status. The account's own row comes from getdbmtuserinfo,
 * which CMS answers for every account, and is reused for CMS_PERMISSION_TTL_MS
 * on the same server and CMS session: a host moved to another server, or
 * logged in again, reads them again.
 */
@Injectable()
export class CmsAccountPermissionService extends BaseService {
  private readonly cache = new Map<string, { at: number; server: string; permissions: CmsAccountPermissions }>();

  constructor(
    protected readonly hostService: HostService,
    protected readonly client: CmsHttpsClientService
  ) {
    super(hostService, client);
  }

  @HandleCmsErrors()
  async getPermissions(userId: string, hostUid: string): Promise<CmsAccountPermissions> {
    const host = await this.hostService.findHostInternal(userId, hostUid);
    if (isCmsAdminHost(host)) return adminPermissions(host.id);

    const server = serverOf(host);
    const key = [userId, hostUid, server, host.id, host.token ?? ''].join('\u0000');
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CMS_PERMISSION_TTL_MS) return cached.permissions;

    const response = await this.executeCmsRequest<GetDbmtUserInfoCmsRequest, GetDbmtUserInfoCmsResponse>(
      userId,
      hostUid,
      { task: 'getdbmtuserinfo' }
    );
    const permissions = permissionsFromUserInfo(host.id, response);
    this.cache.set(key, { at: Date.now(), server, permissions });
    return permissions;
  }

  /**
   * Forgets every account's permissions on the server `hostUid` points at,
   * whichever host entry or user read them: a CMS user was added, changed or
   * removed there, so the next check reads them again.
   */
  async forgetServerOf(userId: string, hostUid: string): Promise<void> {
    const server = serverOf(await this.hostService.findHostInternal(userId, hostUid));
    for (const [key, entry] of this.cache) {
      if (entry.server === server) this.cache.delete(key);
    }
  }

  async assertBrokerControl(userId: string, hostUid: string): Promise<void> {
    const permissions = await this.getPermissions(userId, hostUid);
    if (!mayControlBrokers(permissions)) {
      throw HostError.CmsPermissionRequired({ hostUid, username: permissions.username, permission: 'broker' });
    }
  }

  async assertHostStats(userId: string, hostUid: string): Promise<void> {
    const permissions = await this.getPermissions(userId, hostUid);
    if (!mayReadHostStats(permissions)) {
      throw HostError.CmsPermissionRequired({ hostUid, username: permissions.username, permission: 'statusMonitor' });
    }
  }

  async assertDatabaseStartStop(userId: string, hostUid: string, dbname: string): Promise<void> {
    const permissions = await this.getPermissions(userId, hostUid);
    if (!mayStartStopDatabase(permissions, dbname)) {
      throw HostError.CmsPermissionRequired({ hostUid, username: permissions.username, permission: 'database', dbname });
    }
  }

  /**
   * Whole-service start/stop/restart: on an HA node (`readHaNode`, read only
   * when DB creation `admin` does not settle it) the node-wide request must
   * pass mayStartStopHaNode. `dbnames` in the error: the HA databases the
   * account may not start or stop (empty when `ha_db_list` is unknown).
   */
  async assertHaNodeStartStop(
    userId: string,
    hostUid: string,
    readHaNode: () => Promise<{ haNode: boolean; haDbNames: Set<string> }>
  ): Promise<void> {
    const permissions = await this.getPermissions(userId, hostUid);
    if (permissions.admin || permissions.dbcreate === 'admin') return;
    const { haNode, haDbNames } = await readHaNode();
    const names = [...haDbNames];
    if (!haNode || mayStartStopHaNode(permissions, names)) return;
    throw HostError.CmsPermissionRequired({
      hostUid,
      username: permissions.username,
      permission: 'database',
      dbnames: names.filter((dbname) => !mayStartStopDatabase(permissions, dbname)),
    });
  }
}
