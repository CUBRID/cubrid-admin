import { expect, it } from 'vitest';
import { allowedWhileRunning, haRunLock, isHaRunLockedError, setHaRunLock } from './haRunLock';

const H = 'host-1-aaaaaaaaaaaaaaaa';

// Every request the app sends that is not a GET, as hostApi, databaseApi, brokerApi, userApi, authApi and monitoringApi send it.
const cases = [
  // reads and sessions: allowed
  ['post', '/auth/refresh', true],
  ['post', '/auth/logout', true],
  ['put', '/user/preferences', true],
  ['post', '/cms-auth/test', true],
  ['post', `/${H}/cms-auth/login`, true],
  ['post', `/${H}/cms-auth/connect`, true],
  ['post', `/${H}/cms-auth/test`, true],
  ['post', `/${H}/cms-auth/disconnect`, true],
  ['post', `/${H}/database/users/login/demodb`, true],
  ['post', `/${H}/database/users/login-with-profile/demodb`, true],
  ['post', `/${H}/database/users/logout/demodb`, true],
  ['post', `/${H}/database/class-info/demodb`, true],
  ['post', `/${H}/database/lock/demodb`, true],
  ['post', `/${H}/database/transaction-info/demodb`, true],
  ['post', `/${H}/database/auto-backup-db-err-log`, true],
  ['post', `/${H}/database/auto-exec-query-err-log`, true],
  ['post', `/${H}/broker/status/bulk`, true],
  ['post', `/${H}/log/view`, true],
  ['post', `/${H}/log/snapshot`, true],
  ['post', `/${H}/ha/heartbeat-list`, true],
  ['post', `/${H}/cms-config/stat-dump/demodb/watcher/start`, true],
  ['post', `/${H}/cms-config/stat-dump/demodb/watcher/stop`, true],
  ['post', `/${H}/ha/add-nodes/status`, true],
  ['post', `/${H}/ha/add-nodes/jobs`, true],
  ['post', `/${H}/ha/add-nodes/check-connection`, true],
  ['post', `/${H}/ha/restart/status`, true],
  ['post', `/${H}/ha/restart/jobs`, true],
  ['get', `/${H}/database/start-info`, true],
  [undefined, `/${H}/broker/list`, true],
  // changes: refused
  ['post', `/${H}/ha/add-nodes/start`, false],
  ['post', `/${H}/ha/restart/start`, false],
  ['post', `/${H}/ha/reload`, false],
  ['post', `/${H}/database/start/demodb`, false],
  ['post', `/${H}/database/stop/demodb`, false],
  ['post', `/${H}/database/restart/demodb`, false],
  ['post', `/${H}/database/start-all`, false],
  ['post', `/${H}/database/stop-all`, false],
  ['post', `/${H}/database/bulk`, false],
  ['post', `/${H}/database/service/start`, false],
  ['post', `/${H}/database/service/stop`, false],
  ['post', `/${H}/database/service/restart`, false],
  ['post', `/${H}/database/create`, false],
  ['post', `/${H}/database/copy`, false],
  ['delete', `/${H}/database/demodb`, false],
  ['post', `/${H}/database/register/demodb`, false],
  ['delete', `/${H}/database/register/demodb`, false],
  ['post', `/${H}/database/rename/demodb`, false],
  ['post', `/${H}/database/add-vol/demodb`, false],
  ['post', `/${H}/database/auto-add-vol/demodb`, false],
  ['post', `/${H}/database/unload/demodb`, false],
  ['post', `/${H}/database/load/demodb`, false],
  ['post', `/${H}/database/check/demodb`, false],
  ['post', `/${H}/database/compact/demodb`, false],
  ['post', `/${H}/database/optimize/demodb`, false],
  ['post', `/${H}/database/kill-transaction/demodb`, false],
  ['post', `/${H}/database/auto-start/set`, false],
  ['post', `/${H}/database/auto-start/remove`, false],
  ['post', `/${H}/database/backup-schedule/demodb`, false],
  ['put', `/${H}/database/backup-schedule/demodb`, false],
  ['delete', `/${H}/database/backup-schedule/demodb`, false],
  ['post', `/${H}/database/backup-db/demodb`, false],
  ['post', `/${H}/database/restore-db/demodb`, false],
  ['post', `/${H}/database/auto-exec-query/demodb`, false],
  ['post', `/${H}/database/auto-exec-query/demodb/append`, false],
  ['post', `/${H}/database/auto-exec-query/demodb/update`, false],
  ['post', `/${H}/database/auto-exec-query/demodb/remove`, false],
  ['post', `/${H}/database/users`, false],
  ['put', `/${H}/database/users/demodb/dba`, false],
  ['delete', `/${H}/database/users/demodb/u1`, false],
  ['post', `/${H}/broker/start/query_editor`, false],
  ['post', `/${H}/broker/stop/query_editor`, false],
  ['post', `/${H}/broker/start-all`, false],
  ['post', `/${H}/broker/stop-all`, false],
  ['post', `/${H}/cms-config/broker-set-param`, false],
  ['post', `/${H}/cms-config/set-sys-param`, false],
  ['post', `/${H}/cms-user`, false],
  ['put', `/${H}/cms-user`, false],
  ['put', `/${H}/cms-user/set-password`, false],
  ['delete', `/${H}/cms-user/admin2`, false],
  ['post', `/${H}/cms-https-client/forward`, false],
  ['post', '/host', false],
  ['put', `/host/${H}`, false],
  ['delete', `/host/${H}`, false],
  ['post', `/host/${H}/move`, false],
  ['post', `/host/${H}/mark-ha`, false],
  ['post', '/host/group', false],
  ['post', '/user/credential', false],
  ['post', '/user/account', false],
  // a route nobody listed: refused
  ['post', `/${H}/something/new`, false],
];

