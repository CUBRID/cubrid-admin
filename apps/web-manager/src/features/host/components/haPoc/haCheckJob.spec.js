import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../../hostApi', () => ({ hostApi: { haAddNodesStatus: mocks.status } }));
import { checkPassed, checkShown, followCheck, notRunShown } from './haCheckJob';
import { CM } from '../../../../constants/cmLabels';

const W = CM.haAddSlave;
const report = { stage: 'node', result: 'fail', errors: [{ code: 'no_room', node: 'ns1', message: 'm', action: 'a' }], warnings: [{ code: 'env_differs', node: 'ns1', message: 'w' }], info: { hostname: 'ns1' } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('follows a check job to its end and gives its report, asking for the state only', async () => {
  mocks.status
    .mockResolvedValueOnce({ uuid: 'c1', job_status: 'running' })
    .mockResolvedValueOnce({ uuid: 'c1', job_status: 'fail', check: report });
  const out = followCheck('h1', { uuid: 'c1', job_status: 'running' }, () => false);
  await vi.advanceTimersByTimeAsync(900);
  expect(mocks.status).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1200);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await out).toEqual({ report });
  expect(mocks.status).toHaveBeenCalledTimes(2);
  // Past the log's end: no log comes with the state.
  expect(mocks.status).toHaveBeenCalledWith('h1', 'c1', Number.MAX_SAFE_INTEGER);
});

it('says why a check gave no result: not started, ended without a report, or its state not read (asked once)', async () => {
  expect(await followCheck('h1', { busy: true, error: 'busy', message: 'busy', lock_owner: { uuid: 'o1' } }, () => false))
    .toEqual({ notRun: { error: 'busy', message: 'busy', error_action: undefined, lock_owner: { uuid: 'o1' } } });
  expect(mocks.status).not.toHaveBeenCalled();

  mocks.status.mockResolvedValueOnce({ uuid: 'c1', job_status: 'fail', error: 'ssh_failed', message: 'no route', error_action: 'check the network' });
  let out = followCheck('h1', { uuid: 'c1' }, () => false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await out).toEqual({ notRun: { error: 'ssh_failed', message: 'no route', error_action: 'check the network', lock_owner: undefined } });

  // A result file that is there but cannot be read: said as the cause.
  mocks.status.mockResolvedValueOnce({ uuid: 'c3', job_status: 'success', error: '', message: '', error_action: '', check_error: 'the check.json file cannot be parsed' });
  out = followCheck('h1', { uuid: 'c3' }, () => false);
  await vi.advanceTimersByTimeAsync(1000);
  expect((await out).notRun.message).toBe('the check.json file cannot be parsed');
  expect(notRunShown((await out).notRun, W, 'hamaster').reason).toBe('the check.json file cannot be parsed');
  // Nothing said at all: a dash, not an empty line.
  expect(notRunShown({ error: '', message: '' }, W, 'hamaster').reason).toBe('-');

  mocks.status.mockReset();
  mocks.status.mockRejectedValue(new Error('Network Error'));
  out = followCheck('h1', { uuid: 'c2' }, () => false);
  await vi.advanceTimersByTimeAsync(5000);
  expect((await out).notRun.message).toContain('Network Error');
  expect(mocks.status).toHaveBeenCalledTimes(1);
});

it('gives nothing once the window is gone, and asks no more', async () => {
  let gone = false;
  mocks.status.mockResolvedValue({ uuid: 'c1', job_status: 'running' });
  const out = followCheck('h1', { uuid: 'c1' }, () => gone);
  await vi.advanceTimersByTimeAsync(1000);
  expect(mocks.status).toHaveBeenCalledTimes(1);
  gone = true;
  await vi.advanceTimersByTimeAsync(3000);
  expect(await out).toBeNull();
  expect(mocks.status).toHaveBeenCalledTimes(1);
});

it('turns a check into what its section shows: running over the earlier result, done, not run, or nothing yet', () => {
  expect(checkShown(null)).toEqual({ state: undefined, errors: [], warnings: [] });
  expect(checkShown({ report })).toEqual({ state: 'done', errors: report.errors, warnings: report.warnings });
  expect(checkShown({ running: true, report })).toMatchObject({ state: 'running', errors: report.errors });
  expect(checkShown({ notRun: { error: 'busy' } })).toMatchObject({ state: 'notRun', errors: [] });
  // A report without the lists (an older script): nothing found, not a crash.
  expect(checkShown({ report: { result: 'ok' } })).toEqual({ state: 'done', errors: [], warnings: [] });
});

it('takes a check as passed only with its result and no error in it', () => {
  const warnings = [{ code: 'env_differs', node: 'ns1', message: 'w' }];
  expect(checkPassed({ report: { result: 'ok', errors: [], warnings } })).toBe(true);
  expect(checkPassed({ report: { result: 'ok' } })).toBe(true);
  expect(checkPassed({ report })).toBe(false);
  // Not yet asked, still running (over an earlier result that passed), or without a result.
  expect(checkPassed(null)).toBe(false);
  expect(checkPassed({ running: true, report: { result: 'ok', errors: [], warnings: [] } })).toBe(false);
  expect(checkPassed({ notRun: { error: 'busy' } })).toBe(false);
});

it("keeps only the checked node's warnings for a node's check, and every warning for the other checks", () => {
  const ofHost = { code: 'backup_on_replica', node: 'hamaster', message: 'h' };
  const ofNode = { code: 'env_differs', node: 'ns1', message: 'n' };
  const ofNone = { code: 'hosts_loopback', node: '', message: 'x' };
  const errors = [{ code: 'precheck_failed', node: 'hamaster', message: 'e' }];
  const check = { report: { result: 'fail', errors, warnings: [ofHost, ofNode, null, ofNone] } };
  expect(checkShown(check, 'ns1')).toEqual({ state: 'done', errors, warnings: [ofNode] });
  expect(checkShown(check, 'ns2')).toEqual({ state: 'done', errors, warnings: [] });
  expect(checkShown(check).warnings).toBe(check.report.warnings);
});

it('names the job that runs on the host, or the cause known for the code with what to do', () => {
  expect(notRunShown(undefined, W, 'hamaster')).toBeUndefined();
  expect(notRunShown({ error: 'busy', lock_owner: { job: 'add_nodes', action: 'run', status: 'running' } }, W, 'hamaster')).toEqual({
    reason: W.busyTitle,
    items: [[W.busyKind, W.busyTask.add_nodes], [W.busyState, 'running / run'], [W.host, 'hamaster']],
  });
  // CMS did not say which job.
  expect(notRunShown({ error: 'busy' }, W, 'hamaster')).toEqual({ reason: W.busyTitle, items: [] });
  expect(notRunShown({ error: 'job_dir_unwritable', message: 'no space', error_action: 'Check the free space' }, W, 'hamaster')).toEqual({
    reason: W.sshCauses.job_dir_unwritable.cause,
    items: [[W.sshLabels.todo, W.sshCauses.job_dir_unwritable.todo || 'Check the free space'], [W.sshLabels.detail, 'no space']],
  });
  // A code not known here: CMS's own text.
  expect(notRunShown({ error: 'brand_new', message: 'something else' }, W, 'hamaster')).toEqual({ reason: 'something else', items: [] });
});
