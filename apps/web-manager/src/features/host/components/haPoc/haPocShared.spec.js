import { expect, it } from 'vitest';
import { causeOnlyText, jobNotes, planChangedLists, endedAtMs, fullRestartPhases, isIpv4, isRecentEndedJob, newSshNode, nodeIpOk, notStartedMessage, pathProblems, rollbackNotStarted, sshTarget } from './haPocShared';

it('splits a plan check failure by path, and leaves other texts alone', () => {
  expect(pathProblems('haslave cannot write: /d/ha_add_nodes_backup (/d is not writable) /d/hadb (/d is not writable) ')).toEqual([
    { path: '/d/ha_add_nodes_backup', why: '/d is not writable' },
    { path: '/d/hadb', why: '/d is not writable' },
  ]);
  expect(pathProblems('haslave: not enough room for the backup under /d (10 bytes free, about 99 needed)')).toBeNull();
  expect(pathProblems('')).toBeNull();
});

it('counts a job as going on only while CMS says running, so no other state holds the lock', async () => {
  const { isJobLive } = await import('./haPocShared');
  expect(isJobLive({ uuid: 'u', job_status: 'running' })).toBe(true);
  expect(isJobLive({ uuid: 'u', job_status: 'running', phase: 'rollback' })).toBe(true);
  for (const st of ['success', 'fail', 'failure', 'cancelled', 'interrupted', 'rolled_back', 'rollback_failed', 'rollback_blocked', 'not_watched', 'something_new', undefined]) {
    expect(isJobLive({ uuid: 'u', job_status: st, phase: 'rollback' })).toBe(false);
  }
  expect(isJobLive({ job_status: 'running' })).toBe(false);
});

it('takes a node address only as IPv4, and sends it with the connection check when given', () => {
  expect(['10.0.0.1', ' 192.168.3.84 ', '0.0.0.0', '255.255.255.255'].every(isIpv4)).toBe(true);
  expect(['', '10.0.0', '10.0.0.256', '01.2.3.4', 'nodeA', '::1', '1.2.3.4.5'].some(isIpv4)).toBe(false);
  const node = newSshNode('nx1');
  expect(nodeIpOk(node)).toBe(true);
  expect(sshTarget({ ...node.ssh, osUser: 'cubrid' })).toEqual({ host: 'nx1', sshPort: 22, osUser: 'cubrid' });
  expect(sshTarget({ ...node.ssh, osUser: 'cubrid', ip: ' 10.0.0.21 ' })).toEqual({ host: 'nx1', sshPort: 22, osUser: 'cubrid', ip: '10.0.0.21' });
  expect(nodeIpOk({ ...node, ssh: { ...node.ssh, ip: '10.0.0' } })).toBe(false);
});

it('reads the full restart phases from the job steps: none without a full restart, a failed wait as failed', () => {
  expect(fullRestartPhases([{ id: 'existing_config', state: 'done' }])).toEqual([]);
  const steps = [
    { id: 'full_stop', node: 'b', state: 'done' }, { id: 'full_stop', node: 'a', state: 'done' },
    { id: 'full_start_master', node: 'a', state: 'done' }, { id: 'full_start_new', node: 'x', state: 'done' },
    { id: 'full_wait_master', node: 'a', state: 'failed' },
    { id: 'full_start_existing', node: 'b', state: 'pending' }, { id: 'full_rest', node: 'a', state: 'pending' },
  ];
  expect(fullRestartPhases(steps)).toEqual([
    { phase: 'stop', state: 'done' }, { phase: 'masterStart', state: 'done' }, { phase: 'waitActive', state: 'failed' }, { phase: 'restStart', state: 'pending' },
  ]);
  expect(fullRestartPhases([{ id: 'full_stop', state: 'done' }, { id: 'full_stop', state: 'running' }])[0].state).toBe('running');
  // The wait for the old master's databases is part of its start.
  const withServer = [{ id: 'full_start_master', state: 'done' }, { id: 'full_master_server', state: 'running' }];
  expect(fullRestartPhases(withServer)[1]).toEqual({ phase: 'masterStart', state: 'running' });
});

it('takes table fields that are not arrays, or hold null entries, as rows without them', async () => {
  const { rowsOf, warningsBesideTables } = await import('./haPocShared');
  expect(rowsOf({})).toEqual([]);
  expect(rowsOf([null, { a: 1 }, 'x'])).toEqual([{ a: 1 }]);
  expect(warningsBesideTables({ env_diffs: {}, ha_param_diffs: [null], hosts_table: 'x', archive_check: { databases: null }, warnings: ['w', null] })).toEqual(['w']);
});

