/**
 * The engine's own log files under $CUBRID/log, as the engine names them:
 *
 * - copylogdb: `<db>@<host>_copylogdb.err` (util_cs.c copylogdb: "%s_%s.err")
 * - applylogdb: `<db>@localhost_applylogdb_<copy log folder>.err` (util_cs.c applylogdb)
 * - cub_master: `<host>_master.err` (master.c)
 * - utilities and clients: `<db>_<command>.err`, `cub_client.err`, `cubrid_utility.log`
 *   (util_cs.c / util_sa.c er_init, util_func.c)
 * - DDL audit: everything in $CUBRID/log/ddl_audit (ddl_log.c: `<broker>_<n>_ddl.log`,
 *   `csql_<db>_ddl.log`, `loaddb_<db>_ddl.log`)
 *
 * A log that grew past its size limit is kept as `<name>.bak` (error_manager.c,
 * ddl_log.c, util_func.c); it is listed with its group.
 */
export type EngineLogGroup = 'copylogdb' | 'applylogdb' | 'master' | 'ddlAudit' | 'client';

export const ENGINE_LOG_GROUPS: EngineLogGroup[] = ['copylogdb', 'applylogdb', 'master', 'ddlAudit', 'client'];

export interface EngineLogFile {
  /** Absolute path, as viewlog takes it. */
  path: string;
  name: string;
  /**
   * The database the file is about, when its name says so: such a file is
   * listed and read only while the user is logged in to that database.
   * Absent for host-wide files (cub_master, cub_client.err, cub_server.err,
   * cubrid_utility.log, gen_tz.err, a broker's DDL audit log).
   */
  db?: string;
}

export type EngineLogList = Record<EngineLogGroup, EngineLogFile[]>;

// All compared without regard to case, as isEngineLogPath does: on Windows
// "csql_hadb_ddl.LOG" opens the same file as "csql_hadb_ddl.log", so its
// database must be found the same way, or its login check would be skipped.
const BAK = '(\\.bak)?$';
const COPYLOGDB = new RegExp(`_copylogdb\\.err${BAK}`, 'i');
const APPLYLOGDB = new RegExp(`_applylogdb_.+\\.err${BAK}`, 'i');
const MASTER = new RegExp(`_master\\.err${BAK}`, 'i');
const CLIENT = new RegExp(`(\\.err|^cubrid_utility\\.log)${BAK}`, 'i');

// Host-wide files of the utilities and clients group (no database in the name).
// gen_tz.err: gen_tz run without a database writes <command>.err (util_sa.c).
const HOST_WIDE_CLIENT = /^(cub_client\.err|cub_server\.err|cubrid_utility\.log|gen_tz\.err)(\.bak)?$/i;
// Utilities whose command name has a "_" and that write <db>_<command>.err
// (util_sa.c gen_tz, emergency_patchlog); every other command name has none.
const UNDERSCORE_COMMAND = /(_gen_tz|_emergency_patchlog)\.err$/i;
// csql_<db>_ddl.log, loaddb_<db>_ddl.log (a broker's is <broker>_<n>_ddl.log)
const DDL_OF_DB = /^(?:csql|loaddb)_(.+)_ddl\.log(\.bak)?$/i;

/**
 * The database a log file in $CUBRID/log (or ddl_audit, with `ddlAudit`) is
 * about, from its name: `<db>[@host]_<command>.err` (er_init "%s_%s.err" with
 * the database argument, so a "db@host" stays whole; a command name has no
 * "_" except gen_tz and emergency_patchlog), `<db>@<host>_copylogdb.err`, `<db>@localhost_applylogdb_<dir>.err`,
 * csql_/loaddb_<db>_ddl.log. Null for a host-wide file. The name is
 * matched without regard to case (Windows file names); the database keeps the
 * case it has in the name, so a login to "hadb" does not open HADB's logs.
 */
export function engineLogDbOf(name: string, ddlAudit = false): string | null {
  const plain = name.replace(/\.bak$/i, '');
  if (ddlAudit) return DDL_OF_DB.exec(name)?.[1] ?? null;
  if (MASTER.test(name) || HOST_WIDE_CLIENT.test(name)) return null;
  let db: string | null = null;
  if (APPLYLOGDB.test(name)) db = plain.slice(0, /_applylogdb_/i.exec(plain)?.index ?? 0);
  else {
    const command = UNDERSCORE_COMMAND.exec(plain);
    if (command) db = plain.slice(0, command.index);
    else if (/\.err$/i.test(plain) && plain.lastIndexOf('_') > 0) db = plain.slice(0, plain.lastIndexOf('_'));
  }
  if (!db) return null;
  const at = db.indexOf('@');
  return (at > 0 ? db.slice(0, at) : db) || null;
}

