import { describe, expect, it } from 'vitest';
import { isOtherDatabaseBackupFailure } from './restoreFailure';

// The engine's -633 message (msg/*/cubrid.msg) as CMS passes it on.
const EN = '/backup/demodb_bk0v000 is a backup of database demodb created on 12/01/26 10:00:00 instead of given database demodb created on 12/10/26 09:00:00';
const KO = '/backup/demodb_bk0v000은 12/10/26 09:00:00에 생성된 데이터베이스 demodb가 아니라 12/01/26 10:00:00에 생성된 데이터베이스 demodb에 대한 백업입니다.';
const failedJob = (error) => Object.assign(new Error(error.message ?? 'failed'), { jobTerminalFailure: true, job: { error } });

describe('isOtherDatabaseBackupFailure', () => {
  it('knows the engine message in English and Korean', () => {
    expect(isOtherDatabaseBackupFailure(failedJob({ cmsNote: `${EN}<end>Restoredb cancelled or an error occurred.`, message: EN }))).toBe(true);
    expect(isOtherDatabaseBackupFailure(failedJob({ cmsNote: KO, message: `CMS 작업이 실패했습니다. (${KO})` }))).toBe(true);
  });

  it('knows the error number when it is there', () => {
    expect(isOtherDatabaseBackupFailure(new Error('ERROR CODE = -633, Tran = 1'))).toBe(true);
  });

  it('is false for other failures', () => {
    expect(isOtherDatabaseBackupFailure(failedJob({ cmsNote: 'Database(demodb) is active state.', message: 'x' }))).toBe(false);
    expect(isOtherDatabaseBackupFailure(new Error('ERROR CODE = -6330'))).toBe(false);
    expect(isOtherDatabaseBackupFailure(null)).toBe(false);
    expect(isOtherDatabaseBackupFailure('failed')).toBe(false);
  });
});
