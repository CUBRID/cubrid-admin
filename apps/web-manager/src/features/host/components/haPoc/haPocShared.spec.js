import { expect, it } from 'vitest';
import { causeOnlyText, endedAtMs, fullRestartPhases, isIpv4, isPlanJob, isRecentEndedJob, jobNotes, newSshNode, nodeIpOk, notStartedMessage, pathProblems, rollbackNotStarted, sshNodeMark, sshNodeState, sshTarget } from './haPocShared';

it('splits a plan check failure by path, and leaves other texts alone', () => {
  expect(pathProblems('haslave cannot write: /d/ha_add_nodes_backup (/d is not writable) /d/hadb (/d is not writable) ')).toEqual([
    { path: '/d/ha_add_nodes_backup', why: '/d is not writable' },
    { path: '/d/hadb', why: '/d is not writable' },
  ]);
  expect(pathProblems('haslave: not enough room for the backup under /d (10 bytes free, about 99 needed)')).toBeNull();
  expect(pathProblems('')).toBeNull();
});

it('counts a job as going on only while CMS says running', async () => {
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
  // So is the new nodes' first log copy from it: one that fails shows there.
  const copyFailed = [{ id: 'full_stop', state: 'done' }, { id: 'full_start_master', state: 'done' }, { id: 'full_master_server', state: 'done' },
    { id: 'full_first_copylog', state: 'failed' }, { id: 'full_start_new', state: 'pending' }, { id: 'full_wait_master', state: 'pending' }];
  expect(fullRestartPhases(copyFailed).map((p) => p.state)).toEqual(['done', 'failed', 'pending', 'pending']);
});

it('takes table fields that are not arrays, or hold null entries, as rows without them', async () => {
  const { rowsOf, warningsBesideTables } = await import('./haPocShared');
  expect(rowsOf({})).toEqual([]);
  expect(rowsOf([null, { a: 1 }, 'x'])).toEqual([{ a: 1 }]);
  expect(warningsBesideTables({ env_diffs: {}, ha_param_diffs: [null], hosts_table: 'x', archive_check: { databases: null }, warnings: ['w', null] })).toEqual([{ message: 'w' }]);
});

it('names a step by its id in Korean, and keeps CMS\'s title for an id it does not know or in English', async () => {
  const { stepTitle } = await import('./haPocShared');
  const { CM_KO } = await import('../../../../constants/cmLabels.ko');
  const { CM } = await import('../../../../constants/cmLabels');
  expect(stepTitle({ id: 'send_backup', title: 'Send the backup' }, CM_KO.haSlavePoc.stepTitles)).toBe('백업 보내기');
  expect(stepTitle({ id: 'new_step', title: 'Something new' }, CM_KO.haSlavePoc.stepTitles)).toBe('Something new');
  // The checks of an existing node and of a new one are steps of their own.
  expect(stepTitle({ id: 'node_check_existing', title: 'Check an existing node' }, CM_KO.haSlavePoc.stepTitles)).toBe('기존 노드 확인');
  expect(stepTitle({ id: 'node_check_new', title: 'Check a new node' }, CM_KO.haSlavePoc.stepTitles)).toBe('새 노드 확인');
  expect(stepTitle({ id: 'send_backup', title: 'Send the backup' }, CM.haSlavePoc.stepTitles)).toBe('Send the backup');
  expect(stepTitle({ id: 'x' }, undefined)).toBe('x');
});

it('lists a run that ended with what it changed left among the unfinished ones', async () => {
  const { isUnfinishedJob, hasUndoLeft } = await import('./haPocShared');
  const changes = [{ node: 'hasl1', kind: 'file', path: '/c/cubrid_ha.conf' }];
  // CMS lists only the jobs that run: what an ended one left says an undo is still to do.
  expect(isUnfinishedJob({ job_status: 'fail', undone: 'no', changes })).toBe(true);
  expect(isUnfinishedJob({ job_status: 'cancelled', undone: 'no', changes })).toBe(true);
  expect(isUnfinishedJob({ job_status: 'fail', changes: [], group_down: true })).toBe(true);
  for (const job_status of ['interrupted', 'rollback_blocked', 'rollback_cancelled', 'rollback_failed']) expect(hasUndoLeft({ job_status })).toBe(true);
  // Nothing changed, all of it undone, or still running: none.
  expect(isUnfinishedJob({ job_status: 'fail', undone: 'no', changes: [] })).toBe(false);
  expect(isUnfinishedJob({ job_status: 'fail', undone: 'yes', changes })).toBe(false);
  expect(hasUndoLeft({ job_status: 'rolled_back', undone: 'partly', changes })).toBe(false);
  expect(hasUndoLeft({ job_status: 'running', undone: 'no', changes })).toBe(false);
  expect(isUnfinishedJob({ job_status: 'fail', error: 'master_start_stalled' })).toBe(true);
});

