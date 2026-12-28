import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rollback: vi.fn(), cancel: vi.fn(), forceUnlock: vi.fn(), status: vi.fn(), held: vi.fn(), forceUnlockLine: vi.fn() }));
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
vi.mock('../../hostApi', () => ({ hostApi: { haAddNodesRollback: mocks.rollback, haAddNodesCancel: mocks.cancel, haAddNodesForceUnlock: mocks.forceUnlock, haAddNodesStatus: mocks.status, haHeldJobs: mocks.held, haAddNodesForceUnlockLine: mocks.forceUnlockLine } }));
import HaJobProgress from './HaJobProgress';
import { jobAfterParts } from './haPocShared';
import { CM } from '../../../../constants/cmLabels';
import { CM_KO } from '../../../../constants/cmLabels.ko';

let container;
let root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

it('names the node and database of each step, and lists what could not be undone', async () => {
  const job = {
    uuid: 'u1',
    job_status: 'fail',
    phase: 'done',
    step_no: 3,
    step_count: 4,
    step_node: 'nodeX1',
    step_db: 'hadb',
    steps: [
      { no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', state: 'done' },
      { no: 3, stage: 'S10', id: 'send_backup', title: 'Send the backup', node: 'nodeX1', db: 'hadb', state: 'failed', detail: 'nodeX1: a test transfer failed' },
    ],
    unrestored: [{ node: 'nodeS1', kind: 'config', path: '/home/cubrid/CUBRID/conf/cubrid_ha.conf' }],
    log: '',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.textContent).toContain('Step 3 / 4, Send the backup (nodeX1 · hadb)');
  expect(container.querySelector('[data-testid="ha-stage-group-backup"]').textContent)
    .toBe('Backup and transfer3S10Send the backupnodeX1hadbfailednodeX1: a test transfer failed');
  expect(container.querySelector('[data-testid="ha-job-unrestored"]').textContent)
    .toBe('Not undone (check these by hand)nodeS1 · config · /home/cubrid/CUBRID/conf/cubrid_ha.conf');
});

it('says a started run this server could not keep will not be in the job list once closed', async () => {
  const job = { uuid: 'u1', job_status: 'running', phase: 'run', steps: [], log: '', registryError: 'ENOSPC: no space left on device' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM_KO.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-registry-error"]').textContent)
    .toBe('작업은 진행되지만 이 서버에 기록하지 못했습니다(ENOSPC: no space left on device). 이 창이나 브라우저를 닫으면 작업 목록에 나오지 않습니다.');
});

it('says what a running job waits for and for how long, and nothing once it ended', async () => {
  const job = { uuid: 'u1', job_status: 'running', phase: 'run', step_no: 5, step_count: 9, waiting_for: 'master_server', waiting_node: 'nodeA', waiting_sec: 754, steps: [], log: '' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM_KO.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-waiting"]').textContent).toBe('옛 Master nodeA의 DB 서버 실행 대기 중(경과 12분)');
  for (const id of ['master_server', 'master_active', 'ha_start', 'start_command', 'promoted_active']) {
    expect(CM.haSlavePoc.waitingFor[id](1, 'n')).toContain('n');
    expect(CM_KO.haSlavePoc.waitingFor[id](1, 'n')).toContain('n');
  }
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, job_status: 'cancelled' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-waiting"]')).toBeNull();
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, waiting_for: 'other' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-waiting"]')).toBeNull();
});

it('tags the promotion steps on a single server, and leaves them out on an HA host', async () => {
  const job = {
    uuid: 'u1', job_status: 'success', phase: 'done', step_no: 2, step_count: 2,
    steps: [
      { no: 1, stage: 'S4', id: 'convert_stop', title: 'Stop the running databases', node: '', db: '', state: 'done' },
      { no: 2, stage: 'S11', id: 'new_config', title: 'Prepare the new node', node: 'nodeX1', db: '', state: 'done' },
    ],
    log: '',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} promoting />));
  expect(container.querySelector('[data-testid="ha-stage-group-promote"]').textContent).toBe('Single DB → promote to HA master1S4Stop the running databasesdone');
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-steps"]').textContent).not.toContain('Stop the running databases');
  expect(container.textContent).not.toContain('Single DB → promote to HA master');
});

it('undoes an interrupted job with every node\'s login, then polls it again', async () => {
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  let job = { uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [{ role: 'slave', host: 'nx1', osPassword: 'pw' }], existingNodes: [{ host: 'hasl1', osPassword: 'pw' }] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} recovery />));
  expect(container.textContent).toContain('The job stopped mid-way');
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Undo').click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', nodes, []);
  expect(job).toMatchObject({ job_status: 'running', phase: 'rollback' });
});

it('reads the job again when the undo\'s answer came late, instead of failing it, and says when it did not start', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const late = Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' });
    mocks.rollback.mockReset();
    mocks.rollback.mockRejectedValue(late);
    mocks.status.mockReset();
    mocks.status.mockResolvedValueOnce({ uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [] })
      .mockResolvedValue({ uuid: 'u1', action: 'rollback', job_status: 'running', phase: 'rollback', steps: [] });
    let job = { uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [], log: '' };
    const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
    const nodes = { newNodes: [], existingNodes: [] };
    await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} recovery />));
    await act(async () => container.querySelector('[data-testid="ha-job-undo"]').click());
    expect(container.querySelector('[data-testid="ha-job-undo-late"]').textContent).toBe('No answer in time: reading the job\'s state again');
    expect(container.querySelector('[data-testid="ha-job-undo"]').disabled).toBe(true);
    expect(job.requestError).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(job).toMatchObject({ job_status: 'running', phase: 'rollback', requestError: null });
    expect(container.querySelector('[data-testid="ha-job-undo-late"]')).toBeNull();
    expect(mocks.rollback).toHaveBeenCalledTimes(1);

    // Still as it was when the time is up: the undo did not start.
    job = { uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [], log: '' };
    mocks.status.mockResolvedValue({ uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [] });
    await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} recovery />));
    await act(async () => container.querySelector('[data-testid="ha-job-undo"]').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 3100); });
    expect(job).toMatchObject({ job_status: 'interrupted', requestError: 'The undo did not start' });
    expect(mocks.rollback).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('undoes again with the lost host\'s takeover agreed after CMS refused the undo at the HA group lock', async () => {
  mocks.rollback.mockReset();
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  let job = { uuid: 'u1', action: 'rollback', job_status: 'fail', phase: 'done', error: 'lock_owner_unreachable', lock_held: false, steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [], existingNodes: [] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  const undo = container.querySelector('[data-testid="ha-job-undo"]');
  expect(undo.disabled).toBe(true);
  await act(async () => container.querySelector('[data-testid="ha-job-lost-owner-confirm"] input, input[data-testid="ha-job-lost-owner-confirm"]').click());
  expect(undo.disabled).toBe(false);
  await act(async () => undo.click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', nodes, [], { takeOverLostOwner: true });
  expect(job).toMatchObject({ job_status: 'running', phase: 'rollback' });
  // Refused the same way again: agreed again before the next undo.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, job_status: 'fail', phase: 'done', error: 'lock_owner_unreachable' }} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-undo"]').disabled).toBe(true);
  // A run refused at the lock changed nothing: no undo, no box.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, action: 'run', job_status: 'fail', phase: 'done', error: 'lock_owner_unreachable' }} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-job-lost-owner-confirm"]')).toBeNull();
});

it('offers the undo again a moment later when another job holds the lock, refused at once or by the undo job', async () => {
  mocks.rollback.mockReset();
  const owner = { host: 'nodeB', uuid: 'o1', task: 'ha_task', job: 'add_nodes', status: 'running' };
  mocks.rollback.mockResolvedValueOnce({ busy: true, error: 'busy', message: 'held by o1 (port 8001 accepts connections)', lock_owner: owner });
  mocks.rollback.mockResolvedValueOnce({ uuid: 'u1', job_status: 'running' });
  let job = { uuid: 'u1', action: 'run', job_status: 'interrupted', phase: 'done', steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [], existingNodes: [] };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { host: () => ({ hosts: [] }), user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const show = (j) => act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={j} setJob={setJob} L={CM.haSlavePoc} W={CM.haAddSlave} rollbackNodes={nodes} /></Provider>));
  await show(job);
  const undo = () => container.querySelector('[data-testid="ha-job-undo"]');
  expect(undo().textContent).toBe('Undo');
  await act(async () => undo().click());
  // Refused at once: the job's state stays, the job holding the lock shown, the undo offered again.
  expect(job).toMatchObject({ job_status: 'interrupted' });
  await show(job);
  expect(container.querySelector('[data-testid="ha-job-undo-busy"]').textContent).toContain('held by o1 (port 8001 accepts connections)');
  expect(undo().textContent).toBe('Roll back again in a moment');
  await act(async () => undo().click());
  expect(mocks.rollback).toHaveBeenCalledTimes(2);
  expect(job).toMatchObject({ job_status: 'running', phase: 'rollback' });
  // Refused by the undo job itself (its status): the same.
  await show({ uuid: 'u1', action: 'rollback', job_status: 'fail', phase: 'done', error: 'busy', message: 'held by o2', lock_held: false, steps: [], log: '' });
  expect(container.querySelector('[data-testid="ha-job-undo-busy"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-job-busy"]').textContent).toContain('held by o2');
  expect(undo().textContent).toBe('Roll back again in a moment');
});

it('says a rollback that did not start, keeps the job as it was, and offers the way on by its reason', async () => {
  mocks.rollback.mockReset();
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  let job = { uuid: 'u1', action: 'run', job_status: 'interrupted', phase: 'done', error: 'interrupted', rollback_not_started: 'busy',
    message: 'the job stopped without finishing; the rollback did not start (busy: nodeB holds it, port 8001 accepts connections)', steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [], existingNodes: [] };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { host: () => ({ hosts: [] }), user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const show = (j) => act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={j} setJob={setJob} L={CM.haSlavePoc} W={CM.haAddSlave} causes={CM.haAddSlave.sshCauses} rollbackNodes={nodes} /></Provider>));
  await show(job);
  expect(container.querySelector('[data-testid="ha-job-rollback-not-started"]').textContent)
    .toBe('The rollback did not start (Another HA job is running on this group). The job is left as it was.');
  expect(container.querySelector('[data-testid="ha-job-busy"]').textContent).toContain('the rollback did not start (busy: nodeB holds it, port 8001 accepts connections)');
  const undo = () => container.querySelector('[data-testid="ha-job-undo"]');
  expect(undo().textContent).toBe('Roll back again in a moment');
  expect(undo().disabled).toBe(false);
  // CMS's own fields (c4919ac): the reason alone, and the job that refused it to open (not the job's own lock owner).
  const hosted = configureStore({ reducer: { host: () => ({ hosts: [{ uid: 'h3', alias: 'apply-host' }] }), user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const refused = {
    ...job, rollback_not_started_message: 'nodeC holds it', lock_owner: { host: 'self', uuid: 'own', task: 'ha_task', job: 'add_nodes', hostUid: 'h3' },
    rollback_lock_owner: { host: 'nodeC', uuid: 'j3', task: 'ha_task', job: 'add_nodes', status: 'running', hostUid: 'h3' },
  };
  await act(async () => root.render(<Provider store={hosted}><HaJobProgress hostUid="h1" setJob={setJob} L={CM.haSlavePoc} W={CM.haAddSlave} causes={CM.haAddSlave.sshCauses} rollbackNodes={nodes} job={refused} /></Provider>));
  const box = container.querySelector('[data-testid="ha-job-busy"]');
  expect(box.textContent).toContain('nodeC holds it');
  expect(box.textContent).not.toContain('the rollback did not start');
  expect(container.querySelector('[data-testid="ha-job-busy-owner"]').textContent).toBe('HA node add · apply-host · running');
  expect(container.querySelector('[data-testid="ha-job-busy-open"]')).not.toBeNull();
  // The lost host's lock: the takeover agreed first, for this undo.
  // (An older CMS without the field: read from the message.)
  const { rollback_not_started: _field, ...older } = job;
  await show({ ...older, message: 'x; the rollback did not start (lock_owner_unreachable: nodeZ does not answer)' });
  expect(container.querySelector('[data-testid="ha-job-busy"]')).toBeNull();
  expect(undo().textContent).toBe('Undo');
  expect(undo().disabled).toBe(true);
  await act(async () => container.querySelector('[data-testid="ha-job-lost-owner-confirm"] input, input[data-testid="ha-job-lost-owner-confirm"]').click());
  await act(async () => undo().click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', nodes, [], { takeOverLostOwner: true });
});

it('takes an undone job as ended, and offers Undo again after a blocked one', async () => {
  const nodes = { newNodes: [], existingNodes: [] };
  const render = (job) => act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} rollbackNodes={nodes} recovery />));
  const buttons = () => [...container.querySelectorAll('button')].map((b) => [b.textContent, b.disabled]);
  await render({ uuid: 'u1', job_status: 'rolled_back', phase: 'done', steps: [], log: '' });
  expect(buttons()).toEqual([['Cancel', true]]);
  await render({ uuid: 'u1', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '' });
  expect(buttons()).toEqual([['Cancel', true], ['Undo again', false]]);
  expect(container.textContent).toContain('The undo stopped');
});

it('names the node and command an undo stopped on, says to undo again after it ends, and undoes again in the POC too', async () => {
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  let job = { uuid: 'u1', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '', error: 'rollback_incomplete',
    error_action: 'A command may still run on nodeB (restoreslave): wait until it ends there (ps -ef on that node), then roll this job back again',
    blocked_node: 'nodeB', blocked_command: 'restoreslave -s slave -m nodeA hadb' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [], existingNodes: [{ host: 'nodeB', osPassword: 'pw' }] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} sshLabels={CM.haAddSlave.sshLabels} rollbackNodes={nodes} />));
  const box = container.querySelector('[data-testid="ha-job-blocked"]');
  expect(container.querySelector('[data-testid="ha-job-blocked-where"]').textContent).toBe('nodeB · restoreslave -s slave -m nodeA hadb');
  expect(box.textContent).toContain('The undo stopped: the node did not answer');
  expect(box.textContent).toContain('once it has ended (ps -ef on that node), undo again');
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent).toContain('then roll this job back again');
  await act(async () => container.querySelector('[data-testid="ha-job-blocked-undo"]').click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', nodes, []);
  expect(job).toMatchObject({ job_status: 'running', phase: 'rollback' });
});

