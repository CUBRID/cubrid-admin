import { describe, expect, it } from 'vitest';
import { isCmsPermissionError, mayControlBrokers, mayReadHostStats, mayStartStopDatabase, mayStartStopHaNode } from './cmsPermissions';

const account = (casauth, dbcreate, statusmonitorauth, dbnames = []) =>
  ({ username: 'qatest01', admin: false, casauth, dbcreate, statusmonitorauth, dbnames });

describe('CMS account permissions', () => {
  it.each([['admin', true], ['monitor', false], ['none', false]])('broker control with broker permission %s: %s', (casauth, allowed) => {
    expect(mayControlBrokers(account(casauth, 'admin', 'admin'))).toBe(allowed);
  });

  it.each([['admin', true], ['monitor', true], ['none', false]])('host status with status-monitor permission %s: %s', (status, allowed) => {
    expect(mayReadHostStats(account('none', 'none', status))).toBe(allowed);
  });

  it('database start/stop with DB creation admin, or the database in the DB authority list', () => {
    expect(mayStartStopDatabase(account('none', 'admin', 'none'), 'demodb')).toBe(true);
    expect(mayStartStopDatabase(account('none', 'none', 'none', ['demodb']), 'demodb')).toBe(true);
    expect(mayStartStopDatabase(account('admin', 'none', 'admin', ['webdb']), 'demodb')).toBe(false);
  });

  it('service start/stop on an HA node with DB creation admin, or every ha_db_list database in the DB authority list', () => {
    const ha = ['demodb', 'webdb'];
    expect(mayStartStopHaNode(account('admin', 'admin', 'none'), true, ha)).toBe(true);
    expect(mayStartStopHaNode(account('admin', 'none', 'none', ha), true, ha)).toBe(true);
    expect(mayStartStopHaNode(account('admin', 'none', 'none', ['demodb']), true, ha)).toBe(false);
    // ha_db_list empty: the targets are unknown.
    expect(mayStartStopHaNode(account('admin', 'none', 'none', ['demodb']), true, [])).toBe(false);
    // Not an HA node, or ha_db_list not loaded yet: the server decides.
    expect(mayStartStopHaNode(account('admin', 'none', 'none'), false, ha)).toBe(true);
    expect(mayStartStopHaNode(account('admin', 'none', 'none'), true, undefined)).toBe(true);
  });

  it('allows everything for the CMS admin account and while the permissions are unknown', () => {
    const admin = { ...account('none', 'none', 'none'), admin: true };
    for (const permissions of [admin, undefined, null, false]) {
      expect(mayControlBrokers(permissions)).toBe(true);
      expect(mayReadHostStats(permissions)).toBe(true);
      expect(mayStartStopDatabase(permissions, 'demodb')).toBe(true);
      expect(mayStartStopHaNode(permissions, true, [])).toBe(true);
    }
  });

  it('recognizes the server refusing for a missing permission', () => {
    expect(isCmsPermissionError({ response: { data: { type: '/errors/resource/cms_permission_required' } } })).toBe(true);
    expect(isCmsPermissionError({ response: { data: { data: { type: '/errors/resource/cms_permission_required' } } } })).toBe(true);
    expect(isCmsPermissionError({ response: { data: { type: '/errors/resource/cms_admin_required' } } })).toBe(false);
    expect(isCmsPermissionError(new Error('x'))).toBe(false);
  });
});
