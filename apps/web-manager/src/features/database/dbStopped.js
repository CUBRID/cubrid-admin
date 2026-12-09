/**
 * True only when the host's running-database list has been read and does not
 * name this database. An unread list is not "stopped": nothing is skipped
 * before the first start-info read.
 *
 * A read of a stopped database's files (dbspaceinfo, lockdb, statdump) makes
 * CMS run its utility in standalone mode, which holds the database files for
 * a moment; a start landing then fails with "running in standalone mode".
 * So polls skip those reads while the database is stopped (TOOLS-5097).
 */
export function isDatabaseStopped(state, hostUid, dbname) {
  const active = state?.database?.activeDatabasesByHost?.[hostUid];
  return Array.isArray(active) && !active.includes(dbname);
}
