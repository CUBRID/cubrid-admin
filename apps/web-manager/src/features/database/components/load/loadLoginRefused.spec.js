import { describe, expect, it } from 'vitest';
import { loadLoginRefused } from './loadLoginRefused';

describe('loadLoginRefused', () => {
  const failed = (log) => ({ jobStatus: 'failed', error: { message: 'loaddb failed with exit status: 3' }, result: { log } });

  it('finds the engine\'s refused login in the output lines, by its code or its English or Korean message', () => {
    expect(loadLoginRefused(failed(['Time: 12/23/26 10:00:00.000 - ERROR *** ERROR CODE = -1385, Tran = -1, EID = 1']))).toBe(true);
    expect(loadLoginRefused(failed(['Invalid username or password.']))).toBe(true);
    expect(loadLoginRefused(failed(['유효하지 않은 사용자명 또는 비밀번호입니다.']))).toBe(true);
    expect(loadLoginRefused(failed(['ERROR CODE = -171, Tran = -1']))).toBe(true);
    expect(loadLoginRefused({ jobStatus: 'failed', error: { message: 'x', cmsNote: 'Incorrect or missing password.' } })).toBe(true);
  });

  it('does not take a load that failed on its data, or another error code, for a refused login', () => {
    expect(loadLoginRefused(failed(['Start object loading.', 'Line 4:Data overflow on data type "character varying".']))).toBe(false);
    expect(loadLoginRefused(failed(['ERROR CODE = -13851, Tran = 1']))).toBe(false);
    expect(loadLoginRefused({ jobStatus: 'failed', error: { message: 'loaddb failed with exit status: 3' } })).toBe(false);
    expect(loadLoginRefused(undefined)).toBe(false);
  });
});