it('shows an undo step not tried as waiting for the next undo, apart from one that failed', async () => {
  const job = { uuid: 'u1', job_status: 'rollback_blocked', phase: 'done', log: '', blocked_node: 'haxn', blocked_reason: 'connection_gone',
    steps: [
      { no: 9, stage: 'S11', id: 'new_config', title: 'Write the new node\'s HA settings', node: 'haxn', state: 'rollback_not_tried', detail: 'haxn: not tried (the connection to haxn is gone)' },
      { no: 10, stage: 'S12', id: 'keep_old_db', title: 'Keep the old database aside', node: 'hasl1', state: 'rollback_failed', detail: 'hasl1: mv failed' },
      { no: 11, stage: 'S13', id: 'restore', title: 'Restore', node: 'hasl2', state: 'some_new_state' },
    ] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  const stateOf = (text) => [...container.querySelectorAll('[data-testid="ha-job-steps"] li span')].find((s) => s.textContent === text);
  expect(stateOf('rollback_not_tried').className).toContain('text-amber-600');
  expect(stateOf('rollback_failed').className).toContain('text-rose-500');
  // A state this screen does not know shows as it is, without a color.
  expect(stateOf('some_new_state').className).not.toMatch(/text-(rose|amber|emerald)/);
});

it('words the stopped undo by why it stopped (CMS blocked_reason), and asks again for the password of the node it lost', async () => {
  mocks.rollback.mockReset();
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  const base = { uuid: 'u1', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '', error: 'rollback_incomplete', blocked_node: 'haxn', blocked_command: 'remove' };
  let job = { ...base, blocked_reason: 'connection_gone', lost_nodes: ['haxn'] };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [{ role: 'slave', host: 'haxn', osPassword: 'old' }], existingNodes: [{ host: 'hasl1', osPassword: 'ps' }] };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const render = (j, L = CM.haSlavePoc) => act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={j} setJob={setJob} L={L} rollbackNodes={nodes} /></Provider>));
  const box = () => container.querySelector('[data-testid="ha-job-blocked"]');
  const todo = () => container.querySelector('[data-testid="ha-job-blocked-todo"]').textContent;

  await render(job, CM_KO.haSlavePoc);
  expect(box().querySelector('h4').textContent).toBe('되돌리기가 멈춤: 노드에 연결할 수 없음');
  expect(todo()).toBe('네트워크와 노드를 확인한 뒤 다시 되돌리기를 누름(그 노드의 OS 비밀번호를 다시 넣음). 그때까지 다른 HA 작업은 막혀 있음');
  expect(box().textContent).not.toContain('ps -ef');

  await render(job);
  expect(box().querySelector('h4').textContent).toBe('The undo stopped: the node cannot be reached');
  await act(async () => container.querySelector('[data-testid="ha-job-blocked-undo"]').click());
  const dialog = document.querySelector('[data-testid="ha-relog-modal"]');
  expect(dialog.textContent).toContain('haxn OS password');
  expect(mocks.rollback).not.toHaveBeenCalled();
  await act(async () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click());

  await render({ ...base, blocked_reason: 'no_answer' }, CM_KO.haSlavePoc);
  expect(box().querySelector('h4').textContent).toBe('되돌리기가 멈춤: 노드가 답하지 않음');
  expect(todo()).toContain('ps -ef');

  // a job file from before CMS said why: no answer
  for (const reason of [undefined, '']) {
    await render({ ...base, blocked_reason: reason }, CM_KO.haSlavePoc);
    expect(box().querySelector('h4').textContent).toBe('되돌리기가 멈춤: 노드가 답하지 않음');
  }

  await render({ ...base, blocked_reason: 'still_running' }, CM_KO.haSlavePoc);
  expect(box().querySelector('h4').textContent).toBe('되돌리기가 멈춤: 노드에서 명령이 아직 실행 중임');
  expect(todo()).toBe('그 노드에서 명령이 끝난 뒤(그 노드에서 ps -ef로 확인) 다시 되돌리기를 누름. 그때까지 다른 HA 작업은 막혀 있음');

  await render({ ...base, blocked_reason: 'something_new' }, CM_KO.haSlavePoc);
  expect(box().querySelector('h4').textContent).toBe(CM_KO.haSlavePoc.blockedTitle);
  expect(todo()).toBe(CM_KO.haSlavePoc.blockedTodo);
});

it('words a blocked job with nothing undone yet as not undone, with the undo as its button, and one undone in part or without the value as a stopped undo', async () => {
  mocks.rollback.mockReset();
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  const base = { uuid: 'u1', action: 'run', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '', error: 'no_response', blocked_node: 'nodeB', blocked_command: 'restoreslave' };
  let job = base;
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [], existingNodes: [{ host: 'nodeB', osPassword: 'pw' }] };
  const render = (j, L = CM.haSlavePoc) => act(async () => {
    job = j;
    root.render(<HaJobProgress hostUid="h1" job={j} setJob={setJob} L={L} causes={CM.haAddSlave.sshCauses} sshLabels={CM.haAddSlave.sshLabels} rollbackNodes={nodes} />);
  });
  const title = () => container.querySelector('[data-testid="ha-job-blocked"] h4').textContent;
  const todo = () => container.querySelector('[data-testid="ha-job-blocked-todo"]').textContent;
  const undo = () => container.querySelector('[data-testid="ha-job-blocked-undo"]');

  // The automatic undo held back before it began: nothing undone.
  const held = { ...base, auto_rollback: 'yes', auto_rollback_result: 'rollback_blocked', undone: 'no' };
  for (const [reason, by] of [[undefined, 'no_answer'], ['no_answer', 'no_answer'], ['still_running', 'still_running'], ['connection_gone', 'connection_gone'], ['check_failed', 'check_failed']]) {
    for (const L of [CM.haSlavePoc, CM_KO.haSlavePoc]) {
      await render({ ...held, blocked_reason: reason }, L);
      expect(title()).toBe(L.notYetUndoneBy[by].title);
      expect(todo()).toBe(L.notYetUndoneBy[by].todo);
      expect(undo().textContent).toBe(L.rollback);
    }
  }
  await render({ ...held, blocked_reason: 'no_answer' });
  expect(title()).toBe('Not undone yet: the node did not answer');
  expect(todo()).not.toContain('again');
  expect(undo().textContent).toBe('Undo');
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
  await render({ ...held, blocked_reason: 'no_answer' }, CM_KO.haSlavePoc);
  expect(title()).toBe('아직 되돌리지 않음: 노드가 답하지 않음');
  expect(todo()).not.toContain('다시 되돌리기');
  expect(undo().textContent).toBe('되돌리기');
  // A reason this screen does not know: the general words, also not as an undo again.
  await render({ ...held, blocked_reason: 'something_new' });
  expect(title()).toBe(CM.haSlavePoc.notYetUndoneTitle);
  expect(todo()).toBe(CM.haSlavePoc.notYetUndoneTodo);

  // An undo on request that undid nothing reads the same.
  await render({ ...base, action: 'rollback', undone: 'no', blocked_reason: 'connection_gone' });
  expect(title()).toBe('Not undone yet: the node cannot be reached');
  expect(undo().textContent).toBe('Undo');

  // Undone in part, and a job file without the value: the undo stopped, to undo again.
  for (const undone of ['partly', undefined, '']) {
    await render({ ...held, undone, blocked_reason: 'no_answer' });
    expect(title()).toBe('The undo stopped: the node did not answer');
    expect(todo()).toContain('undo again');
    expect(undo().textContent).toBe('Undo again');
  }

  // The button starts the undo either way.
  await render({ ...held, blocked_reason: 'no_answer' });
  await act(async () => undo().click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', nodes, []);
});

it('says where a failed run stopped, why, what to do, what may still run and what it changed, with no undo in the POC', async () => {
  const job = {
    uuid: 'u1', action: 'run', job_status: 'fail', phase: 'done', step_no: 21, step_count: 40,
    error: 'no_answer', message: 'haxs1: no answer in 30 s', error_action: 'Check haxs1', undone: 'no',
    failure: { no: 21, stage: 'S13', step: 'restore', node: 'haxs1', command: 'cubrid restoreslave -s master hadb', cause: '', stderr: 'restoreslave: timed out', action: '' },
    steps: [
      { no: 20, stage: 'S12', id: 'keep_old_db', title: 'Keep the old database aside', node: 'haxr1', db: 'hadb2', state: 'done' },
      { no: 21, stage: 'S13', id: 'restore', title: 'Restore', node: 'haxs1', db: 'hadb', state: 'failed', detail: 'x' },
    ],
    changes: [
      { node: 'haxs1', stage: 'S11', step: 'new_config', kind: 'file', path: '/c/cubrid_ha.conf' },
      { node: 'haxr1', stage: 'S11', step: 'new_config', kind: 'file', path: '/c/cubrid_ha.conf' },
      { node: 'haxs1', stage: 'S12', step: 'keep_old_db', kind: 'folder', path: '/d/hadb', detail: '-> /d/hadb.ha_add_nodes_u1 (may not have happened)' },
    ],
    remote_maybe_running: [{ node: 'haxs1', what: 'restoreslave hadb' }],
    unrestored: [{ node: 'haxs1', kind: 'config', path: '/c' }],
    log: '',
  };
  const W = CM.haAddSlave;
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={W.sshCauses} sshLabels={W.sshLabels} rollbackNodes={{ newNodes: [], existingNodes: [] }} />));
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  expect(q('ha-failure').textContent).toContain('Failed: stopped here');
  expect(q('ha-failure-step').textContent).toBe('Stopped at: Step 21 / 40 (S13) Restore · haxs1 · hadb');
  expect(q('ha-failure').textContent).toContain('Stopped without undoing');
  expect(q('ha-failure-cause').textContent)
    .toBe('Cause: The node did not answer in time — haxs1: no answer in 30 sCommand: cubrid restoreslave -s master hadb'
      + 'To do: Check haxs1Detail: restoreslave: timed out');
  expect(q('ha-failure-running').textContent).toContain('haxs1 · restoreslave hadb');
  expect([...container.querySelectorAll('[data-testid="ha-failure-changed-haxs1"]')].map((r) => r.textContent))
    .toEqual(['haxs1S11file · new_config/c/cubrid_ha.conf', 'S12folder · keep_old_db/d/hadb-> /d/hadb.ha_add_nodes_u1 (may not have happened)']);
  expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel']);
});