const RUN = { hostUid: H, uuid: 'r1' };

it.each(cases)('%s %s → allowed %s', (method, url, allowed) => {
  expect(allowedWhileRunning(method, url, {}, RUN)).toBe(allowed);
});

it('lets the run stop, undo and clean up only its own job', () => {
  for (const op of ['cancel', 'rollback', 'cleanup']) {
    expect(allowedWhileRunning('post', `/${H}/ha/add-nodes/${op}`, { uuid: 'r1' }, RUN)).toBe(true);
    expect(allowedWhileRunning('post', `/${H}/ha/add-nodes/${op}`, JSON.stringify({ uuid: 'r1' }), RUN)).toBe(true);
    expect(allowedWhileRunning('post', `/${H}/ha/add-nodes/${op}`, { uuid: 'r2' }, RUN)).toBe(false);
    expect(allowedWhileRunning('post', `/other-host/ha/add-nodes/${op}`, { uuid: 'r1' }, RUN)).toBe(false);
    expect(allowedWhileRunning('post', `/${H}/ha/add-nodes/${op}`, undefined, RUN)).toBe(false);
  }
});

it('tells a refused change from other errors, in either language and in any form a screen keeps', () => {
  expect(isHaRunLockedError('An HA job (node add or group restart) is running. Changes are blocked until it ends.')).toBe(true);
  expect(isHaRunLockedError('HA 작업(노드 추가 또는 그룹 재시작)이 실행 중이라 끝날 때까지 변경할 수 없습니다.')).toBe(true);
  expect(isHaRunLockedError({ __haRunLock: true })).toBe(true);
  expect(isHaRunLockedError({ response: { data: { type: '/errors/ha/job_running' } } })).toBe(true);
  expect(isHaRunLockedError({ message: 'HA 작업(노드 추가 또는 그룹 재시작)이 실행 중이라 끝날 때까지 변경할 수 없습니다.' })).toBe(true);
  expect(isHaRunLockedError('Database not found')).toBe(false);
  expect(isHaRunLockedError({ message: 'timeout' })).toBe(false);
  expect(isHaRunLockedError(null)).toBe(false);
});

it('reads the path the same with a base URL, a query or /api in front', () => {
  expect(allowedWhileRunning('post', `https://127.0.0.1:8080/api/${H}/ha/add-nodes/status?x=1`)).toBe(true);
  expect(allowedWhileRunning('post', `api/${H}/database/start/demodb`)).toBe(false);
});

it('locks while either a node add or a group restart runs, and lets each run handle only its own job', () => {
  expect(haRunLock()).toBeNull();
  setHaRunLock({ hostUid: H, uuid: 'a1' }, 'restart');
  expect(haRunLock()).toEqual({ hostUid: H, uuid: 'a1' });
  setHaRunLock({ hostUid: 'h2', uuid: 'n1' });
  expect(allowedWhileRunning('post', `/${H}/ha/restart/rollback`, { uuid: 'a1' })).toBe(true);
  expect(allowedWhileRunning('post', `/${H}/ha/restart/force-unlock`, { uuid: 'a1' })).toBe(true);
  expect(allowedWhileRunning('post', `/${H}/ha/restart/start`, { uuid: 'a1' })).toBe(false);
  expect(allowedWhileRunning('post', '/h2/ha/add-nodes/cancel', { uuid: 'n1' })).toBe(true);
  expect(allowedWhileRunning('post', `/${H}/ha/restart/cancel`, { uuid: 'n1' })).toBe(false);
  setHaRunLock(null);
  expect(haRunLock()).toEqual({ hostUid: H, uuid: 'a1' });
  setHaRunLock(null, 'restart');
  expect(haRunLock()).toBeNull();
});
