import { ParamSchemaEntry } from './param-schema-entry';

// Shared with the frontend (exported through the barrel), unlike the
// version-aware CM_PARAM_SCHEMA master table in cm-param-schema.ts.

/**
 * Keys only in CMS develop / feature/webmanager (CMS PR #141, "async
 * interface for time-consuming APIs", 98bb78a). None of the engine's
 * submodule pins carries them as of 2026-10-26 (v11.4.5 15d1ad9e,
 * release/11.4 8222274b, develop 4ccc2c41), so they are NOT in
 * CM_PARAM_SCHEMA. They are recognized (a CMS built from those branches
 * reads them) and range-checked as warnings only. Move them into the
 * schema once an engine release pins a CMS commit that contains them.
 */
export const CM_PENDING_PARAM_SCHEMA: ParamSchemaEntry[] = [
  // cm_config.h: MIN/MAX_ASYNC_JOB_TTL_SEC 60..604800, default 3600.
  { key: 'async_job_ttl_sec', category: 'general', guard: { kind: 'int', min: 60, max: 604800 }, default: '3600' },
  // 1..MAX_NUM_ASYNC_TASK_LIMIT (12), default 8.
  { key: 'max_num_async_task', category: 'general', guard: { kind: 'int', min: 1, max: 12 }, default: '8' },
  // MIN/MAX_ASYNC_LONG_JOB_SEC 60..604800, default 86400.
  { key: 'async_long_job_sec', category: 'general', guard: { kind: 'int', min: 60, max: 604800 }, default: '86400' },
];

/**
 * Keys whose value CMS develop takes from the rest of the line instead of a 127-character buffer: the most it
 * keeps. A cm.conf line longer than 1023 characters is ignored whole (cbuf[1024] in uReadSystemConfig), so a
 * limit of 1023 is checked on the line.
 */
export const CM_LONG_VALUE_LIMITS: Record<string, { max: number; line?: boolean }> = {
  allowed_db_dirs: { max: 1023, line: true },
  ssl_cert_san: { max: 1023, line: true },
  // szSmtpServer[300]
  smtp_server: { max: 299 },
};

/**
 * Every key and alias of CM_PARAM_SCHEMA, of any CMS version, so a key another version reads is told apart from a
 * misspelled one. Names only: the table itself stays out of the web-manager bundle (cmConfSchema.spec.js checks
 * that the two match).
 */
export const CM_ALL_VERSIONS_KEYS = [
  'cm_port', 'cm_process_monitor_interval', 'MonitorInterval', 'allow_user_multi_connection', 'Allow_UserMultiCon',
  'auto_job_timeout', 'max_log_filesize', 'max_log_files', 'web_manager_path', 'support_mon_statistic',
  'http_timeout', 'HttpTimeout', 'auto_update_url', 'AutoUpdateURL', 'cubrid_server_ver', 'CubridServerVer',
  'token_active_time', 'TokenActiveTime', 'support_web_manager', 'max_sessions_per_user', 'session_ip_check',
  'ssl_cert_auto_generate', 'ssl_cert_san', 'smtp_server', 'allowed_db_dirs',
];

/**
 * Present in the cm.conf template CMS ships (server/cmserver/conf/cm.conf)
 * but read by no CMS code on any checked branch — harmless, no effect.
 */
export const CM_TEMPLATE_ONLY_KEYS = ['server_long_query_time', 'execute_diag'];