it('names a step by its id in Korean, and keeps CMS\'s title for an id it does not know or in English', async () => {
  const { stepTitle } = await import('./haPocShared');
  const { CM_KO } = await import('../../../../constants/cmLabels.ko');
  const { CM } = await import('../../../../constants/cmLabels');
  expect(stepTitle({ id: 'send_backup', title: 'Send the backup' }, CM_KO.haSlavePoc.stepTitles)).toBe('백업 보내기');
  expect(stepTitle({ id: 'new_step', title: 'Something new' }, CM_KO.haSlavePoc.stepTitles)).toBe('Something new');
  expect(stepTitle({ id: 'send_backup', title: 'Send the backup' }, CM.haSlavePoc.stepTitles)).toBe('Send the backup');
  expect(stepTitle({ id: 'x' }, undefined)).toBe('x');
});

it('lists a run that keeps the HA lock among the unfinished ones', async () => {
  const { isUnfinishedJob } = await import('./haPocShared');
  expect(isUnfinishedJob({ job_status: 'fail', lock_held: true })).toBe(true);
  expect(isUnfinishedJob({ job_status: 'fail', lock_held: false })).toBe(false);
  // Its lock let go by force (CMS answers lock_held false): nothing to look at from the list.
  expect(isUnfinishedJob({ job_status: 'force_unlocked', lock_held: false })).toBe(false);
  expect(isUnfinishedJob({ job_status: 'fail', error: 'master_start_stalled' })).toBe(true);
});

it('reads why a rollback did not start from CMS\'s field, else from the message of its held jobs list', () => {
  expect(rollbackNotStarted({ rollback_not_started: 'busy', message: 'the rollback did not start (lock_owner_unreachable: x)' })).toBe('busy');
  expect(rollbackNotStarted({ message: 'stopped; the rollback did not start (lock_owner_unreachable: nodeZ does not answer)' })).toBe('lock_owner_unreachable');
  expect(rollbackNotStarted({ message: 'stopped' })).toBe('');
  expect(rollbackNotStarted(null)).toBe('');
  expect(notStartedMessage({ message: 'a; the rollback did not start (busy: b)' })).toBe('the rollback did not start (busy: b)');
  // CMS's field, when it gives one, decides (empty: the last rollback started), and its own message.
  expect(rollbackNotStarted({ rollback_not_started: '', message: 'a; the rollback did not start (busy: b)' })).toBe('');
  expect(notStartedMessage({ rollback_not_started_message: 'nodeB holds it', message: 'a; the rollback did not start (busy: nodeB holds it)' })).toBe('nodeB holds it');
});

it('takes a job whose lock was forced off or that was undone with warnings as recently ended, by when it ended', () => {
  expect(isRecentEndedJob({ job_status: 'force_unlocked' })).toBe(true);
  expect(isRecentEndedJob({ job_status: 'rolled_back', rollback_result: 'rolled_back_with_warnings' })).toBe(true);
  expect(isRecentEndedJob({ job_status: 'rolled_back', rollback_result: 'rolled_back' })).toBe(false);
  expect(endedAtMs({ force_unlocked_at: 20, ended_at: 10 })).toBe(20000);
  expect(endedAtMs({ ended_at: 10 })).toBe(10000);
  expect(endedAtMs({})).toBeNull();
});

it('gives CMS\'s text alone for a line that already says what failed, and the request\'s message otherwise', () => {
  const note = 'invalid uuid or offset';
  expect(causeOnlyText({ response: { data: { message: `CMS 작업이 실패했습니다. (${note})`, data: { cmsNote: `${note} <end>` } } } })).toBe(note);
  expect(causeOnlyText({ response: { data: { message: 'storage unreadable' } } })).toBe('storage unreadable');
  expect(causeOnlyText(new Error('Network Error'))).toBe('Network Error');
});

it('reads a plan_changed list of the changed files and keys, then and now', () => {
  expect(planChangedLists({ plan_changed: 'plan: hamaster cubrid_ha.conf ha_apply_max_mem_size; now: hamaster cubrid_ha.conf ha_apply_max_mem_size,haslave databases.txt *' }))
    .toEqual({ plan: ['hamaster · cubrid_ha.conf · ha_apply_max_mem_size'], now: ['hamaster · cubrid_ha.conf · ha_apply_max_mem_size', 'haslave · databases.txt · *'] });
  expect(planChangedLists({ plan_changed: 'plan: ; now: hamaster cubrid_ha.conf ha_mode' })).toEqual({ plan: [], now: ['hamaster · cubrid_ha.conf · ha_mode'] });
  expect(planChangedLists({ plan_changed: '' })).toBeNull();
  expect(planChangedLists({})).toBeNull();
});

