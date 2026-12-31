import { describe, expect, it } from 'vitest';
import { parseCmConfText, validateConfText, isBlockingConfTextProblem, isUnreadableConfTextProblem } from '@api-interfaces';
import { resolveParamSchema } from '@api-interfaces/param-schema/resolve-param-schema';
import { CM_PARAM_SCHEMA } from '@api-interfaces/param-schema/cm-param-schema';
import { CM_ALL_VERSIONS_KEYS, CM_PENDING_PARAM_SCHEMA } from '@api-interfaces/param-schema/cm-unreleased-keys';

const cm1145 = resolveParamSchema(CM_PARAM_SCHEMA, 'CUBRID 11.4.5 (11.4.5.1907-7077e91)');
const cm115 = resolveParamSchema(CM_PARAM_SCHEMA, 'CUBRID 11.5.0 (11.5.0.0384-6ec6ac9)');
const check = (text, schema = cm1145) => validateConfText(schema, text, 'cmconf');
const blocking = (text, schema) => check(text, schema).filter(isBlockingConfTextProblem);

describe('parseCmConfText — CMS uReadSystemConfig line reader', () => {
  it('splits on the first space/tab/"=" and drops one leading "=" from the value', () => {
    expect(parseCmConfText('cm_port=8001\ncm_port 8002\n  cm_port\t=\t8003  \ncm_port==8004').entries.map(e => e.value))
      .toEqual(['8001', '8002', '8003', '8004']);
  });
  it('skips comments, blank lines, [cm] and lines without a value', () => {
    const { entries, skipped } = parseCmConfText('# c\n\n[cm]\ncm_port=\ncm_port');
    expect(entries).toEqual([]);
    expect(skipped.map(e => e.key)).toEqual(['[cm]', 'cm_port', 'cm_port']);
  });
  it('does not strip inline comments (CMS reads them as part of the value)', () => {
    expect(parseCmConfText('cm_port=8001 # port').entries[0].value).toBe('8001 # port');
  });
});

describe('cm.conf rules (CM_PARAM_SCHEMA)', () => {
  it('accepts edge values', () => {
    expect(blocking('cm_port=1\ncm_port=65535\ncm_process_monitor_interval=5\nauto_job_timeout=60\nmax_log_filesize=2047M\nmax_log_filesize=1\nmax_log_files=1\nhttp_timeout=1\ntoken_active_time=9999999999\nallow_user_multi_connection=YES\nsupport_mon_statistic=no')).toEqual([]);
  });
  it('rejects out-of-range and mistyped values', () => {
    const keys = text => blocking(text).map(p => p.key);
    expect(keys('cm_port=0\ncm_port=65536\ncm_port=80a')).toEqual(['cm_port', 'cm_port', 'cm_port']);
    expect(keys('cm_process_monitor_interval=4\nauto_job_timeout=59\nmax_log_files=0\nhttp_timeout=0')).toEqual(['cm_process_monitor_interval', 'auto_job_timeout', 'max_log_files', 'http_timeout']);
    expect(keys('max_log_filesize=2048M\nmax_log_filesize=4G\ntoken_active_time=0\ntoken_active_time=10000000000\nallow_user_multi_connection=maybe'))
      .toEqual(['max_log_filesize', 'max_log_filesize', 'token_active_time', 'token_active_time', 'allow_user_multi_connection']);
  });
  it('accepts CMS aliases, case-insensitively', () => {
    expect(blocking('MonitorInterval=10\nallow_usermulticon=yes\nHttpTimeout=30\nTOKENACTIVETIME=7200')).toEqual([]);
  });
  it('rejects a known key with no value; an unknown key is only a warning (CMS ignores it)', () => {
    expect(blocking('cm_prot=8001\ncm_port')).toEqual([expect.objectContaining({ lineNo: 2, key: 'cm_port' })]);
    expect(check('cm_prot=8001')).toEqual([expect.objectContaining({ lineNo: 1, key: 'cm_prot', code: 'CM_UNKNOWN_KEY', severity: 'warning' })]);
  });
  it('template-only keys and develop-only async keys are warnings, never blocking', () => {
    const problems = check('server_long_query_time=10\nasync_job_ttl_sec=3600\nmax_num_async_task=13');
    expect(problems.filter(isBlockingConfTextProblem)).toEqual([]);
    expect(problems.map(p => p.key)).toEqual(['server_long_query_time', 'max_num_async_task']);
  });
  it('the CMS develop keys from engine 11.5.0: off/log/enforce and yes/no checked, the long values not cut at 127', () => {
    const dirs = Array.from({ length: 12 }, (_, i) => `/data/cubrid/databases-${i}`).join(';');
    const problems = check(`session_ip_check=enforce\nssl_cert_auto_generate=NO\nallowed_db_dirs=$CUBRID_DATABASES;${dirs}\nssl_cert_san=${'a.example.com,'.repeat(12)}\nsmtp_server=mail.example.com:25\nsession_ip_check=yes\nssl_cert_auto_generate=maybe`, cm115);
    expect(problems.map(p => [p.lineNo, p.key, p.code, p.severity])).toEqual([[6, 'session_ip_check', 'NOT_ONE_OF', undefined], [7, 'ssl_cert_auto_generate', 'NOT_ONE_OF', undefined]]);
  });
  it('a line CMS ignores whole (over 1023 bytes) and an smtp_server over 299 bytes block', () => {
    const line = `allowed_db_dirs=${'/d'.repeat(504)}`;
    expect(line).toHaveLength(1024);
    expect(blocking(`${line}\nallowed_db_dirs=${'/d'.repeat(503)}\nsmtp_server=${'m'.repeat(300)}\nsmtp_server=${'m'.repeat(299)}`, cm115).map(p => [p.lineNo, p.code, p.params]))
      .toEqual([[1, 'CM_LINE_TOO_LONG', { max: 1023 }], [3, 'CM_TOO_LONG', { max: 299 }]]);
    // Bytes, as CMS counts them: 341 three-byte characters.
    expect(blocking(`ssl_cert_san=${'가'.repeat(341)}`, cm115).map(p => p.code)).toEqual(['CM_LINE_TOO_LONG']);
    // Exactly 1023 bytes still fits: CMS reads 1023 bytes, sees the newline next and takes the line (cm_config.cpp uReadSystemConfig).
    const fits = `allowed_db_dirs=${'/d'.repeat(503)}x`;
    expect(new TextEncoder().encode(fits)).toHaveLength(1023);
    expect(blocking(fits, cm115)).toEqual([]);
  });
  it('a key only another CMS version reads saves, with a warning that it has no effect on this host', () => {
    const develop = 'allowed_db_dirs=/data\nsession_ip_check=enforce\nssl_cert_auto_generate=no\nssl_cert_san=a\nsmtp_server=m\nmax_sessions_per_user=16';
    expect(check(develop).map(p => [p.key, p.code, p.severity])).toEqual(
      ['allowed_db_dirs', 'session_ip_check', 'ssl_cert_auto_generate', 'ssl_cert_san', 'smtp_server', 'max_sessions_per_user'].map(k => [k, 'CM_NOT_READ_BY_VERSION', 'warning']),
    );
    expect(check('allow_user_multi_connection=yes\nAllow_UserMultiCon=yes', cm115).map(p => [p.key, p.code, p.severity]))
      .toEqual([['allow_user_multi_connection', 'CM_NOT_READ_BY_VERSION', 'warning'], ['Allow_UserMultiCon', 'CM_NOT_READ_BY_VERSION', 'warning']]);
    expect(check('allow_user_multi_connection=yes', resolveParamSchema(CM_PARAM_SCHEMA, 'CUBRID 11.4.7 (11.4.7.2001)'))).toEqual([]);
  });
  it('the shared key names are the keys and aliases of the schema table', () => {
    expect([...CM_ALL_VERSIONS_KEYS].sort()).toEqual(CM_PARAM_SCHEMA.flatMap(e => [e.key, ...(e.aliases ?? [])]).sort());
  });
  it('the async keys stay out of the released schema', () => {
    for (const { key } of CM_PENDING_PARAM_SCHEMA) expect(CM_PARAM_SCHEMA.some(e => e.key === key)).toBe(false);
  });
});