it('says where a cancelled run stopped, and that nothing changed', async () => {
  const job = { uuid: 'u1', job_status: 'cancelled', phase: 'done', step_no: 3, step_count: 9, error: 'cancelled', message: 'cancelled before backup',
    steps: [{ no: 3, stage: 'S9', id: 'backup', title: 'Back up', node: 'hamaster', db: 'hadb', state: 'pending' }], changes: [], log: '' };
  const W = CM.haAddSlave;
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={W.sshCauses} sshLabels={W.sshLabels} />));
  expect(container.querySelector('[data-testid="ha-failure"]').textContent).toContain('Cancelled: stopped here');
  expect(container.querySelector('[data-testid="ha-failure-step"]').textContent).toBe('Stopped at: Step 3 / 9 (S9) Back up · hamaster · hadb');
  expect(container.querySelector('[data-testid="ha-failure-changed"]').textContent).toContain('Nothing changed');
  expect(container.querySelector('[data-testid="ha-failure-running"]')).toBeNull();
});

it('says what the automatic undo did, without the change list or a cancel\'s "nothing was undone" once it ran', async () => {
  const W = CM.haAddSlave;
  const base = { uuid: 'u1', action: 'run', phase: 'done', steps: [], changes: [], log: '', auto_rollback: 'yes', error_action: 'Nothing was undone; see the changes so far' };
  const show = async (job) => {
    await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...base, ...job }} setJob={() => {}} L={CM.haSlavePoc} causes={W.sshCauses} sshLabels={W.sshLabels} />));
    const line = container.querySelector('[data-testid="ha-failure-undone"]');
    return { undone: line?.dataset.undone ?? null, text: line?.textContent ?? null, changed: Boolean(container.querySelector('[data-testid="ha-failure-changed"]')) };
  };
  expect(await show({ job_status: 'cancelled', error: 'cancelled', undone: 'yes', auto_rollback_result: 'rolled_back' }))
    .toEqual({ undone: 'yes', text: 'The changes were undone automatically.', changed: false });
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent).not.toContain('Nothing was undone');
  // A failed undo: where it failed, and what came back there.
  expect(await show({
    job_status: 'rollback_failed', error: 'ssh_failed', undone: 'partly', auto_rollback_result: 'rollback_failed',
    rollback_failed_node: 'ns1', rollback_failed_command: 'undo_file /c/cubrid_ha.conf', rollback_failed_output: 'permission denied',
  })).toEqual({ undone: 'failed', text: 'The automatic undo did not finish.', changed: false });
  expect(container.querySelector('[data-testid="ha-failure-undo-failed"]').textContent).toBe('Undo failed at: ns1 · undo_file /c/cubrid_ha.confpermission denied');
  // Cancelled during the automatic undo: said so (what is left is in the undo's cancel box).
  expect((await show({ job_status: 'rollback_cancelled', error: 'cancelled', undone: 'partly', auto_rollback_result: 'rollback_cancelled', rollback_remaining: 'ns1 undo_file /c/x' })).undone)
    .toBe('cancelled');
  // On hold: the blocked box goes on with the node and command.
  expect(await show({ job_status: 'rollback_blocked', error: 'no_response', undone: 'no', auto_rollback_result: 'rollback_blocked', auto_rollback_note: 'may still run', blocked_node: 'ns1', blocked_command: 'restoreslave' }))
    .toEqual({ undone: 'blocked', text: 'The automatic undo is on hold.may still run', changed: false });
  expect(container.querySelector('[data-testid="ha-job-blocked-where"]').textContent).toBe('ns1 · restoreslave');
  // Left alone (a stalled old master): CMS's reason, and the change list as without an undo.
  expect(await show({ job_status: 'fail', error: 'master_start_stalled', undone: 'no', auto_rollback_result: 'not_run', auto_rollback_note: 'the old master did not become active' }))
    .toEqual({ undone: 'notRun', text: 'Not undone automatically.the old master did not become active', changed: true });
  expect(await show({ auto_rollback: 'no', job_status: 'fail', error: 'ssh_failed', undone: 'no', auto_rollback_result: '' }))
    .toMatchObject({ undone: 'no', changed: true });
  // After an automatic undo CMS gives a failure with no step: the failed step is named instead.
  await show({
    job_status: 'fail', error: 'ssh_failed', undone: 'yes', auto_rollback_result: 'rolled_back', step_count: 5,
    failure: { no: 0, stage: '', step: '', node: '', command: '', cause: 'ssh_failed', stderr: '', action: '' },
    steps: [
      { no: 2, stage: 'S2', id: 'new_config', title: 'Prepare the new node', node: 'ns1', db: '', state: 'rolled_back' },
      { no: 3, stage: 'S3', id: 'send_backup', title: 'Send the backup', node: 'ns1', db: 'hadb', state: 'failed' },
    ],
  });
  expect(container.querySelector('[data-testid="ha-failure-step"]').textContent).toBe('Stopped at: Step 3 / 5 (S3) Send the backup · ns1 · hadb');
  // An undo asked afterwards (action rollback) is not the run's own: no line.
  expect(await show({ action: 'rollback', job_status: 'rolled_back', error: '', undone: 'no' })).toMatchObject({ undone: null });
});

it('offers the undo of an interrupted run in the POC too (CMS keeps its lock until then), once at a time', async () => {
  let job = { uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  let answer;
  mocks.rollback.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const nodes = { newNodes: [], existingNodes: [{ host: 'hasl1', sshPort: 22, osUser: 'cubrid', osPassword: 'pw' }] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.textContent).toContain('The job stopped mid-way');
  const undo = container.querySelector('[data-testid="ha-job-undo"]');
  await act(async () => undo.click());
  // While the request is on its way, the button is off.
  expect(undo.disabled).toBe(true);
  await act(async () => undo.click());
  expect(mocks.rollback).toHaveBeenCalledTimes(1);
  await act(async () => answer({ uuid: 'u1' }));
  expect(job).toMatchObject({ job_status: 'running', phase: 'rollback' });
});

it('asks again only for the passwords of the nodes it lost before undoing, and keeps none', async () => {
  mocks.rollback.mockReset();
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  let job = { uuid: 'u1', job_status: 'rollback_failed', phase: 'done', error: 'connection_lost', lost_nodes: ['haxs1'], steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = {
    newNodes: [{ role: 'slave', host: 'haxs1', osPassword: 'old' }, { role: 'replica', host: 'haxr1', osPassword: 'pr' }],
    existingNodes: [{ host: 'hasl1', osPassword: 'ps' }],
  };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  await act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} recovery /></Provider>));
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Undo').click());
  const dialog = document.querySelector('[data-testid="ha-relog-modal"]');
  expect(dialog.textContent).toContain('haxs1 OS password');
  expect(dialog.textContent).not.toContain('haxr1');
  const input = dialog.querySelector('input[type=password]');
  expect(input.value).toBe('');
  const undo = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Undo');
  expect(undo().disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'new');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => undo().click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', {
    newNodes: [{ role: 'slave', host: 'haxs1', osPassword: 'new' }, { role: 'replica', host: 'haxr1', osPassword: 'pr' }],
    existingNodes: [{ host: 'hasl1', osPassword: 'ps' }],
  }, []);
  expect(document.querySelector('[data-testid="ha-relog-modal"]')).toBeNull();
});

it('shows a failed node login on undo per node and asks those passwords again', async () => {
  mocks.rollback.mockReset();
  mocks.rollback.mockResolvedValueOnce({
    login_failed: true, error: 'auth_failed', message: 'hasl1: Permission denied', error_action: 'Check the password',
    node_checks: [{ node: 'hasl1', code: 'auth_failed', message: 'hasl1: Permission denied', action: 'Check the password' }, { node: 'haxs1', code: 'ok' }],
  });
  let job = { uuid: 'u1', job_status: 'interrupted', phase: 'done', steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [{ role: 'slave', host: 'haxs1', osPassword: 'a' }], existingNodes: [{ host: 'hasl1', osPassword: 'b' }] };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const W = CM.haAddSlave;
  await act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} causes={W.sshCauses} sshLabels={W.sshLabels} recovery /></Provider>));
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Undo').click());
  expect(container.querySelector('[data-testid="ha-undo-login-failed-hasl1"]').textContent)
    .toBe('hasl1 · Cause: Wrong user or passwordTo do: Check the passwordDetail: hasl1: Permission denied');
  expect(container.querySelector('[data-testid="ha-undo-login-failed-haxs1"]')).toBeNull();
  expect(job.job_status).toBe('interrupted');
  const dialog = document.querySelector('[data-testid="ha-relog-modal"]');
  expect([...dialog.querySelectorAll('label')].map((l) => l.textContent.trim())).toEqual(['hasl1 OS password']);
});

it('does not say nothing changed when CMS gives no list, nor repeat the message as the detail', async () => {
  const job = { uuid: 'u1', job_status: 'rollback_blocked', phase: 'done', step_no: 12, step_count: 21, error: 'connection_lost',
    message: 'connection to haslave broke', steps: [{ no: 12, stage: 'S13', id: 'restore', title: 'Restore', node: 'haslave', db: 'hadb', state: 'failed', detail: 'connection to haslave broke' }], log: '' };
  const W = CM.haAddSlave;
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={W.sshCauses} sshLabels={W.sshLabels} />));
  expect(container.querySelector('[data-testid="ha-failure-changed"]').textContent).toContain('CMS gave no list of what changed');
  expect(container.querySelector('[data-testid="ha-failure-changed"]').textContent).not.toContain('Nothing changed');
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent).not.toContain('Detail:');
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent).toContain('what changed is still there');
});

it('lists the nodes whose cub_master still uses the old host name settings, with each reason', async () => {
  const job = { uuid: 'u1', job_status: 'success', phase: 'done', steps: [], log: '',
    restart_pending: [
      { host: 'nodeA', reasons: ['hosts_added', 'use_user_hosts_changed'], detail: 'cub_master runs on the old name settings (new names: nodeD)' },
      { host: 'nodeB', reasons: ['broker_restart', 'some_new_reason'], detail: '' },
    ] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  const box = container.querySelector('[data-testid="ha-job-restart-pending"]');
  expect(box.textContent).toContain('the new ones apply when cub_master restarts, and for the broker with cubrid broker restart');
  expect(container.querySelector('[data-testid="ha-job-restart-pending-nodeA"]').textContent)
    .toBe('nodeA: New host names added to cubrid_hosts.conf, use_user_hosts changed to yescub_master runs on the old name settings (new names: nodeD)');
  expect(container.querySelector('[data-testid="ha-job-restart-pending-nodeB"]').textContent).toBe('nodeB: Broker restart needed (cubrid broker restart), some_new_reason');

  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, restart_pending: [] }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-restart-pending"]')).toBeNull();
});

