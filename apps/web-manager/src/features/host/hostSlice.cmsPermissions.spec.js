import { describe, expect, it } from 'vitest';
import reducer, { fetchCmsPermissions, loginToHost } from './hostSlice';

const HOST = 'h1';
const permissions = { username: 'qatest01', admin: false, casauth: 'monitor', dbcreate: 'admin', statusmonitorauth: 'none', dbnames: [] };
const pending = (requestId) => fetchCmsPermissions.pending(requestId, HOST);
const fulfilled = (requestId) => fetchCmsPermissions.fulfilled({ hostUid: HOST, permissions }, requestId, HOST);
const rejected = (requestId) => fetchCmsPermissions.rejected(new Error('401'), requestId, HOST, 'Unauthorized');
const loggedIn = loginToHost.fulfilled({ hostUid: HOST, isHA: false }, 'login-1', HOST);
const run = (...actions) => actions.reduce(reducer, reducer(undefined, { type: 'init' }));

describe('cmsPermissions', () => {
  it('holds the host\'s permissions once read, null while read, false if the read failed', () => {
    expect(run(pending('r1')).cmsPermissions[HOST]).toBeNull();
    expect(run(pending('r1'), fulfilled('r1')).cmsPermissions[HOST]).toEqual(permissions);
    expect(run(pending('r1'), rejected('r1')).cmsPermissions[HOST]).toBe(false);
  });

  it('reads them again after a new connection to the host', () => {
    expect(run(pending('r1'), fulfilled('r1'), loggedIn).cmsPermissions[HOST]).toBeUndefined();
  });

  it('ignores a read that ends after a reconnect cleared it', () => {
    // Refused while the session was lost, ending after Reconnect.
    expect(run(pending('r1'), loggedIn, rejected('r1')).cmsPermissions[HOST]).toBeUndefined();
    // The new connection's own read is the one kept.
    expect(run(pending('r1'), loggedIn, pending('r2'), rejected('r1'), fulfilled('r2')).cmsPermissions[HOST]).toEqual(permissions);
  });
});