describe('cm.conf version gating', () => {
  it('support_web_manager resolves up to the 11.4.5 CMS pin and has no effect after it', () => {
    expect(cm1145.some(e => e.key === 'support_web_manager')).toBe(true);
    const cm1146 = resolveParamSchema(CM_PARAM_SCHEMA, '11.4.6');
    expect(cm1146.some(e => e.key === 'support_web_manager')).toBe(false);
    expect(check('support_web_manager=yes', cm1146)).toEqual([expect.objectContaining({ key: 'support_web_manager', code: 'CM_NOT_READ_BY_VERSION', severity: 'warning' })]);
  });
  it('max_sessions_per_user is checked from engine 11.5.0 (develop CMS does not start with a bad one) and only warned of before', () => {
    expect(blocking('max_sessions_per_user=1\nmax_sessions_per_user=64', cm115)).toEqual([]);
    expect(blocking('max_sessions_per_user=0\nmax_sessions_per_user=65\nmax_sessions_per_user=8x', cm115).map(p => p.code)).toEqual(['MIN', 'MAX', 'NOT_INT32']);
    expect(check('max_sessions_per_user=0')).toEqual([expect.objectContaining({ code: 'CM_NOT_READ_BY_VERSION', severity: 'warning' })]);
  });
  it('a max_sessions_per_user CMS does not start with stops the save, only on a host whose CMS reads it', () => {
    const stops = (text, schema) => check(text, schema).filter(isUnreadableConfTextProblem).map(p => p.code);
    expect(stops('max_sessions_per_user=0\nMax_Sessions_Per_User=65\nmax_sessions_per_user=8x', cm115)).toEqual(['MIN', 'MAX', 'NOT_INT32']);
    expect(stops(`max_sessions_per_user=16 # ${'x'.repeat(130)}`, cm115)).toEqual(['CM_TOO_LONG']);
    expect(stops('max_sessions_per_user=1\nmax_sessions_per_user=64\nmax_sessions_per_user=+16\nmax_sessions_per_user=', cm115)).toEqual([]);
    expect(stops(`smtp_server=${'m'.repeat(300)}\nmax_log_files=0`, cm115)).toEqual([]);
    expect(stops('max_sessions_per_user=0\nmax_sessions_per_user=8x')).toEqual([]);
  });
});
