import { VersionedParamSchemaEntry } from './param-schema-entry';

/**
 * cm.conf — read by the CUBRID Manager Server (CMS), not the engine:
 * cm_config.cpp `uReadSystemConfig`. Verified against the CMS commits the
 * engine pins as its `cubridmanager` submodule (v11.4.5: 15d1ad9e,
 * release/11.4: 8222274b, develop: 4ccc2c41) and CMS release/11.0-11.3.
 *
 * How CMS reads it (all versions): each line is trimmed; empty lines and
 * lines starting with '#' are skipped; the key is the first token split on
 * space/tab/'=', the value is the rest (one leading '=' dropped, trimmed).
 * Section lines like `[cm]` and lines without a value are silently
 * skipped, unknown keys are silently ignored, keys match
 * case-insensitively, and key/value are truncated to 127 bytes, except the
 * values of CM_LONG_VALUE_LIMITS (ssl_cert_san, allowed_db_dirs, smtp_server).
 *
 * Almost nothing here fails CMS startup (max_sessions_per_user does): out-of-range numbers are clamped
 * or replaced by the default, and a yes/no field treats anything but
 * "yes" as no. So these rules do not mirror a CMS rejection; they block
 * values that are clearly wrong before they are written (TOOLS-5043).
 * cm.conf has no per-instance sections, so no section rules apply.
 */
export const CM_PARAM_SCHEMA: VersionedParamSchemaEntry[] = [
  // atoi() into sco.iCMS_port, then bind_socket() — 0/garbage/out-of-range
  // leaves CMS (and this web manager's connection to the host) without its port.
  { key: 'cm_port', category: 'general', guard: { kind: 'int', min: 1, max: 65535 }, default: '8001' },
  // atoi(); anything below DEFAULT_MONITOR_INTERVAL (5) is raised to 5.
  { key: 'cm_process_monitor_interval', aliases: ['MonitorInterval'], category: 'general', guard: { kind: 'int', min: 5 }, default: '5' },
  // strcasecmp(value, "yes") — any other value means no.
  // Not read by CMS develop since CBRD-27691 (4953fe4; max_sessions_per_user instead), pinned by the engine's
  // develop (11.5.0); every 11.4 release pins 8222274b, which reads it.
  { key: 'allow_user_multi_connection', aliases: ['Allow_UserMultiCon'], category: 'general', guard: { kind: 'enum', options: ['yes', 'no'] }, default: 'no', maxVersion: '11.4.999' },
  // atoi(); below MIN_AUTOJOB_TIMEOUT (60) falls back to 43200.
  { key: 'auto_job_timeout', category: 'general', guard: { kind: 'int', min: 60 }, default: '43200' },
  // One trailing M stripped, atoi() > 0 kept, then * 1024 * 1024 into an
  // int — 2048M and up overflow.
  { key: 'max_log_filesize', category: 'general', guard: { kind: 'cmsMegabytes', min: 1, max: 2047 }, default: '4M' },
  // atoi() > 0 kept, else the default (10).
  { key: 'max_log_files', category: 'general', guard: { kind: 'int', min: 1 }, default: '10' },
  { key: 'web_manager_path', category: 'general', guard: { kind: 'string' }, default: '' },
  { key: 'support_mon_statistic', category: 'general', guard: { kind: 'enum', options: ['yes', 'no'] }, default: 'no' },
  // atoi() seconds added to time(NULL) for pthread_cond_timedwait in
  // cm_execute_request_async — 0 or negative times every request out at once.
  { key: 'http_timeout', aliases: ['HttpTimeout'], category: 'general', guard: { kind: 'int', min: 1 }, default: '30' },
  { key: 'auto_update_url', aliases: ['AutoUpdateURL'], category: 'general', guard: { kind: 'string' }, default: '' },
  { key: 'cubrid_server_ver', aliases: ['CubridServerVer'], category: 'general', guard: { kind: 'string' }, default: '' },
  // cm_server_extend_interface.cpp _validate_token_active_time: digits only,
  // at most 10 characters, not 0 — otherwise 7200 seconds is used.
  { key: 'token_active_time', aliases: ['TokenActiveTime'], category: 'general', guard: { kind: 'bigint', min: '1', max: '9999999999' }, default: '7200' },
  // Read by CMS release/11.0-11.3 and the v11.4.5 pin (15d1ad9e); gone in
  // the release/11.4 (8222274b, 11.4.6) and develop pins.
  { key: 'support_web_manager', category: 'general', guard: { kind: 'enum', options: ['yes', 'no'] }, default: 'no', maxVersion: '11.4.5' },
  // Read only by CMS develop (80491d2), pinned by the engine's develop (11.5.0) as 6473dd0; no release pins them
  // yet (11.4.6, 11.4.7 and release/11.4 pin 8222274b). On an older host they are said to have no effect there.
  // check_max_sessions_per_user: anything but a whole number from 1 to 64 stops CMS from starting (CBRD-27691, 4953fe4).
  { key: 'max_sessions_per_user', category: 'general', guard: { kind: 'int', min: 1, max: 64 }, default: '16', minVersion: '11.5.0' },
  // off, log or enforce in any case; anything else logs and uses log (CBRD-27861, 7e20321).
  { key: 'session_ip_check', category: 'general', guard: { kind: 'enum', options: ['off', 'log', 'enforce'] }, default: 'log', minVersion: '11.5.0' },
  // YES or NO in any case; anything else logs and uses YES (CBRD-27829, 382b3cf).
  { key: 'ssl_cert_auto_generate', category: 'general', guard: { kind: 'enum', options: ['yes', 'no'] }, default: 'yes', minVersion: '11.5.0' },
  // The rest of the line, not cut at 127 characters (CM_LONG_VALUE_LIMITS).
  { key: 'ssl_cert_san', category: 'general', guard: { kind: 'string' }, default: '', minVersion: '11.5.0' },
  // CBRD-27830 (6473dd0).
  { key: 'smtp_server', category: 'general', guard: { kind: 'string' }, default: '', minVersion: '11.5.0' },
  // Directories separated by ';', checked by CMS at start (CBRD-27832, c22401e).
  { key: 'allowed_db_dirs', category: 'general', guard: { kind: 'string' }, default: '$CUBRID_DATABASES', minVersion: '11.5.0' },
];