it('reads CMS\'s notes on a job, empty fields as none', () => {
  expect(jobNotes({ apply_none: 'yes', cancel_ignored: '', fr_changed: 'a b', sa_utilities: 'a: db (pid 1: x); b: db (pid 2: y)', stalled_takeover: 'a master 2026-12-14 10:00:00', stalled_stopped_nodes: '', stalled_unstopped: 'b', plan_error: 'p', log_error: '' }))
    .toEqual({
      applyNone: true, cancelIgnored: false, frChanged: ['a', 'b'], saUtilities: ['a: db (pid 1: x)', 'b: db (pid 2: y)'],
      stalledTakeover: { host: 'a', state: 'master', at: '2026-12-14 10:00:00' }, stalledStopped: [], stalledUnstopped: ['b'], fileErrors: ['p'],
    });
  expect(jobNotes(null).stalledTakeover).toBeNull();
});

it('reads a restart job\'s nodes from its plan, where its status has none, and leaves the host it ran on out of the others', async () => {
  const { jobNodesOf, otherJobNodes } = await import('./haPocShared');
  const restart = { nodes: null, plan: { local: { host: 'a' }, full_restart: { nodes: [{ host: 'a', role: 'master' }, { host: 'b', role: 'slave' }, null] } } };
  expect(jobNodesOf(restart)).toEqual([{ host: 'a', role: 'master' }, { host: 'b', role: 'slave' }]);
  expect(otherJobNodes(restart, null)).toEqual([{ node: 'b' }]);
  // A node add's status lists them itself.
  expect(jobNodesOf({ nodes: [{ host: 'x', role: 'slave', new: true }], plan: { full_restart: { nodes: [{ host: 'y' }] } } })).toEqual([{ host: 'x', role: 'slave', new: true }]);
  expect(jobNodesOf({})).toEqual([]);
});

it('takes a CMS answer in place of the last one and keeps only the screen\'s own fields', async () => {
  const { takeCmsAnswer } = await import('./haPocShared');
  const prev = {
    uuid: 'u1', log: 'L', offset: 1, steps: [{ no: 1 }], pollFailures: 2, pollError: 'p', requestError: 'r', registryError: 'g', forceUnlockLines: [],
    job_status: 'rollback_failed', waiting_for: 'ha_start', rollback_not_started: 'busy', rollback_lock_owner: {}, failure: {}, rollback_failed_node: 'n',
  };
  expect(takeCmsAnswer(prev, { job_status: 'rolled_back', phase: 'done' })).toEqual({
    uuid: 'u1', log: 'L', offset: 1, steps: [{ no: 1 }], pollFailures: 2, pollError: 'p', requestError: 'r', registryError: 'g', forceUnlockLines: [],
    job_status: 'rolled_back', phase: 'done',
  });
  expect(takeCmsAnswer(prev, { uuid: 'u1', steps: [{ no: 2 }] }).steps).toEqual([{ no: 2 }]);
  expect(takeCmsAnswer(null, { uuid: 'u2' })).toEqual({ uuid: 'u2', steps: [] });
});

it('reads a run\'s boot progress while it waits, what a cancelled start left running, and its warnings', async () => {
  const { jobRunNotes } = await import('./haPocShared');
  const waiting = { uuid: 'u1', job_status: 'running', waiting_for: 'master_server', boot_state: 'recovering', recovery_percent: 45, recovery_phase: 'REDO' };
  expect(jobRunNotes(waiting).boot).toEqual({ state: 'recovering', percent: 45, phase: 'REDO' });
  expect(jobRunNotes({ ...waiting, recovery_percent: undefined, recovery_phase: undefined }).boot).toEqual({ state: 'recovering', percent: null, phase: '' });
  // Only while it runs and waits.
  expect(jobRunNotes({ ...waiting, job_status: 'cancelled' }).boot).toBeNull();
  expect(jobRunNotes({ ...waiting, waiting_for: '' }).boot).toBeNull();
  const ended = { uuid: 'u1', job_status: 'cancelled', left_starting: 'ns1:cub_master:123;ns1:cub_server:456:hadb;ns2:unknown', run_warnings: 'a: taken as started; b: x' };
  expect(jobRunNotes(ended).leftStarting).toEqual([
    { host: 'ns1', program: 'cub_master', pid: '123', db: '', unknown: false },
    { host: 'ns1', program: 'cub_server', pid: '456', db: 'hadb', unknown: false },
    { host: 'ns2', program: 'unknown', pid: '', db: '', unknown: true },
  ]);
  expect(jobRunNotes(ended).runWarnings).toEqual(['a: taken as started', 'b: x']);
  // "; " between warnings: a ";" in a warning's own text stays in it.
  expect(jobRunNotes({ run_warnings: 'hamaster: its cubrid heartbeat start ended with an error (rc=1;out=x), but its databases are active: taken as started; ns1: y' }).runWarnings)
    .toEqual(['hamaster: its cubrid heartbeat start ended with an error (rc=1;out=x), but its databases are active: taken as started', 'ns1: y']);
  expect(jobRunNotes({})).toEqual({ boot: null, leftStarting: [], runWarnings: [] });
});