/** The group of a file directly in $CUBRID/log, or null when it is none of them. */
export function engineLogGroupOf(name: string): Exclude<EngineLogGroup, 'ddlAudit'> | null {
  if (COPYLOGDB.test(name)) return 'copylogdb';
  if (APPLYLOGDB.test(name)) return 'applylogdb';
  if (MASTER.test(name)) return 'master';
  if (CLIENT.test(name)) return 'client';
  return null;
}

/**
 * The engine logs of a host from the file names in $CUBRID/log and
 * $CUBRID/log/ddl_audit (list_dir), each group sorted by name.
 */
export function classifyEngineLogFiles(cubridDir: string, logFiles: string[], ddlAuditFiles: string[]): EngineLogList {
  const dir = cubridDir.replace(/[\\/]+$/, '');
  const list: EngineLogList = { copylogdb: [], applylogdb: [], master: [], ddlAudit: [], client: [] };
  const withDb = (file: EngineLogFile, db: string | null) => (db ? { ...file, db } : file);
  for (const name of logFiles) {
    const group = engineLogGroupOf(name);
    if (group) list[group].push(withDb({ name, path: `${dir}/log/${name}` }, engineLogDbOf(name)));
  }
  for (const name of ddlAuditFiles) list.ddlAudit.push(withDb({ name, path: `${dir}/log/ddl_audit/${name}` }, engineLogDbOf(name, true)));
  for (const group of ENGINE_LOG_GROUPS) list[group].sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

/**
 * Whether `path` is a file directly in a folder named "log", or in its
 * "ddl_audit" folder: where the engine logs are under $CUBRID, but a broker's
 * ERROR_LOG_DIR or SQL_LOG_DIR may be such a folder too (isEngineLogPath
 * tells them apart).
 */
export function isInLogFolder(path: string): boolean {
  return /\/log\/(ddl_audit\/)?[^/]+$/i.test(normalizeLogPath(path));
}

/**
 * Whether `path` is one of these logs (a file directly in $CUBRID/log or
 * $CUBRID/log/ddl_audit, `cubridDir` being $CUBRID), whose view is read in
 * pages only: viewlog reads the whole file on every call and holds a full
 * answer in memory (about 30 times the file in cub_manager), so a whole-file
 * view of a large one can stop it. A file of another "log" folder (a broker's
 * ERROR_LOG_DIR moved to one) is not. False without `cubridDir`.
 */
export function isEngineLogPath(path: string, cubridDir: string): boolean {
  const root = normalizeLogPath(cubridDir).replace(/\/+$/, '').toLowerCase();
  if (!root) return false;
  const normalized = normalizeLogPath(path);
  return normalized.toLowerCase().startsWith(`${root}/log/`) && isInLogFolder(normalized);
}

/**
 * `path` with "\\" as "/", repeated separators as one, and "." and ".."
 * segments resolved, as the file system reads it — so ".../log/./x.err" or
 * ".../log//x.err" is still seen as a file in .../log. Compared without
 * regard to case (Windows paths).
 */
export function normalizeLogPath(path: string): string {
  const out: string[] = [];
  for (const segment of path.replace(/\\/g, '/').split('/')) {
    if (segment === '.' || (segment === '' && out.length > 0)) continue;
    if (segment === '..') {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.join('/');
}

/**
 * The database the engine log at `path` is about, from its name and whether
 * it is in ddl_audit (see engineLogDbOf); null for a host-wide file or a file
 * in no "log" folder. For a path known to be an engine log (listed as one, or
 * isEngineLogPath).
 */
export function engineLogDbOfFile(path: string): string | null {
  if (!isInLogFolder(path)) return null;
  const parts = normalizeLogPath(path).split('/');
  const name = parts[parts.length - 1];
  return engineLogDbOf(name, parts[parts.length - 2]?.toLowerCase() === 'ddl_audit');
}

/**
 * The database an engine log path is about (see engineLogDbOf), or null for
 * a host-wide file or a path that is not an engine log of $CUBRID
 * (`cubridDir`).
 */
export function engineLogDbOfPath(path: string, cubridDir: string): string | null {
  return isEngineLogPath(path, cubridDir) ? engineLogDbOfFile(path) : null;
}

/** The largest line number viewlog takes: it reads start and end with atoi (an int). */
export const VIEWLOG_MAX_LINE = 2147483647;

/** The most lines one view of an engine log may ask for. */
export const ENGINE_LOG_MAX_VIEW_LINES = 1000;