it('shows the full restart phases and its downtime, and undoes a stalled old master only once the second interruption is agreed', async () => {
  mocks.rollback.mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  const setJob = vi.fn();
  const job = { uuid: 'u1', job_status: 'fail', phase: 'done', error: 'master_start_stalled', message: 'nodeA (the old master) did not become active', log: '',
    full_restart_downtime_sec: 42,
    steps: [
      { no: 20, stage: 'S18', id: 'full_stop', title: 'Full restart: stop', node: 'nodeA', state: 'done' },
      { no: 21, stage: 'S18', id: 'full_start_master', title: 'Full restart: start the old master', node: 'nodeA', state: 'done' },
      { no: 22, stage: 'S18', id: 'full_master_server', title: 'Full restart: wait until the old master\'s databases run', node: 'nodeA', state: 'done' },
      { no: 23, stage: 'S18', id: 'first_copylog', title: 'First copy of the replication log (from the restarted master)', node: 'nodeX1', db: 'hadb', state: 'done' },
      { no: 24, stage: 'S18', id: 'full_wait_master', title: 'Full restart: wait', node: 'nodeA', state: 'failed' },
      { no: 25, stage: 'S18', id: 'full_start_existing', title: 'Full restart: start the existing node', node: 'nodeB', state: 'pending' },
    ] };
  const nodes = { newNodes: [{ host: 'nodeX1', osPassword: 'pw' }], existingNodes: [{ host: 'nodeB', osPassword: 'pw' }] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-full-restart"]').textContent).toBe('Full restart:Stop→Start the old master→Wait until active→Start the others');
  expect(container.querySelector('[data-testid="ha-job-full-phase-waitActive"]').dataset.state).toBe('failed');
  expect(container.querySelector('[data-testid="ha-job-full-downtime"]').textContent).toBe('Whole service down for 42 s');
  expect(container.querySelector('[data-testid="ha-stage-group-fullRestart"]').textContent).toContain('Full restart');
  // The new node's first log copy from the restarted master stays in the full restart's group (one group, not split).
  expect(container.querySelectorAll('[data-testid="ha-stage-group-fullRestart"]')).toHaveLength(1);
  expect(container.querySelector('[data-testid="ha-stage-group-fullRestart"]').textContent).toContain('First copy of the replication log (from the restarted master)');
  expect(container.querySelector('[data-testid="ha-stage-group-restore"]')).toBeNull();
  const undo = container.querySelector('[data-testid="ha-job-stalled-undo"]');
  expect(undo.disabled).toBe(true);
  await act(async () => container.querySelector('[data-testid="ha-job-stalled"] input[type="checkbox"]').click());
  expect(undo.disabled).toBe(false);
  await act(async () => undo.click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', nodes, []);

  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, error: 'command_failed' }} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-stalled"]')).toBeNull();
});

it('shows per node and database whether it replicates from the master, with the log positions and delays', async () => {
  const job = { uuid: 'u1', job_status: 'fail', phase: 'done', error: 'repl_not_caught_up', message: 'nodeX1 hadb: behind', steps: [], log: '',
    replication_checks: [
      { node: 'nodeX1', db_name: 'hadb', replication_verified: false, target_lsa: '120|4096', master_eof_lsa: '130|0', copied_append_lsa: '118|0', applied_final_lsa: '110|512', copy_delay_pages: '2', apply_delay_pages: '10', message: 'replication record (type 39) at 112|80 not applied yet' },
      { node: 'nodeX1', db_name: 'hadb2', replication_verified: true, basis: 'no_replication_records', target_lsa: '50|0', master_eof_lsa: '50|0', copied_append_lsa: '50|0', applied_final_lsa: '49|0', copy_delay_pages: '0', apply_delay_pages: '1', message: '' },
      { node: 'nodeX1', db_name: 'hadb3', replication_verified: true, basis: 'applied_lsa', target_lsa: '70|0', master_eof_lsa: '70|0', copied_append_lsa: '70|0', applied_final_lsa: '70|0', copy_delay_pages: '0', apply_delay_pages: '0', message: '' },
    ] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} sshLabels={CM.haAddSlave.sshLabels} />));
  expect(container.querySelector('[data-testid="ha-job-repl-check-nodeX1-hadb"]').textContent).toBe('nodeX1hadbNot verified-120|4096130|0118|0110|512210replication record (type 39) at 112|80 not applied yet');
  expect(container.querySelector('[data-testid="ha-job-repl-check-nodeX1-hadb2"]').textContent).toContain('VerifiedNo replication record to apply up to the target');
  expect(container.querySelector('[data-testid="ha-job-repl-check-nodeX1-hadb3"]').textContent).toContain('VerifiedThe applied position reached the target');
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent).toContain('did not catch up with the master in time');
});

it('says what to do by the code in Korean, keeping CMS\'s own line below as its detail; in English CMS\'s line as it is', async () => {
  const { CM_KO } = await import('../../../../constants/cmLabels.ko');
  const { NodeLoginFailure } = await import('./SshProblem');
  const job = {
    uuid: 'u1', action: 'run', job_status: 'fail', phase: 'done', steps: [], changes: [], log: '',
    error: 'no_answer', message: 'haxs1: no answer in 30 s', error_action: 'Check haxs1', undone: 'no',
  };
  const K = CM_KO.haAddSlave;
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM_KO.haSlavePoc} causes={K.sshCauses} sshLabels={K.sshLabels} />));
  const cause = container.querySelector('[data-testid="ha-failure-cause"]').textContent;
  expect(cause).toContain(`할 일: ${K.sshCauses.no_answer.todo}`);
  expect(container.querySelector('[data-testid="ha-failure-cms-todo"]').textContent).toBe('상세: Check haxs1');

  const W = CM.haAddSlave;
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={W.sshCauses} sshLabels={W.sshLabels} />));
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent).toContain('To do: Check haxs1');
  expect(container.querySelector('[data-testid="ha-failure-cms-todo"]')).toBeNull();

  // Per node, as a failed login shows it.
  const failure = { error: 'auth_failed', node_checks: [{ node: 'hasl1', code: 'auth_failed', message: 'hasl1: Permission denied', action: 'Check the password of cubrid on hasl1' }] };
  await act(async () => root.render(<NodeLoginFailure failure={failure} causes={K.sshCauses} labels={K.sshLabels} title="t" testId="nl" />));
  expect(container.querySelector('[data-testid="nl-hasl1"]').textContent)
    .toBe(`hasl1 · 원인: ${K.sshCauses.auth_failed.cause}할 일: ${K.sshCauses.auth_failed.todo}상세: Check the password of cubrid on hasl1상세: hasl1: Permission denied`);
  // A code without our words: CMS's line stays the line to do.
  await act(async () => root.render(<NodeLoginFailure failure={{ error: 'x', node_checks: [{ node: 'n1', code: 'new_code', message: '', action: 'Do this' }] }} causes={K.sshCauses} labels={K.sshLabels} title="t" testId="nl" />));
  expect(container.querySelector('[data-testid="nl-n1"]').textContent).toBe('n1 · 원인: new_code할 일: Do this');
});

it('offers to leave a node gone for good out of an undo that stopped, asks first, leaves its password out, and lists what was left', async () => {
  let job = {
    uuid: 'u1', action: 'rollback', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '',
    blocked_node: 'haxs1', blocked_command: 'restoreslave', lost_nodes: ['haxs1'],
    unrestored: [{ node: 'haxs1', kind: 'dir', path: '/d/hadb' }, { node: 'hasl1', kind: 'config', path: '/c' }],
    nodes: [{ host: 'hamaster', role: 'master' }, { host: 'hasl1', role: 'slave' }, { host: 'haxs1', role: 'slave', new: true }],
  };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  mocks.rollback.mockResolvedValue({ uuid: 'u1' });
  const nodes = { newNodes: [{ role: 'slave', host: 'haxs1', osPassword: 'a' }], existingNodes: [{ host: 'hasl1', osPassword: 'b' }] };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const show = () => act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} /></Provider>));
  await show();
  const offer = container.querySelector('[data-testid="ha-job-abandon"]');
  expect([...offer.querySelectorAll(':scope > [data-testid^="ha-job-abandon-"]')].map((r) => r.querySelector('b').textContent)).toEqual(['haxs1', 'hasl1']);
  await act(async () => offer.querySelector('[data-testid="ha-job-abandon-haxs1-open"]').click());
  const dialog = document.querySelector('[data-testid="ha-abandon-modal"]');
  expect(dialog.querySelector('[data-testid="ha-abandon-items"]').textContent).toBe('Left on this nodedir · /d/hadb');
  expect(dialog.querySelector('[data-testid="ha-abandon-master"]')).toBeNull();
  const go = dialog.querySelector('[data-testid="ha-abandon-go"]');
  expect(go.disabled).toBe(true);
  await act(async () => dialog.querySelector('input[type="checkbox"]').click());
  await act(async () => go.click());
  // In this tab the passwords are held, and the lost node is the one left out: nothing to ask.
  expect(document.querySelector('[data-testid="ha-relog-modal"]')).toBeNull();
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u1', { newNodes: [], existingNodes: [{ host: 'hasl1', osPassword: 'b' }] }, ['haxs1']);

  job = { ...job, job_status: 'rolled_back', abandoned_nodes: ['haxs1'], abandoned: [{ node: 'haxs1', kind: 'dir', path: '/d/hadb' }], steps: [{ no: 3, stage: 'S10', id: 'send_backup', title: 'Send the backup', node: 'haxs1', db: '', state: 'abandoned', detail: 'haxs1: not undone (the node was abandoned)' }] };
  await show();
  expect(container.querySelector('[data-testid="ha-job-abandoned"]').textContent).toBe('Left on the nodes left out of the undo (haxs1)haxs1 · dir · /d/hadb');
  expect(container.querySelector('[data-testid="ha-job-abandon"]')).toBeNull();
});

it('leaves out a node whose name does not resolve on the CMS host only once the user agrees they checked it elsewhere', async () => {
  let job = {
    uuid: 'u1', action: 'rollback', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '',
    blocked_node: 'haxs1', blocked_command: 'restoreslave', lost_nodes: ['haxs1'],
    unrestored: [{ node: 'haxs1', kind: 'dir', path: '/d/hadb' }],
    nodes: [{ host: 'hamaster', role: 'master' }, { host: 'haxs1', role: 'slave', new: true }],
  };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  mocks.rollback.mockReset().mockResolvedValueOnce({ refused: true, error: 'abandon_node_unchecked', message: 'haxs1 does not resolve on this server', error_action: 'Check it' })
    .mockResolvedValueOnce({ uuid: 'u1' });
  const nodes = { newNodes: [{ role: 'slave', host: 'haxs1', osPassword: 'a' }], existingNodes: [] };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  const show = () => act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} rollbackNodes={nodes} /></Provider>));
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-abandon-haxs1"] button').click());
  const dialog = document.querySelector('[data-testid="ha-abandon-modal"]');
  await act(async () => dialog.querySelector('input[type="checkbox"]').click());
  await act(async () => dialog.querySelector('[data-testid="ha-abandon-go"]').click());
  expect(mocks.rollback).toHaveBeenLastCalledWith('h1', 'u1', { newNodes: [], existingNodes: [] }, ['haxs1']);
  await show();
  expect(job.requestError).toContain('could not be checked that it is gone');
  const ask = container.querySelector('[data-testid="ha-job-abandon-unchecked"]');
  expect(ask.textContent).toContain('I checked from another machine that haxs1 is gone for good');
  const go = container.querySelector('[data-testid="ha-job-abandon-unchecked-go"]');
  expect(go.disabled).toBe(true);
  await act(async () => container.querySelector('input[data-testid="ha-job-abandon-unchecked-confirm"]').click());
  await act(async () => container.querySelector('[data-testid="ha-job-abandon-unchecked-go"]').click());
  expect(mocks.rollback).toHaveBeenLastCalledWith('h1', 'u1', { newNodes: [], existingNodes: [] }, ['haxs1'], { confirmAbandonUnchecked: true });
  await show();
  expect(container.querySelector('[data-testid="ha-job-abandon-unchecked"]')).toBeNull();
});