it('reads why a rollback did not start from CMS\'s field, else from the message of its held jobs list', () => {
  expect(rollbackNotStarted({ rollback_not_started: 'busy', message: 'the rollback did not start (changed_after_job: x)' })).toBe('busy');
  expect(rollbackNotStarted({ message: 'stopped; the rollback did not start (changed_after_job: /c/cubrid_ha.conf)' })).toBe('changed_after_job');
  expect(rollbackNotStarted({ message: 'stopped' })).toBe('');
  expect(rollbackNotStarted(null)).toBe('');
  expect(notStartedMessage({ message: 'a; the rollback did not start (busy: b)' })).toBe('the rollback did not start (busy: b)');
  // CMS's field, when it gives one, decides (empty: the last rollback started), and its own message.
  expect(rollbackNotStarted({ rollback_not_started: '', message: 'a; the rollback did not start (busy: b)' })).toBe('');
  expect(notStartedMessage({ rollback_not_started_message: 'nodeB holds it', message: 'a; the rollback did not start (busy: nodeB holds it)' })).toBe('nodeB holds it');
});

it('takes a job that was undone with warnings as recently ended, by when it ended', () => {
  expect(isRecentEndedJob({ job_status: 'rolled_back', rollback_result: 'rolled_back_with_warnings' })).toBe(true);
  expect(isRecentEndedJob({ job_status: 'rolled_back', rollback_result: 'rolled_back' })).toBe(false);
  expect(endedAtMs({ ended_at: 10 })).toBe(10000);
  expect(endedAtMs({})).toBeNull();
});

it('gives CMS\'s text alone for a line that already says what failed, and the request\'s message otherwise', () => {
  const note = 'invalid uuid or offset';
  expect(causeOnlyText({ response: { data: { message: `CMS 작업이 실패했습니다. (${note})`, data: { cmsNote: `${note} <end>` } } } })).toBe(note);
  expect(causeOnlyText({ response: { data: { message: 'storage unreadable' } } })).toBe('storage unreadable');
  expect(causeOnlyText(new Error('Network Error'))).toBe('Network Error');
});

it('reads CMS\'s notes on a job, empty fields as none', () => {
  expect(jobNotes({ cancel_ignored: '', fr_changed: 'a b', sa_utilities: 'a: db (pid 1: x); b: db (pid 2: y)', stalled_takeover: 'a master 2026-12-14 10:00:00', stalled_stopped_nodes: '', stalled_unstopped: 'b', plan_error: 'p', log_error: '' }))
    .toEqual({
      cancelIgnored: false, frChanged: ['a', 'b'], saUtilities: ['a: db (pid 1: x)', 'b: db (pid 2: y)'],
      stalledTakeover: { host: 'a', state: 'master', at: '2026-12-14 10:00:00' }, stalledStopped: [], stalledUnstopped: ['b'], fileErrors: ['p'],
    });
  expect(jobNotes(null).stalledTakeover).toBeNull();
});

it('takes a CMS answer in place of the last one and keeps only the screen\'s own fields', async () => {
  const { takeCmsAnswer } = await import('./haPocShared');
  const prev = {
    uuid: 'u1', log: 'L', offset: 1, steps: [{ no: 1 }], pollFailures: 2, pollError: 'p', requestError: 'r', registryError: 'g',
    job_status: 'rollback_failed', waiting_for: 'ha_start', rollback_not_started: 'busy', failure: {}, rollback_failed_node: 'n',
  };
  expect(takeCmsAnswer(prev, { job_status: 'rolled_back', phase: 'done' })).toEqual({
    uuid: 'u1', log: 'L', offset: 1, steps: [{ no: 1 }], pollFailures: 2, pollError: 'p', requestError: 'r', registryError: 'g',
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

it('takes a step check for a job that is not a run, like a plan', () => {
  expect(isPlanJob({ action: 'plan' })).toBe(true);
  expect(isPlanJob({ action: 'check_server' })).toBe(true);
  expect(isPlanJob({ action: 'check_options' })).toBe(true);
  expect(isPlanJob({ action: 'run' })).toBe(false);
  expect(isPlanJob({ action: 'rollback' })).toBe(false);
  expect(isPlanJob({})).toBe(false);
});

it('says where a node\'s login stands, and marks its tab once a check ended', () => {
  const ssh = { host: 'n1', osUser: 'cubrid', osPassword: 'pw' };
  const ok = { result: 'ok', hostkey_sha256: 'SHA256:k' };
  const of = (node) => [sshNodeState(node), sshNodeMark(node)];
  expect(of({ ssh, check: null, accepted: false })).toEqual(['todo', null]);
  // The key to confirm: not a failure, nothing to mark yet.
  expect(of({ ssh, check: { result: 'hostkey_unknown', hostkey_sha256: 'SHA256:k' }, accepted: false })).toEqual(['todo', null]);
  expect(of({ ssh, check: { ...ok, report: { errors: [], warnings: [{ code: 'w' }] } }, accepted: true })).toEqual(['confirmed', 'ok']);
  // Logged in, but its check found errors.
  expect(of({ ssh, check: { ...ok, report: { errors: [{ code: 'no_room' }], warnings: [] } }, accepted: true })).toEqual(['confirmed', 'error']);
  expect(of({ ssh, check: { result: 'auth_failed' }, accepted: false })).toEqual(['failed', 'error']);
  expect(of({ ssh, check: { error: 'Network Error' }, accepted: false })).toEqual(['failed', 'error']);
});
