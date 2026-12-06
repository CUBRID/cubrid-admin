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
}

export type EngineLogList = Record<EngineLogGroup, EngineLogFile[]>;

const BAK = '(\\.bak)?$';
const COPYLOGDB = new RegExp(`_copylogdb\\.err${BAK}`);
const APPLYLOGDB = new RegExp(`_applylogdb_.+\\.err${BAK}`);
const MASTER = new RegExp(`_master\\.err${BAK}`);
const CLIENT = new RegExp(`(\\.err|^cubrid_utility\\.log)${BAK}`);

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
  for (const name of logFiles) {
    const group = engineLogGroupOf(name);
    if (group) list[group].push({ name, path: `${dir}/log/${name}` });
  }
  for (const name of ddlAuditFiles) list.ddlAudit.push({ name, path: `${dir}/log/ddl_audit/${name}` });
  for (const group of ENGINE_LOG_GROUPS) list[group].sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

/**
 * Whether `path` is one of these logs (a file directly in .../log or
 * .../log/ddl_audit), whose view is read in pages only: viewlog reads the
 * whole file on every call and holds a full answer in memory (about 30 times
 * the file in cub_manager), so a whole-file view of a large one can stop it.
 */
export function isEngineLogPath(path: string): boolean {
  return /[\\/]log[\\/](ddl_audit[\\/])?[^\\/]+$/.test(path);
}

/** The most lines one view of an engine log may ask for. */
export const ENGINE_LOG_MAX_VIEW_LINES = 1000;