it('shows CMS\'s notes on a job: the plan that changed, nothing to restart, a cancel not taken, a stalled start, the utilities that refused it, the files not read', async () => {
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const changed = {
    uuid: 'a1', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'plan_changed',
    plan_changed: 'plan: ; now: hamaster cubrid_ha.conf ha_apply_max_mem_size,haslave cubrid_ha.conf ha_copy_sync_mode',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={changed} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-plan-changed').textContent).toContain('The changed settings that need a restart differ since the plan');
  expect([...q('ha-job-plan-changed-plan').querySelectorAll('span')].map((x) => x.textContent)).toEqual(['In the plan', '-']);
  expect([...q('ha-job-plan-changed-now').querySelectorAll('span')].map((x) => x.textContent))
    .toEqual(['Now', 'hamaster · cubrid_ha.conf · ha_apply_max_mem_size', 'haslave · cubrid_ha.conf · ha_copy_sync_mode']);
  const ended = {
    uuid: 'a2', action: 'run', job_status: 'success', phase: 'done', steps: [], log: '', plan_changed: '',
    apply_none: 'yes', cancel_ignored: 'yes', fr_changed: 'haslave harep', plan_error: '', log_error: 'the log cannot be read: Permission denied',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={ended} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-plan-changed')).toBeNull();
  expect(q('ha-job-apply-none').textContent).toBe('Nothing needed a restart: only the copies of the applied settings were kept.');
  expect(q('ha-job-cancel-ignored')).not.toBeNull();
  expect(q('ha-job-fr-changed').textContent).toBe('What runs besides HA changed after the plan on: haslave, harep');
  expect([...q('ha-job-file-errors').querySelectorAll('span')].map((x) => x.textContent)).toEqual(['CMS could not read the job\'s files:', 'the log cannot be read: Permission denied']);
  const stalled = {
    uuid: 'a3', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'master_start_stalled',
    stalled_takeover: 'hanew master 2026-12-14 15:00:01', stalled_stopped_nodes: 'hanew', stalled_unstopped: 'haslave',
    sa_utilities: 'harep: hadb (pid 42: loaddb -S hadb); haslave: hadb (pid 7: csql -S hadb)',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={stalled} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-stalled-takeover').textContent).toBe('hanew became master (2026-12-14 15:00:01)');
  expect([...q('ha-job-stalled-unstopped').querySelectorAll('span')].map((x) => x.textContent)).toEqual(['haslave']);
  expect([...q('ha-job-stalled-stopped').querySelectorAll('span')].map((x) => x.textContent)).toEqual(['hanew']);
  expect([...q('ha-job-sa-utilities').querySelectorAll('span')].map((x) => x.textContent))
    .toEqual(['harep: hadb (pid 42: loaddb -S hadb)', 'haslave: hadb (pid 7: csql -S hadb)']);
  // None of it: nothing shown.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ uuid: 'a4', action: 'run', job_status: 'success', phase: 'done', steps: [], log: '', stalled_takeover: '', sa_utilities: '' }} setJob={() => {}} L={CM.haSlavePoc} />));
  for (const id of ['ha-job-stalled-takeover', 'ha-job-sa-utilities', 'ha-job-apply-none', 'ha-job-file-errors', 'ha-job-fr-changed']) expect(q(id)).toBeNull();
});

it('warns that the group is not started again when the old master is left out', async () => {
  const job = {
    uuid: 'u1', job_status: 'rollback_failed', phase: 'done', steps: [], log: '', error: 'rollback_incomplete',
    rollback_failed_node: 'hamaster', unrestored: [], nodes: [{ host: 'hamaster', role: 'master' }],
  };
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  await act(async () => root.render(<Provider store={store}><HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} rollbackNodes={{ newNodes: [], existingNodes: [{ host: 'hamaster' }] }} /></Provider>));
  await act(async () => container.querySelector('[data-testid="ha-job-abandon-hamaster"] button').click());
  const dialog = document.querySelector('[data-testid="ha-abandon-modal"]');
  expect(dialog.querySelector('[data-testid="ha-abandon-master"]').textContent).toContain('does not start the HA group');
  expect(dialog.querySelector('[data-testid="ha-abandon-items-later"]')).not.toBeNull();
});

it('offers the undo of a failed run that keeps the HA lock, and says why', async () => {
  const job = { uuid: 'u1', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'ssh_failed', lock_held: true, undone: 'no' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} rollbackNodes={{ newNodes: [], existingNodes: [] }} />));
  expect(container.querySelector('[data-testid="ha-job-undo"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="ha-job-lock-held"]').textContent).toContain('keeps the HA lock until it is undone');
  // One that does not keep it: no undo in the POC.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, lock_held: false }} setJob={() => {}} L={CM.haSlavePoc} rollbackNodes={{ newNodes: [], existingNodes: [] }} />));
  expect(container.querySelector('[data-testid="ha-job-undo"]')).toBeNull();
});

const withStore = async (node, hosts = []) => {
  const { Provider } = await import('react-redux');
  const { configureStore } = await import('@reduxjs/toolkit');
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }), host: () => ({ hosts }) } });
  return <Provider store={store}>{node}</Provider>;
};

it('lists the other nodes keeping the job\'s lock line in the force unlock window, then removes each after its host', async () => {
  const hosts = [{ uid: 'h1', address: '10.0.0.1' }, { uid: 'h2', address: 'hasl1' }, { uid: 'h3', address: 'harep' }];
  let job = {
    uuid: 'u5', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', lock_held: true,
    nodes: [{ host: 'hamaster', local: true }, { host: 'hasl1' }, { host: 'harep' }, { host: 'hanew' }],
  };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const show = async () => { await act(async () => root.render(await withStore(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} />, hosts))); };
  // hasl1 keeps the line, harep does not; hanew is not a host in NCA.
  mocks.held.mockReset().mockImplementation(async (uid) => (uid === 'h2' ? { jobs: [], group_lock: { uuid: 'u5', host: 'hamaster' } } : { jobs: [], group_lock: {} }));
  mocks.forceUnlock.mockReset().mockResolvedValue({ uuid: 'u5', job_status: 'force_unlocked', previous_status: 'fail', lock_removed: true, group_lock_removed: true });
  mocks.forceUnlockLine.mockReset().mockResolvedValue({ uuid: 'u5', job_status: 'group_lock_line_removed', group_lock_removed: true, lock_removed: false });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-force-unlock"]').click());
  const dialog = document.querySelector('[data-testid="ha-force-unlock-modal"]');
  expect(dialog.querySelector('[data-testid="ha-force-unlock-lines"]').textContent).toBe('Nodes whose lock line of this job goes toohasl1, hanew');
  expect(mocks.held.mock.calls.map((c) => c[0]).sort()).toEqual(['h2', 'h3']);
  await act(async () => dialog.querySelector('input[type="checkbox"]').click());
  await act(async () => dialog.querySelector('[data-testid="ha-force-unlock-go"]').click());
  expect(mocks.forceUnlock).toHaveBeenCalledWith('h1', 'u5');
  expect(mocks.forceUnlockLine.mock.calls).toEqual([['h2', 'u5']]);
  await show();
  expect(container.querySelector('[data-testid="ha-job-force-unlock-lines"]').textContent).toBe('Lock line on each nodehasl1: removedhanew: not sent: not a host in NCA');

  // A node's CMS refused it: not removed, with its words.
  job = { ...job, job_status: 'fail', lock_held: true, forceUnlockLines: undefined };
  mocks.forceUnlockLine.mockResolvedValue({ refused: true, error: 'no_such_job', message: 'no such job: u5' });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-force-unlock"]').click());
  await act(async () => document.querySelector('[data-testid="ha-force-unlock-modal"] input[type="checkbox"]').click());
  await act(async () => document.querySelector('[data-testid="ha-force-unlock-go"]').click());
  await show();
  expect(container.querySelector('[data-testid="ha-job-force-unlock-line-hasl1"]').textContent).toBe('hasl1: not removed (no such job: u5)');
  expect(CM_KO.haSlavePoc.lineNotRemoved('no such job: u5')).toBe('못 지움 (no such job: u5)');
  expect(CM_KO.haSlavePoc.lineUnregistered).toBe('보내지 못함: NCA에 등록되지 않은 호스트');
});

it('lists the files changed after the job when the undo refused them, and undoes over them only when agreed', async () => {
  mocks.rollback.mockReset().mockResolvedValue({ uuid: 'u6', job_status: 'running' });
  const nodes = { newNodes: [], existingNodes: [] };
  let job = {
    uuid: 'u6', action: 'rollback', job_status: 'interrupted', phase: 'done', steps: [], log: '', lock_held: true,
    error: 'changed_after_job', rollback_not_started: 'changed_after_job', changed_files: 'hasl1:/c/conf/cubrid_ha.conf hamaster:/c/conf/cubrid.conf', changed_kept: '',
  };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-changed-files"]').textContent)
    .toBe('Files changed again after the jobhasl1:/c/conf/cubrid_ha.confhamaster:/c/conf/cubrid.confUndo over these files');
  const undo = container.querySelector('[data-testid="ha-job-undo"]');
  expect(undo.disabled).toBe(true);
  await act(async () => container.querySelector('input[data-testid="ha-job-overwrite-changed-confirm"], [data-testid="ha-job-overwrite-changed-confirm"] input').click());
  expect(undo.disabled).toBe(false);
  await act(async () => undo.click());
  expect(mocks.rollback).toHaveBeenCalledWith('h1', 'u6', nodes, [], { overwriteChanged: true });

  // Undone over them: the copies kept, no agreement asked.
  job = { uuid: 'u6', action: 'rollback', job_status: 'rolled_back', phase: 'done', steps: [], log: '', changed_files: 'hasl1:/c/conf/cubrid_ha.conf', changed_kept: 'hasl1:/c/conf/cubrid_ha.conf.changed.ab12.1700000000' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-changed-files"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-job-changed-kept"]').textContent).toBe('Changed files kept as copieshasl1:/c/conf/cubrid_ha.conf.changed.ab12.1700000000');

  // The automatic undo did not run for them: the same list and agreement.
  job = { uuid: 'u7', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', lock_held: true, auto_rollback_result: 'not_run', changed_files: 'hasl1:/c/conf/cubrid_ha.conf' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} />));
  expect(container.querySelector('[data-testid="ha-job-changed-files"]').textContent).toContain('hasl1:/c/conf/cubrid_ha.conf');
  expect(container.querySelector('[data-testid="ha-job-undo"]').disabled).toBe(true);
});

it('lets go of a held lock by force after the user agrees, also without the job\'s record, and says what it means', async () => {
  let job = { uuid: 'u1', action: 'run', job_status: 'rollback_failed', phase: 'done', steps: [], log: '', error: 'rollback_incomplete', lock_held: true, changes: [] };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const show = async () => {
    const el = await withStore(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} sshLabels={CM.haAddSlave.sshLabels} />);
    await act(async () => root.render(el));
  };
  mocks.forceUnlock.mockReset().mockResolvedValue({ uuid: 'u1', job_status: 'force_unlocked', previous_status: 'rollback_failed' });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-force-unlock"]').click());
  const dialog = document.querySelector('[data-testid="ha-force-unlock-modal"]');
  expect(dialog.querySelector('[data-testid="ha-force-unlock-note"]').textContent).toBe('Start HA by hand after this. The changes left are not undone.');
  expect(dialog.querySelector('[data-testid="ha-force-unlock-others"]').textContent).toBe('Once unlocked, other jobs can change this node too.');
  const go = dialog.querySelector('[data-testid="ha-force-unlock-go"]');
  expect(go.disabled).toBe(true);
  await act(async () => dialog.querySelector('input[type="checkbox"]').click());
  await act(async () => go.click());
  expect(mocks.forceUnlock).toHaveBeenCalledWith('h1', 'u1');
  expect(job).toMatchObject({ job_status: 'force_unlocked', lock_held: false, force_unlocked_from: 'rollback_failed' });
  await show();
  expect(container.querySelector('[data-testid="ha-job-force-unlocked"]').textContent).toContain('(was: rollback_failed, ');
  expect(job.force_unlocked_at).toBeGreaterThan(0);

  // CMS found no line of the job left in this host's lock file (lock_removed false): still let go, as CMS answered.
  job = { uuid: 'u3', action: 'run', job_status: 'rollback_failed', phase: 'done', steps: [], log: '', lock_held: true };
  mocks.forceUnlock.mockResolvedValueOnce({ uuid: 'u3', job_status: 'force_unlocked', previous_status: 'rollback_failed', lock_removed: false, group_lock_removed: true });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-force-unlock"]').click());
  await act(async () => document.querySelector('[data-testid="ha-force-unlock-modal"] input[type="checkbox"]').click());
  await act(async () => document.querySelector('[data-testid="ha-force-unlock-go"]').click());
  await show();
  expect(container.querySelector('[data-testid="ha-job-force-unlocked"]').textContent).toContain('(was: rollback_failed, ');
  expect(container.querySelector('[data-testid="ha-job-force-unlock"]')).toBeNull();
  // Still a run that ended unwell: what it changed stays shown.
  expect(container.querySelector('[data-testid="ha-failure"]')).not.toBeNull();

  // Refused while it runs: its words, the job left as it was.
  job = { uuid: 'u2', action: 'run', job_status: 'interrupted', phase: 'done', steps: [], log: '', lock_held: true };
  mocks.forceUnlock.mockResolvedValue({ refused: true, error: 'job_running', message: 'the job is still running: u2' });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-force-unlock"]').click());
  await act(async () => document.querySelector('[data-testid="ha-force-unlock-modal"] input[type="checkbox"]').click());
  await act(async () => document.querySelector('[data-testid="ha-force-unlock-go"]').click());
  expect(job.job_status).toBe('interrupted');
  expect(job.requestError).toBe('The job is still running: Cancel it, wait for its end, then try again. (the job is still running: u2)');
});

