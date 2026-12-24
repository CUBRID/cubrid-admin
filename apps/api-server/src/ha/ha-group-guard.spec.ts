import { HaGroupGuard } from './ha-group-guard';

// POC: a start is refused while another job holds the same HA group.
describe('HaGroupGuard', () => {
  const registry = { recent: jest.fn() };
  let guard: HaGroupGuard;
  beforeEach(() => {
    registry.recent.mockReset().mockResolvedValue([]);
    guard = new HaGroupGuard(registry as never);
  });

  it('refuses the same host, or a node of a group a job holds (also one only its status names), while CMS says it holds it', async () => {
    guard.started('u1', 'hA', 'add-nodes', 'r1', ['nodeS']);
    const statusOf = jest.fn().mockResolvedValue({ job_status: 'running', nodes: [{ host: 'nodeM' }, { host: 'nodeS' }] });
    expect(await guard.check('u2', 'hA', [], statusOf)).toMatchObject({
      busy: true, error: 'busy', lock_owner: { hostUid: 'hA', uuid: 'r1', task: 'ha_task', job: 'add_nodes', status: 'running' },
    });
    expect(statusOf).toHaveBeenCalledWith('u1', 'hA', 'r1', 'add-nodes');
    // Another NCA host of the same group: its request names the master, which only the status lists.
    expect(await guard.check('u1', 'hB', ['nodeM'], statusOf)).toMatchObject({ lock_owner: { uuid: 'r1' } });
    expect(await guard.check('u1', 'hC', ['nodeX'], statusOf)).toBeNull();
  });

  it('lets a start go once the job ended, and forgets it; a state that cannot be read does not count', async () => {
    guard.started('u1', 'hA', 'add-nodes', 'r1', []);
    expect(await guard.check('u1', 'hA', [], jest.fn().mockRejectedValue(new Error('down')))).toBeNull();
    const ended = jest.fn().mockResolvedValue({ job_status: 'success' });
    expect(await guard.check('u1', 'hA', [], ended)).toBeNull();
    const again = jest.fn();
    expect(await guard.check('u1', 'hA', [], again)).toBeNull();
    expect(again).not.toHaveBeenCalled();
  });

  it('forgets a job CMS no longer has: gone, or forgotten when its status said so', async () => {
    guard.started('u1', 'hA', 'add-nodes', 'r1', []);
    expect(await guard.check('u1', 'hA', [], jest.fn().mockResolvedValue({ job_status: 'gone' }))).toBeNull();
    const again = jest.fn();
    expect(await guard.check('u1', 'hA', [], again)).toBeNull();
    expect(again).not.toHaveBeenCalled();
    guard.started('u1', 'hA', 'add-nodes', 'r2', []);
    guard.forget('r2');
    expect(await guard.check('u1', 'hA', [], again)).toBeNull();
    expect(again).not.toHaveBeenCalled();
  });

  it('counts a stopped job that keeps its lock, and after a restart this user\'s kept runs of either kind', async () => {
    registry.recent.mockResolvedValue([{ hostUid: 'hA', kind: 'restart', record: { uuid: 'a1', newNodes: [], existingNodes: [{ host: 'nodeS' }] } }]);
    const statusOf = jest.fn().mockResolvedValue({ job_status: 'rollback_blocked' });
    expect(await guard.check('u1', 'hB', ['nodeS'], statusOf)).toMatchObject({
      lock_owner: { hostUid: 'hA', uuid: 'a1', task: 'ha_task', job: 'restart', status: 'rollback_blocked' },
    });
    expect(statusOf).toHaveBeenCalledWith('u1', 'hA', 'a1', 'restart');
    expect(registry.recent).toHaveBeenCalledWith('u1', expect.any(Number));
  });

  it('counts an ended job that CMS says keeps its lock (changes not undone, or the group stopped)', async () => {
    guard.started('u1', 'hA', 'add-nodes', 'r1', []);
    const statusOf = jest.fn().mockResolvedValue({ job_status: 'fail', lock_held: true });
    expect(await guard.check('u1', 'hA', [], statusOf)).toMatchObject({ lock_owner: { uuid: 'r1', status: 'fail' } });
  });

  it('finds the NCA host of a job by its uuid: one it started, or one of this user\'s kept runs', async () => {
    guard.started('u1', 'hA', 'add-nodes', 'r1', []);
    expect(await guard.hostOf('u1', 'r1')).toBe('hA');
    registry.recent.mockResolvedValue([{ hostUid: 'hB', kind: 'restart', record: { uuid: 'a1' } }]);
    expect(await guard.hostOf('u1', 'a1')).toBe('hB');
    expect(registry.recent).toHaveBeenCalledWith('u1', 0);
    expect(await guard.hostOf('u1', 'zz')).toBeUndefined();
  });

  it('no longer asks about a run started longer ago than the kept runs are looked at', async () => {
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now - 13 * 60 * 60 * 1000);
    guard.started('u1', 'hA', 'add-nodes', 'old', []);
    clock.mockReturnValue(now);
    const statusOf = jest.fn().mockRejectedValue(new Error('no answer'));
    expect(await guard.check('u1', 'hA', [], statusOf)).toBeNull();
    expect(statusOf).not.toHaveBeenCalled();
    clock.mockRestore();
  });

  it('asks every job at once, so one host that does not answer does not hold up the others', async () => {
    guard.started('u1', 'hA', 'add-nodes', 'r1', []);
    guard.started('u1', 'hB', 'add-nodes', 'r2', []);
    let answerFirst: (v: unknown) => void = () => undefined;
    const statusOf = jest.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve; }))
      .mockResolvedValueOnce({ job_status: 'running' });
    const busy = guard.check('u1', 'hB', [], statusOf);
    await new Promise((resolve) => setImmediate(resolve));
    expect(statusOf).toHaveBeenCalledTimes(2);
    answerFirst({ job_status: 'success' });
    expect(await busy).toMatchObject({ lock_owner: { uuid: 'r2' } });
  });
});
