/**
 * What the CMS account a host is connected with may do, by the same rules
 * the server enforces (CmsAccountPermissionService). `permissions` is the
 * host's entry in state.host.cmsPermissions; while it is not known (not read
 * yet, or the read failed) everything counts as allowed and the server
 * decides.
 */
const known = (permissions) => Boolean(permissions) && !permissions.admin;

/** Broker start/stop/restart, and the service start/stop/restart: broker permission `admin`. */
export const mayControlBrokers = (permissions) => !known(permissions) || permissions.casauth === 'admin';

/** Host status (CPU, memory): status-monitor permission other than `none`. */
export const mayReadHostStats = (permissions) =>
  !known(permissions) || permissions.statusmonitorauth === 'admin' || permissions.statusmonitorauth === 'monitor';

/** Database start/stop/restart: DB creation `admin`, or `dbname` in the DB authority list. */
export const mayStartStopDatabase = (permissions, dbname) =>
  !known(permissions) || permissions.dbcreate === 'admin' || (permissions.dbnames ?? []).includes(dbname);

/** The host's permissions entry from the root state. */
export const cmsPermissionsOf = (state, hostUid) => state.host.cmsPermissions?.[hostUid];

const CMS_PERMISSION_REQUIRED_TYPE = '/errors/resource/cms_permission_required';

/** Whether `err` is the server refusing an action the CMS account lacks the permission for. */
export function isCmsPermissionError(err) {
  const apiData = err?.response?.data;
  return (apiData?.data?.type || apiData?.type) === CMS_PERMISSION_REQUIRED_TYPE;
}