it('keeps a job as it was when its undo or cancel is refused, and shows a job CMS no longer has as such', async () => {
  let job = { uuid: 'u1', action: 'rollback', job_status: 'rollback_blocked', phase: 'done', steps: [], log: '', lock_held: true, blocked_node: 'haxs1' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const show = async () => { const el = await withStore(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} rollbackNodes={{ newNodes: [], existingNodes: [] }} />); await act(async () => root.render(el)); };
  mocks.rollback.mockReset().mockResolvedValue({ refused: true, error: 'abandon_node_alive', message: 'haxs1 answers on the network' });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-blocked-undo"]').click());
  expect(job.job_status).toBe('rollback_blocked');
  expect(job.requestError).toContain('The node answers on the network (it is not gone)');
  // Refused before it started for a cause on this server: ours, then CMS's text (its fix).
  mocks.rollback.mockReset().mockResolvedValue({ refused: true, error: 'script_unsafe', message: 'ha_node.sh: group-writable (chmod g-w)' });
  await show();
  await act(async () => container.querySelector('[data-testid="ha-job-blocked-undo"]').click());
  expect(job.job_status).toBe('rollback_blocked');
  expect(job.requestError).toBe('This host\'s job script folder permissions are not safe: Set the script folder\'s owner and permissions back (ha_node.sh: group-writable (chmod g-w))');

  job = { uuid: 'u3', action: 'run', job_status: 'running', phase: 'run', steps: [], log: '' };
  mocks.cancel.mockReset().mockResolvedValue({ refused: true, error: 'job_not_running', message: 'no such running job: u3' });
  await show();
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click());
  expect(job.job_status).toBe('running');
  expect(job.requestError).toContain('The job has already ended: nothing to cancel');
  mocks.cancel.mockResolvedValue({ uuid: 'u3', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such running job: u3' });
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click());
  expect(job.job_status).toBe('gone');
  await show();
  expect(container.querySelector('[data-testid="ha-job-gone"]')).not.toBeNull();
});

it('keeps a running job as it was when CMS could not send it the cancel (cancel_failed), with CMS\'s reason', async () => {
  let job = { uuid: 'u4', action: 'run', job_status: 'running', phase: 'run', steps: [], log: '' };
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  mocks.cancel.mockReset().mockResolvedValue({ refused: true, error: 'cancel_failed', message: 'the cancel could not be sent to the job: Operation not permitted' });
  const el = await withStore(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} />);
  await act(async () => root.render(el));
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click());
  expect(job.job_status).toBe('running');
  expect(job.requestError).toBe('The cancel could not be sent to the job: Check the job\'s state again. (the cancel could not be sent to the job: Operation not permitted)');
});

it('warns of what an ended job could not tidy up: the nodes keeping its group lock line or without their config copy, and the backups left', async () => {
  const done = { uuid: 'u1', action: 'run', job_status: 'success', phase: 'done', steps: [], log: '', lock_release_failed: '', backup_left: 'hamaster:/home/cubrid/bk/ha_add_nodes_u1;hanew:/home/cubrid/rbk/ha_add_nodes_u1;' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={done} setJob={() => {}} L={CM.haSlavePoc} />));
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  expect(q('ha-job-end-left').textContent).toContain('Not tidied up at the job\'s end');
  expect([...q('ha-job-backup-left').querySelectorAll('span')].map((x) => x.textContent))
    .toEqual(['hamaster:/home/cubrid/bk/ha_add_nodes_u1', 'hanew:/home/cubrid/rbk/ha_add_nodes_u1']);
  expect(q('ha-job-lock-release-failed')).toBeNull();
  expect(q('ha-job-apply-mark-failed')).toBeNull();
  // A success whose config copies were not kept on some nodes: that line only.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...done, backup_left: '', apply_mark_failed: 'hanew haslave' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-apply-mark-failed').textContent).toBe('Config file copy not kept on: hanew, haslave');
  expect(q('ha-job-backup-left')).toBeNull();
  const failed = { uuid: 'u2', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'ssh_failed', lock_release_failed: 'haslave harep', backup_left: '' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={failed} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-lock-release-failed').textContent).toBe('HA group lock not released on: haslave, harep');
  expect(q('ha-job-backup-left')).toBeNull();
  // Nothing left (CMS gives the fields empty), or still running: no box.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...failed, lock_release_failed: '' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-end-left')).toBeNull();
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...failed, job_status: 'running' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-end-left')).toBeNull();
});

it('lists what the job found on the nodes: who does not see whom, the HA ports blocked, the nodes that started HA by themselves, and a port test listener left', async () => {
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const spans = (id) => [...q(id).querySelectorAll('span')].map((x) => x.textContent);
  const notSeen = {
    uuid: 'u1', action: 'run', job_status: 'rollback_failed', phase: 'done', steps: [], log: '', error: 'nodes_not_seen',
    message: 'after 90 s: haslave does not see harep (unknown); harep does not see haslave (not listed)',
    nodes_not_seen: 'haslave does not see harep (unknown); harep does not see haslave (not listed)',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={notSeen} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-nodes-not-seen').textContent).toContain('Nodes that do not see each other (heartbeat)');
  expect(spans('ha-job-nodes-not-seen')).toEqual(['haslave does not see harep (unknown)', 'harep does not see haslave (not listed)']);
  expect(q('ha-job-port-blocked')).toBeNull();
  expect(q('ha-job-self-started')).toBeNull();
  const blocked = {
    uuid: 'u2', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'port_blocked',
    port_blocked: 'hamaster -> hanew UDP 59901 (nothing arrived); haslave -> hanew TCP 1523 (refused)',
    listener_left: 'hanew:/home/cubrid/CUBRID/tmp/ha_port_listen.t1 (pid 42, ends by itself after 90 s)',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={blocked} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(spans('ha-job-port-blocked')).toEqual(['hamaster -> hanew UDP 59901 (nothing arrived)', 'haslave -> hanew TCP 1523 (refused)']);
  expect(q('ha-job-listener-left').textContent).toBe('Port test listener not stopped:hanew:/home/cubrid/CUBRID/tmp/ha_port_listen.t1 (pid 42, ends by itself after 90 s)');
  // A job that ended well can still name the nodes that started HA by themselves in its full restart (stopped again).
  const selfStarted = { uuid: 'u3', action: 'run', job_status: 'success', phase: 'done', steps: [], log: '', self_started: 'haslave:slave harep:unknown' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={selfStarted} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-self-started').textContent).toContain('Started HA by themselves during the full restart (stopped again)');
  expect(spans('ha-job-self-started')).toEqual(['haslave (slave)', 'harep (unknown)']);
  expect(q('ha-job-nodes-not-seen')).toBeNull();
  // Empty fields (CMS gives them empty): no box.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...selfStarted, self_started: '', nodes_not_seen: '', port_blocked: '', listener_left: '' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(q('ha-job-self-started')).toBeNull();
  expect(q('ha-job-end-left')).toBeNull();
});

it('keeps the lock shown held after an automatic undo whose HA check failed, with the undo and the force unlock', async () => {
  const job = {
    uuid: 'u1', action: 'run', job_status: 'rollback_failed', phase: 'done', steps: [], log: '', error: 'restart_failed',
    message: 'harep: cannot start HA; undone, but HA does not run on harep', undone: 'partly', auto_rollback: 'yes', auto_rollback_result: 'rollback_failed',
    rollback_failed_node: 'harep', lock_held: true,
    error_action: 'This job keeps the HA lock: Every change was undone automatically, but HA does not run on harep: check there why',
  };
  const el = await withStore(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} sshLabels={CM.haAddSlave.sshLabels} rollbackNodes={{ newNodes: [], existingNodes: [] }} />);
  await act(async () => root.render(el));
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  expect(q('ha-job-lock-held').textContent).toContain('keeps the HA lock until it is undone');
  expect(q('ha-job-undo')).not.toBeNull();
  expect(q('ha-job-force-unlock')).not.toBeNull();
  expect(q('ha-failure-cause').textContent).toContain('Every change was undone automatically, but HA does not run on harep');
});

it('names a check that got no answer in time by the precheck_failed cause, with CMS\'s message', async () => {
  const job = { uuid: 'u1', action: 'plan', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'precheck_failed', message: 'cannot read the free room of /home/cubrid/bk: no answer in time' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} sshLabels={CM.haAddSlave.sshLabels} />));
  expect(container.querySelector('[data-testid="ha-failure-cause"]').textContent)
    .toContain('Cause: The check of this host failed — cannot read the free room of /home/cubrid/bk: no answer in time');
});

it('lists the warnings of a rollback that undid everything, after an undo on request or an automatic one', async () => {
  const warn = 'hasl1: not checked, HA did not fully run there when the job started (stopped); hasl2: HA does not run now (no cub_master)';
  const asked = { uuid: 'u1', action: 'rollback', job_status: 'rolled_back', phase: 'done', steps: [], log: '', rollback_result: 'rolled_back_with_warnings', rollback_warnings: warn };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={asked} setJob={() => {}} L={CM.haSlavePoc} />));
  const box = container.querySelector('[data-testid="ha-job-rollback-warnings"]');
  expect([...box.querySelectorAll('span')].map((s) => s.textContent)).toEqual([
    'hasl1: not checked, HA did not fully run there when the job started (stopped)',
    'hasl2: HA does not run now (no cub_master)',
  ]);
  const auto = { uuid: 'u2', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', auto_rollback: 'yes', auto_rollback_result: 'rolled_back', rollback_result: 'rolled_back_with_warnings', rollback_warnings: 'hasl1: x' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={auto} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-rollback-warnings"]').textContent).toContain('hasl1: x');
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...asked, rollback_result: 'rolled_back' }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-rollback-warnings"]')).toBeNull();
});

it('lists the earlier node\'s records when the run stopped over them, what it removed, and that an undo did not put them back', async () => {
  const job = {
    uuid: 'u1', action: 'run', job_status: 'fail', phase: 'done', steps: [], log: '', error: 'dba_login_failed', message: 'hamaster: the dba login to hadb failed',
    old_records: [{ node: 'hamaster', role: 'master', db: 'hadb', host: 'hax', folder: '/c/hadb_hax', folder_exists: true, copied_log_path: '/c/hadb_hax', row: true, replication_running: false }],
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} causes={CM.haAddSlave.sshCauses} />));
  expect(container.querySelector('[data-testid="ha-job-old-records-hamaster-hadb"]').textContent).toBe('hamasterMasterhadbYesYesNo');
  expect(container.querySelector('[data-testid="ha-job-old-records"] input')).toBeNull();
  expect(container.querySelector('[data-testid="ha-job-old-records-removed"]')).toBeNull();

  const undone = {
    uuid: 'u2', action: 'rollback', job_status: 'rolled_back', phase: 'done', steps: [], log: '', old_records: job.old_records,
    old_records_removed: [{ node: 'hamaster', kind: 'folder', db: '', count: 1 }, { node: 'hamaster', kind: 'row', db: 'hadb', count: 1 }],
    old_records_restored: 'no',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={undone} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-old-records"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-job-old-records-removed-hamaster-folder"]').textContent).toBe('hamaster · Log copy folders: 1');
  expect(container.querySelector('[data-testid="ha-job-old-records-removed-hamaster-row-hadb"]').textContent).toBe('hamaster · Applied positions (rows) · hadb: 1');
  expect(container.querySelector('[data-testid="ha-job-old-records-removed-not-restored"]')).not.toBeNull();
});

it('says when a job\'s lock was let go by force and from which state, as CMS\'s status gives it on opening it again', async () => {
  const at = 1765400000;
  const job = { uuid: 'u1', action: 'run', job_status: 'force_unlocked', phase: 'done', steps: [], log: '', lock_held: false, force_unlocked_from: 'rollback_blocked', force_unlocked_at: at };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-force-unlocked"]').textContent)
    .toBe(`The lock was let go by force (was: rollback_blocked, ${new Date(at * 1000).toLocaleString()}). Nothing this job changed was undone. Lock lines left on the other nodes come as old locks with the next plan.`);
  expect(container.querySelector('[data-testid="ha-job-force-unlock"]')).toBeNull();
  // A CMS without the two: no parentheses.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...job, force_unlocked_from: undefined, force_unlocked_at: undefined }} setJob={() => {}} L={CM.haSlavePoc} />));
  expect(container.querySelector('[data-testid="ha-job-force-unlocked"]').textContent).toMatch(/^The lock was let go by force\. /);
});

it('takes a cancel during the undo, after asking again, and can be kept undoing', async () => {
  mocks.cancel.mockReset().mockResolvedValue({ phase: 'rollback' });
  const job = { uuid: 'u1', job_status: 'running', phase: 'rollback', step_no: 2, step_count: 5, steps: [], log: '' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  expect(q('ha-job-cancel').disabled).toBe(false);

  await act(async () => q('ha-job-cancel').click());
  expect(q('ha-job-cancel-undo-ask').textContent).toContain(CM.haSlavePoc.cancelUndoAsk);
  expect(mocks.cancel).not.toHaveBeenCalled();
  await act(async () => q('ha-job-cancel-undo-keep').click());
  expect(q('ha-job-cancel-undo-ask')).toBeNull();
  expect(mocks.cancel).not.toHaveBeenCalled();

  await act(async () => q('ha-job-cancel').click());
  await act(async () => q('ha-job-cancel-undo-go').click());
  expect(mocks.cancel).toHaveBeenCalledWith('h1', 'u1');
  expect(q('ha-job-cancel-undo-ask')).toBeNull();
});

it('cancels a run (not an undo) at once, as before', async () => {
  mocks.cancel.mockReset().mockResolvedValue({ phase: 'run' });
  const job = { uuid: 'u1', job_status: 'running', phase: 'run', step_no: 2, step_count: 5, steps: [], log: '' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} />));
  await act(async () => container.querySelector('[data-testid="ha-job-cancel"]').click());
  expect(mocks.cancel).toHaveBeenCalledWith('h1', 'u1');
  expect(container.querySelector('[data-testid="ha-job-cancel-undo-ask"]')).toBeNull();
});

it('after an undo was cancelled: where it stopped, what it left, and the processes that were starting', async () => {
  const job = {
    uuid: 'u1', job_status: 'rollback_cancelled', phase: 'rollback', steps: [], log: '',
    rollback_stopped_step: 'Restore cubrid_ha.conf', rollback_stopped_node: 'nodeS1',
    rollback_remaining: 'nodeS1: cubrid_ha.conf; nodeS1: databases.txt', rollback_left_starting: 'nodeS1: cub_server hadb',
  };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM_KO.haSlavePoc} />));
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  expect(q('ha-job-undo-cancelled-at').textContent).toBe('멈춘 곳: Restore cubrid_ha.conf · nodeS1');
  expect(q('ha-job-undo-cancelled-remaining').textContent).toContain('nodeS1: databases.txt');
  expect(q('ha-job-undo-cancelled-starting').textContent).toContain('nodeS1: cub_server hadb');
  expect(q('ha-job-cancel').disabled).toBe(true);
});

it('names in both languages the codes CMS ha_task gives', () => {
  for (const labels of [CM, CM_KO]) {
    for (const code of ['confirm_full_restart', 'confirm_master_restart', 'confirm_other_db_restart', 'confirm_new_node_db_restart', 'rollback_cancelled', 'internal', 'usage']) {
      expect(labels.haAddSlave.sshCauses[code]).toEqual({ cause: expect.any(String), todo: expect.any(String) });
    }
    expect(labels.haSlavePoc.blockedBy.check_failed).toEqual({ title: expect.any(String), todo: expect.any(String) });
    expect(labels.haSlavePoc.changeKind.other).toEqual(expect.any(String));
    expect(labels.haAddSlave.preflightReason.port_mismatch).toEqual(expect.any(String));
    expect(labels.haSlavePoc.undone.cancelled).toEqual(expect.any(String));
  }
});

it('drops what CMS said of the failed undo once the undo runs again and when its answer leaves it out', async () => {
  mocks.rollback.mockReset().mockResolvedValue({ uuid: 'u1', job_status: 'running' });
  const failedUndo = {
    uuid: 'u1', action: 'rollback', job_status: 'rollback_failed', phase: 'done', error: 'ssh_failed', undone: 'partly',
    failure: { step: 'S12', node: 'ns1' }, rollback_failed_node: 'ns1', rollback_failed_command: 'undo_file /c/x', rollback_failed_output: 'denied',
    rollback_not_started: 'busy', rollback_lock_owner: { host: 'nodeZ', uuid: 'x1' }, unrestored: [{ node: 'ns1', kind: 'config', path: '/c/x' }],
    nodes: [{ host: 'ns1', role: 'slave' }], db_names: ['hadb'], plan: { job: 'add_nodes' },
    steps: [{ no: 1, id: 'precheck', title: 'Check', state: 'done' }], log: 'L1\n', offset: 3, requestError: 'earlier', forceUnlockLines: [{ node: 'n', result: 'removed' }],
  };
  let job = failedUndo;
  const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
  const nodes = { newNodes: [], existingNodes: [] };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} recovery />));
  await act(async () => container.querySelector('[data-testid="ha-job-undo"]').click());
  expect(job).toMatchObject({ uuid: 'u1', action: 'rollback', job_status: 'running', phase: 'rollback', log: 'L1\n', offset: 3, requestError: null, steps: failedUndo.steps });
  // Until the undo's first answer, its nodes, databases and plan stay shown.
  expect(job).toMatchObject({ nodes: failedUndo.nodes, db_names: ['hadb'], plan: { job: 'add_nodes' } });
  for (const k of ['failure', 'rollback_failed_node', 'rollback_not_started', 'rollback_lock_owner', 'error', 'undone', 'unrestored']) expect(job).not.toHaveProperty(k);

  // CMS no longer has the job: its answer takes the place of the failed undo too.
  mocks.rollback.mockReset().mockResolvedValue({ uuid: 'u1', job_status: 'gone', phase: 'done', error: 'no_such_job', message: 'no such job' });
  job = failedUndo;
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={nodes} recovery />));
  await act(async () => container.querySelector('[data-testid="ha-job-undo"]').click());
  expect(job).toMatchObject({ uuid: 'u1', job_status: 'gone', error: 'no_such_job', log: 'L1\n', requestError: null });
  for (const k of ['failure', 'rollback_failed_node', 'rollback_not_started', 'rollback_lock_owner']) expect(job).not.toHaveProperty(k);
});

it('takes a late undo\'s state in place of the failed one', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.rollback.mockReset().mockRejectedValue(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }));
    mocks.status.mockReset().mockResolvedValue({ uuid: 'u1', action: 'rollback', job_status: 'running', phase: 'rollback', steps: [] });
    let job = { uuid: 'u1', job_status: 'rollback_failed', phase: 'done', failure: { step: 'S12' }, rollback_failed_node: 'ns1', unrestored: [{ node: 'ns1', kind: 'config', path: '/c/x' }], steps: [], log: '' };
    const setJob = (fn) => { job = typeof fn === 'function' ? fn(job) : fn; };
    await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={setJob} L={CM.haSlavePoc} rollbackNodes={{ newNodes: [], existingNodes: [] }} recovery />));
    await act(async () => container.querySelector('[data-testid="ha-job-undo"]').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(job).toMatchObject({ job_status: 'running', phase: 'rollback', action: 'rollback' });
    expect(job).not.toHaveProperty('failure');
    expect(job).not.toHaveProperty('rollback_failed_node');
  } finally {
    vi.useRealTimers();
  }
});

it('shows only its progress, or only its result, when a wizard shows them as two steps', async () => {
  const nodes = { newNodes: [{ host: 'ns1' }], existingNodes: [] };
  const job = {
    uuid: 'u1', action: 'run', job_status: 'interrupted', phase: 'done', step_no: 1, step_count: 2, db_names: ['hadb'],
    steps: [{ no: 1, id: 'precheck', title: 'Check', state: 'failed' }], log: 'L1\n',
    unrestored: [{ node: 'ns1', kind: 'config', path: '/c/x' }],
  };
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const show = (view) => act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} rollbackNodes={nodes} view={view} />));
  await show('progress');
  expect(q('ha-job-steps')).not.toBeNull();
  expect(q('ha-job-log').textContent).toBe('L1\n');
  expect(q('ha-job-cancel')).not.toBeNull();
  expect(q('ha-job-undo')).toBeNull();
  expect(q('ha-job-unrestored')).toBeNull();
  await show('result');
  expect(q('ha-job-steps')).toBeNull();
  expect(q('ha-job-log')).toBeNull();
  expect(q('ha-job-cancel')).toBeNull();
  expect(q('ha-job-undo')).not.toBeNull();
  expect(q('ha-job-unrestored').textContent).toContain('ns1 · config · /c/x');
  // Its databases and nodes on both.
  expect(container.textContent).toContain('hadb');
  // All of it by default (the windows that show the job in one place).
  await show(undefined);
  for (const id of ['ha-job-steps', 'ha-job-log', 'ha-job-cancel', 'ha-job-undo', 'ha-job-unrestored']) expect(q(id)).not.toBeNull();
});

it('splits its progress into steps and log, and its result into a summary and details, the state line on each', async () => {
  const nodes = { newNodes: [{ host: 'ns1' }], existingNodes: [] };
  const job = {
    uuid: 'u1', action: 'run', job_status: 'fail', lock_held: true, phase: 'done', step_no: 1, step_count: 2, db_names: ['hadb'], error: 'node_check_failed',
    steps: [{ no: 1, id: 'precheck', title: 'Check', state: 'failed' }], log: 'L1\n',
    failure: { no: 1, step: 'precheck', node: 'ns1', cause: 'node_check_failed' },
    changes: [{ node: 'ns1', kind: 'file', path: '/c/x' }],
    unrestored: [{ node: 'ns1', kind: 'config', path: '/c/x' }],
  };
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const show = (view, shown = job) => act(async () => root.render(
    <HaJobProgress hostUid="h1" job={shown} setJob={() => {}} L={CM.haSlavePoc} W={CM.haAddSlave} sshLabels={CM.haAddSlave.sshLabels} causes={CM.haAddSlave.sshCauses} rollbackNodes={nodes} view={view} lead={<span data-testid="lead" />} />,
  ));
  await show('steps');
  expect(q('ha-job-status').getAttribute('data-status')).toBe('fail');
  expect(q('ha-job-status').getAttribute('data-phase')).toBe('done');
  expect(q('lead')).not.toBeNull();
  expect(q('ha-job-steps-1').getAttribute('data-state')).toBe('failed');
  expect(q('ha-job-cancel')).not.toBeNull();
  expect(q('ha-job-log')).toBeNull();
  await show('log');
  expect(q('ha-job-log').textContent).toBe('L1\n');
  expect(q('ha-job-cancel')).not.toBeNull();
  expect(q('ha-job-steps')).toBeNull();
  await show('summary');
  expect(q('ha-job-undo')).not.toBeNull();
  expect(q('ha-failure')).not.toBeNull();
  expect(q('ha-failure-changed')).toBeNull();
  expect(q('ha-failure-changed-count').textContent).toBe(CM.haSlavePoc.changedInDetails(1));
  expect(q('ha-job-unrestored')).toBeNull();
  expect(q('ha-job-cancel')).toBeNull();
  await show('details');
  expect(q('ha-job-undo')).toBeNull();
  expect(q('ha-failure-changed-ns1')).not.toBeNull();
  expect(q('ha-failure-node-ns1')).toBeNull();
  expect(q('ha-job-unrestored').textContent).toContain('ns1 · config · /c/x');
  expect(container.textContent).toContain('hadb');
  expect(q('ha-job-status')).not.toBeNull();
  // What changed on two nodes, one node at a time.
  await show('details', { ...job, changes: [...job.changes, { node: 'ns2', kind: 'file', path: '/c/y' }] });
  expect(q('ha-failure-node-ns1').getAttribute('aria-pressed')).toBe('true');
  expect(q('ha-failure-changed-ns1')).not.toBeNull();
  expect(q('ha-failure-changed-ns2')).toBeNull();
  await act(async () => q('ha-failure-node-ns2').click());
  expect(q('ha-failure-changed-ns1')).toBeNull();
  expect(q('ha-failure-changed-ns2')).not.toBeNull();
});

it('shows the replication checks on their own part, and what the job left after it on another', async () => {
  const job = {
    uuid: 'u1', action: 'run', job_status: 'success', phase: 'done', step_no: 2, step_count: 2, steps: [{ no: 1, id: 'precheck', title: 'Check', state: 'done' }], log: 'L1\n',
    restart_pending: [{ host: 'nodeA', reasons: ['broker_restart'], detail: '' }],
    lock_release_failed: 'nodeA',
    replication_checks: [{ node: 'nodeX1', db_name: 'hadb', replication_verified: true, basis: 'applied_lsa', target_lsa: '70|0', master_eof_lsa: '70|0', copied_append_lsa: '70|0', applied_final_lsa: '70|0', copy_delay_pages: '0', apply_delay_pages: '0', message: '' }],
  };
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const show = (view, shown = job) => act(async () => root.render(
    <HaJobProgress hostUid="h1" job={shown} setJob={() => {}} L={CM.haSlavePoc} W={CM.haAddSlave} sshLabels={CM.haAddSlave.sshLabels} causes={CM.haAddSlave.sshCauses} view={view} />,
  ));
  expect(jobAfterParts(job)).toEqual({ details: false, replication: true, after: true });
  expect(jobAfterParts({ ...job, restart_pending: [], lock_release_failed: '' })).toEqual({ details: false, replication: true, after: false });
  // Its databases, a failure or a list CMS gives: something on the details.
  expect(jobAfterParts({ ...job, db_names: ['hadb'] }).details).toBe(true);
  expect(jobAfterParts({ ...job, job_status: 'fail' }).details).toBe(true);
  expect(jobAfterParts({ ...job, unrestored: [{ node: 'ns1', kind: 'config', path: '/c' }] }).details).toBe(true);
  for (const view of ['summary', 'details']) {
    await show(view);
    expect(q('ha-job-repl-checks')).toBeNull();
    expect(q('ha-job-restart-pending')).toBeNull();
    expect(q('ha-job-end-left')).toBeNull();
  }
  await show('after');
  expect(q('ha-job-restart-pending')).not.toBeNull();
  expect(q('ha-job-end-left')).not.toBeNull();
  expect(q('ha-job-repl-checks')).toBeNull();
  expect(q('ha-job-status')).not.toBeNull();
  await show('replication');
  expect(q('ha-job-repl-check-nodeX1-hadb')).not.toBeNull();
  expect(q('ha-job-restart-pending')).toBeNull();
  // Not running: no cancel, no step line beside it.
  expect(q('ha-job-cancel')).toBeNull();
  for (const view of ['steps', 'log']) {
    await show(view, { ...job, job_status: 'running', phase: 'run' });
    expect(q('ha-job-repl-checks')).toBeNull();
  }
  // Running: the cancel beside the checks.
  await show('replication', { ...job, job_status: 'running', phase: 'run' });
  expect(q('ha-job-repl-checks')).not.toBeNull();
  expect(q('ha-job-cancel')).not.toBeNull();
  // All of it on the views that show the job in one place.
  await show('result');
  expect(q('ha-job-repl-checks')).not.toBeNull();
  expect(q('ha-job-restart-pending')).not.toBeNull();
});

it('shows its databases and nodes beside its steps, and counts on the summary what needs a look on the details', async () => {
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const running = { uuid: 'u1', action: 'run', job_status: 'running', phase: 'run', step_no: 1, step_count: 2, db_names: ['hadb'], nodes: [{ host: 'ns1', role: 'slave', new: true }], steps: [{ no: 1, id: 'precheck', title: 'Check', state: 'running' }], log: '' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={running} setJob={() => {}} L={CM.haSlavePoc} view="steps" />));
  expect(container.textContent).toContain('hadb');
  expect(container.textContent).toContain('ns1');
  const ended = {
    ...running, job_status: 'rolled_back', phase: 'done', action: 'rollback',
    unrestored: [{ node: 'ns1', kind: 'config', path: '/c/x' }, { node: 'ns1', kind: 'file', path: '/c/y' }],
    rollback_result: 'rolled_back_with_warnings', rollback_warnings: 'ns1: listener left',
  };
  const show = (view) => act(async () => root.render(
    <HaJobProgress hostUid="h1" job={ended} setJob={() => {}} L={CM.haSlavePoc} W={CM.haAddSlave} sshLabels={CM.haAddSlave.sshLabels} causes={CM.haAddSlave.sshCauses} view={view} />,
  ));
  await show('summary');
  expect(q('ha-job-in-details').getAttribute('data-unrestored')).toBe('2');
  expect(q('ha-job-in-details').textContent).toContain('2 not restored');
  await show('details');
  expect(q('ha-job-in-details')).toBeNull();
  expect(q('ha-job-unrestored')).not.toBeNull();
  await show('result');
  expect(q('ha-job-in-details')).toBeNull();
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={ended} setJob={() => {}} L={CM_KO.haSlavePoc} W={CM_KO.haAddSlave} sshLabels={CM_KO.haAddSlave.sshLabels} view="summary" />));
  expect(q('ha-job-in-details').textContent).toContain('되돌리지 못한 것 2개');
});

it('keeps the failure\'s command and detail for the details, and the to-do there too when the undo is blocked', async () => {
  const job = {
    uuid: 'u1', action: 'run', job_status: 'fail', phase: 'done', step_no: 1, step_count: 2, error: 'connection_lost', message: 'gone',
    steps: [{ no: 1, id: 'send_backup', title: 'Send', state: 'failed' }], log: '',
    failure: { no: 1, step: 'send_backup', node: 'ns1', cause: 'connection_lost', command: 'recv x', detail: 'ssh: no route' },
  };
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const show = (view, shown = job) => act(async () => root.render(
    <HaJobProgress hostUid="h1" job={shown} setJob={() => {}} L={CM.haSlavePoc} W={CM.haAddSlave} sshLabels={CM.haAddSlave.sshLabels} causes={CM.haAddSlave.sshCauses} view={view} />,
  ));
  await show('summary');
  expect(q('ha-failure-cause').textContent).not.toContain('recv x');
  expect(q('ha-failure-cause-details')).toBeNull();
  await show('details');
  expect(q('ha-failure-cause-details').textContent).toContain('recv x');
  await show('result');
  expect(q('ha-failure-cause').textContent).toContain('recv x');
  expect(q('ha-failure-cause-details')).toBeNull();
});

it('shows the databases booting while the run waits, and after it what a cancelled start left running and its warnings', async () => {
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const waiting = { uuid: 'u1', job_status: 'running', phase: 'run', waiting_for: 'master_server', waiting_node: 'hamaster', waiting_sec: 120, boot_state: 'recovering', recovery_percent: 45, recovery_phase: 'REDO', steps: [], log: '' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={waiting} setJob={() => {}} L={CM_KO.haSlavePoc} view="progress" />));
  expect(q('ha-job-boot').textContent).toBe('그 노드의 DB 부팅: 복구 중(REDO 45%)');
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...waiting, boot_state: 'starting', recovery_percent: undefined }} setJob={() => {}} L={CM.haSlavePoc} view="progress" />));
  expect(q('ha-job-boot').textContent).toBe('Databases booting there: starting');

  const ended = { uuid: 'u1', job_status: 'cancelled', phase: 'done', steps: [], log: '', left_starting: 'ns1:cub_server:456:hadb;ns2:unknown', run_warnings: 'hamaster: its cubrid heartbeat start ended with an error (1), but its databases are active: taken as started' };
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={ended} setJob={() => {}} L={CM.haSlavePoc} view="result" />));
  expect(q('ha-job-boot')).toBeNull();
  expect(q('ha-job-left-starting').textContent).toContain('The next stop of that node ends them.');
  expect(q('ha-job-left-starting').textContent).toContain('ns1: cub_server 456 hadb');
  expect(q('ha-job-left-starting').textContent).toContain('ns2: could not be checked');
  expect(q('ha-job-run-warnings').textContent).toContain('taken as started');
  // A failed run (no undo) lists them too: the same note.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...ended, action: 'run', job_status: 'fail', auto_rollback_result: 'not_run' }} setJob={() => {}} L={CM.haSlavePoc} view="result" />));
  expect(q('ha-job-left-starting').textContent).toContain('The next stop of that node ends them.');
  // A cancelled run the automatic undo undid: as after one by hand.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...ended, action: 'run', job_status: 'cancelled', auto_rollback_result: 'rolled_back', undone: 'yes' }} setJob={() => {}} L={CM.haSlavePoc} view="result" />));
  expect(q('ha-job-left-starting').textContent).toContain('The answer does not say whether the undo ended them');
  // An automatic undo blocked before it undid anything (undone "no"): no undo ran.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...ended, action: 'run', job_status: 'fail', auto_rollback_result: 'rollback_blocked', undone: 'no' }} setJob={() => {}} L={CM.haSlavePoc} view="result" />));
  expect(q('ha-job-left-starting').textContent).toContain('The next stop of that node ends them.');
  // A cancelled undo shows what it left itself; this box keeps only what the run left before it.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...ended, action: 'rollback', job_status: 'rollback_cancelled', left_starting: 'ns1:cub_master:11;ns2:cub_server:22:hadb', rollback_left_starting: 'ns2:cub_server:22:hadb' }} setJob={() => {}} L={CM.haSlavePoc} view="result" />));
  expect(q('ha-job-undo-cancelled-starting').textContent).toContain('ns2:cub_server:22:hadb');
  expect(q('ha-job-left-starting').textContent).toContain('ns1: cub_master 11');
  expect(q('ha-job-left-starting').textContent).not.toContain('ns2');
  // After an undo, CMS still lists them; the answer does not say whether the undo ended them.
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={{ ...ended, action: 'rollback', job_status: 'rolled_back' }} setJob={() => {}} L={CM.haSlavePoc} view="result" />));
  expect(q('ha-job-left-starting').textContent).toContain('The answer does not say whether the undo ended them');
  expect(q('ha-job-left-starting').textContent).not.toContain('The next stop of that node ends them.');
  // On the progress too: the warnings (not what was left, an end's note).
  await act(async () => root.render(<HaJobProgress hostUid="h1" job={ended} setJob={() => {}} L={CM.haSlavePoc} view="progress" />));
  expect(q('ha-job-left-starting')).toBeNull();
  expect(q('ha-job-run-warnings').textContent).toContain('taken as started');
});

it('shows what the run finds on the nodes as it goes on, on its progress as well as on its result', async () => {
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const job = { uuid: 'u1', job_status: 'running', phase: 'run', steps: [], log: '', self_started: 'hasl1:active', nodes_not_seen: 'ns1 does not see hasl1', port_blocked: 'ns1 -> hasl1:59901' };
  for (const view of ['progress', 'result']) {
    await act(async () => root.render(<HaJobProgress hostUid="h1" job={job} setJob={() => {}} L={CM.haSlavePoc} view={view} />));
    for (const id of ['ha-job-self-started', 'ha-job-nodes-not-seen', 'ha-job-port-blocked']) expect(q(id)).not.toBeNull();
  }
});
