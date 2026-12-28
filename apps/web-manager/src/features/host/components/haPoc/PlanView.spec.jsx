import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PlanView from './PlanView';
import { PLAN_SECTIONS, planSectionsOf } from './planSections';
import { CM } from '../../../../constants/cmLabels';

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

// The plan of a single server: hadb to HA (hadb2 restarts and stays single), a new slave.
const plan = {
  local: { host: 'nodeA', state: 'single' },
  case: 1,
  master_host: 'nodeA',
  db_names: ['hadb'],
  nodes: [
    { host: 'nodeA', role: 'master', new: false, version: '11.4.5.1908', local: true },
    { host: 'nodeX1', role: 'slave', new: true, version: '11.4.5.1908', local: false },
  ],
  convert: { ha_databases: ['hadb'], restart_databases: ['hadb', 'hadb2'], other_running_databases: ['hadb2'], single_databases: ['hadb2', 'cubdb'] },
  confirm_required: ['confirm_master_restart', 'confirm_other_db_restart', 'confirm_new_node_db_restart'],
  new_node_databases: [{ host: 'nodeX1', running: ['db9'], staying_single: ['db9', 'db8'] }, { host: 'nodeX2', running: [], staying_single: [] }],
  node_paths: [{ host: 'nodeX1', db: 'hadb', vol: '/data/x/hadb', log: '/data/x/hadb/log', lob: '', repl_log_home: '/data/x', receive: '/data/x/ha_add_nodes_backup' }],
  changes: [{ host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_node_list', before: '', after: 'cubrid@nodeA:nodeX1' }],
  backup_bytes: 64 * 1024 * 1024,
  transfer_bytes: 64 * 1024 * 1024,
  process_increase: [{ host: 'nodeA', copylogdb: 1, applylogdb: 1 }],
  warnings: ['log_max_archives is 0 on nodeA'],
  primary_key_check: [
    { db: 'hadb', status: 'ok', tables: [], message: '' },
    { db: 'hadb2', status: 'partial', tables: ['PUB.t9'], message: '' },
    { db: 'hadb3', status: 'not_logged_in', tables: [], message: '' },
  ],
  steps: [
    { no: 1, stage: 'S1', id: 'precheck', title: 'Check this server', node: '', db: '', actor: 'script' },
    { no: 4, stage: 'S4', id: 'convert_stop', title: 'Stop the running databases', node: '', db: '', actor: 'script' },
    { no: 10, stage: 'S10', id: 'send_backup', title: 'Send the backup', node: 'nodeX1', db: 'hadb', actor: 'script' },
  ],
};

it('shows what the plan will do, and asks only for the confirmations not given yet', async () => {
  const onAgree = vi.fn();
  await act(async () => root.render(<PlanView plan={plan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={['confirm_master_restart']} onAgree={onAgree} />));
  const text = container.textContent;
  expect(text).toContain('Run on nodeA (single) · master nodeA');
  expect(container.querySelector('[data-testid="ha-plan-node-nodeA"]').textContent).toBe('nodeA (this host)Master11.4.5.1908');
  expect(container.querySelector('[data-testid="ha-plan-node-nodeX1"]').textContent).toBe('nodeX1Slave · new11.4.5.1908');
  expect(container.querySelector('[data-testid="ha-plan-convert"]').textContent).toContain('Of those, back as single databases: hadb2');
  expect(text).toContain('Backup at most 64.0 MB, transfer at most 64.0 MB');
  expect(text).toContain('nodeA +1/+1');
  expect(text).toContain('log_max_archives is 0 on nodeA');
  expect(container.querySelector('[data-testid="ha-plan-pk-hadb"]').textContent).toBe('hadbcheckednone');
  expect(container.querySelector('[data-testid="ha-plan-pk-hadb2"]').textContent).toBe('hadb2partly checked (not a dba account)not replicated: PUB.t9');
  expect(container.querySelector('[data-testid="ha-plan-pk-hadb3"]').textContent).toBe('hadb3not checked (not logged in)');
  expect(container.querySelector('[data-testid="ha-plan-changes"]').textContent).toContain('cubrid@nodeA:nodeX1');
  expect(container.querySelector('[data-testid="ha-stage-group-backup"]').textContent).toBe('Backup and transfer10S10Send the backupnodeX1hadb');
  expect(container.querySelector('[data-testid="ha-stage-group-promote"]').textContent).toBe('Single DB → promote to HA master4S4Stop the running databases');
  expect(container.querySelector('[data-testid="ha-plan-new-node-dbs-nodeX1"]').textContent).toBe('nodeX1: Running (stops and starts again): db9 · Stay single: db9, db8');
  expect(container.querySelector('[data-testid="ha-plan-new-node-dbs-nodeX2"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-plan-paths"]').textContent).toContain('nodeX1hadb/data/x/hadb/data/x/hadb/log-/data/x/data/x/ha_add_nodes_backup');
  expect(container.querySelector('[data-testid="ha-plan-convert"]').textContent).toContain('Single DB → promote to HA master');
  expect(text).not.toMatch(/switch/i);

  const boxes = [...container.querySelectorAll('[data-testid="ha-plan-confirm"] input[type=checkbox]')];
  expect(boxes.map((b) => b.checked)).toEqual([true, false, false]);
  expect(container.querySelector('[data-testid="ha-plan-confirm"]').textContent).toContain('the other running databases on the new nodes stop and start again');
  await act(async () => boxes[1].click());
  expect(onAgree).toHaveBeenCalledWith('confirm_other_db_restart', true);
});

it('has no switch block and no confirmation on an HA host', async () => {
  await act(async () => root.render(<PlanView plan={{ ...plan, convert: null, confirm_required: [], new_node_databases: [] }} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={() => {}} />));
  expect(container.querySelector('[data-testid="ha-plan-convert"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-plan-confirm"]')).toBeNull();
  expect(container.textContent).not.toContain('Single DB → promote to HA master');
  expect(container.querySelector('[data-testid="ha-plan-steps"]').textContent).not.toContain('Stop the running databases');
  expect(container.querySelector('[data-testid="ha-stage-group-promote"]')).toBeNull();
  expect(container.textContent).toContain('Steps to run (2)');
});

it('names a slave or replica backup source and the master the first log comes from, with CMS\'s replica warning', async () => {
  const fromReplica = {
    ...plan,
    convert: null,
    confirm_required: [],
    case: 6,
    local: { host: 'hareplica', state: 'replica' },
    master_host: 'hamaster',
    backup_source: { host: 'hareplica', state: 'replica' },
    warnings: ['the backup source hareplica is a replica: a long backup there can fail'],
  };
  await act(async () => root.render(<PlanView plan={fromReplica} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={() => {}} />));
  expect(container.querySelector('[data-testid="ha-plan-backup-source"]').textContent)
    .toBe('Backup source: hareplica (Replica); the first log comes from the master (hamaster)');
  expect(container.querySelector('[data-testid="ha-plan-warnings"]').textContent).toContain('the backup source hareplica is a replica');

  await act(async () => root.render(<PlanView plan={{ ...fromReplica, backup_source: { host: 'nodeA', state: 'master' } }} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={() => {}} />));
  expect(container.querySelector('[data-testid="ha-plan-backup-source"]')).toBeNull();
});

// The table's inputs read the locale from the store.
const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
const inStore = (el) => <Provider store={store}>{el}</Provider>;

// The host name part of a plan (CMS 1db6902): the table, the sizes and times, the differences found.
const hostsPlan = {
  ...plan,
  name_resolution: 'os_hosts',
  name_resolution_used: 'cubrid_hosts',
  hosts_table: [
    { name: 'nodeA', ip: '10.0.0.1', used_by: ['ha_node', 'localhost'], ip_by_node: { nodeA: '10.0.0.1', nodeX1: '10.0.0.1' }, consistent: true, problem: null, message: '' },
    { name: 'nodeX1', ip: null, used_by: ['ha_node', 'brand_new_use'], ip_by_node: { nodeA: '', nodeX1: '' }, consistent: true, problem: 'unresolved', message: 'no node finds it' },
  ],
  transfer_limit_mb_per_sec: 16,
  databases: [{ db: 'hadb', backup_bytes_max: 272 * 1024 * 1024, transfer_seconds_max: 17, backup_bytes_est: null, transfer_seconds_est: null }],
  transfer_seconds_max: 4000,
  env_diffs: [{ host: 'nodeX1', key: 'TMPDIR', value: '', local_value: '/tmp' }],
  ha_param_diffs: [{ host: 'nodeX1', key: 'ha_apply_max_mem_size', value: '300', local_value: '500' }],
  archive_check: { master: 'nodeA', databases: [{ db: 'hadb', force_remove_log_archives: 'yes', log_max_archives: 2, archives: 3, archives_per_hour: 1, window_seconds: 620, status: 'warn', message: 'force_remove_log_archives=yes on the master' }] },
};

it('shows the host name table, which takes corrected IPs only with cubrid_hosts.conf', async () => {
  const onEditHost = vi.fn();
  await act(async () => root.render(inStore(<PlanView plan={hostsPlan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} hostsEdits={{ nodeX1: '10.0.0.2' }} onEditHost={onEditHost} hostsStale />)));
  expect(container.querySelector('[data-testid="ha-plan-name-res"]').textContent)
    .toBe('Host name handling: cubrid_hosts.conf (default)/etc/hosts (OS) was chosen, but cubrid_hosts.conf (default) is used: a node already has use_user_hosts=yes.');
  const row = container.querySelector('[data-testid="ha-plan-hosts-nodeX1"]');
  expect(row.textContent).toContain('HA node list, brand_new_use');
  expect(row.textContent).toContain('nodeA: -, nodeX1: -');
  expect(row.textContent).toContain('IP not foundno node finds it');
  expect(container.querySelector('[data-testid="ha-plan-hosts-nodeA"]').textContent).toContain('OK');
  const input = container.querySelector('[data-testid="ha-plan-hosts-ip-nodeX1"]');
  expect(input.value).toBe('10.0.0.2');
  expect(container.querySelector('[data-testid="ha-plan-hosts-edited"]').textContent).toBe('IPs changed: get the plan again before running.');
  await act(async () => [...row.querySelectorAll('button')].find((b) => b.textContent === 'Undo').click());
  expect(onEditHost).toHaveBeenCalledWith('nodeX1', null);

  await act(async () => root.render(inStore(<PlanView plan={{ ...hostsPlan, name_resolution_used: 'os_hosts', name_resolution: 'os_hosts' }} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} onEditHost={onEditHost} />)));
  expect(container.querySelector('[data-testid="ha-plan-hosts-ip-nodeX1"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-plan-hosts"]').textContent).toContain('Shown only');
});

it('says the sizes and times are the most, the expected ones may be smaller, and none is a dash', async () => {
  await act(async () => root.render(inStore(<PlanView plan={hostsPlan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} />)));
  const transfer = container.querySelector('[data-testid="ha-plan-transfer"]').textContent;
  expect(transfer).toContain('Sent to each new node in turn at 16 MB/s.');
  expect(transfer).toContain('the actual backup can be smaller');
  expect(container.querySelector('[data-testid="ha-plan-transfer-hadb"]').textContent).toBe('hadb272.0 MB17 s--');
  expect(transfer).toContain('All databases: at most about 1 h 7 min');
  await act(async () => root.render(inStore(<PlanView plan={{ ...hostsPlan, transfer_limit_mb_per_sec: 0, transfer_seconds_max: null, databases: [{ ...hostsPlan.databases[0], transfer_seconds_max: null }] }} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} />)));
  expect(container.querySelector('[data-testid="ha-plan-transfer"]').textContent).toContain('No transfer limit.');
  expect(container.querySelector('[data-testid="ha-plan-transfer"]').textContent).not.toContain('All databases');
});

it('warns of the differences from this server and of the master archive logs', async () => {
  await act(async () => root.render(inStore(<PlanView plan={hostsPlan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} />)));
  expect(container.querySelector('[data-testid="ha-plan-env-diffs"]').textContent).toContain('nodeX1TMPDIR(not set)/tmp');
  expect(container.querySelector('[data-testid="ha-plan-ha-param-diffs"]').textContent).toContain('nodeX1ha_apply_max_mem_size300500');
  const archive = container.querySelector('[data-testid="ha-plan-archive-hadb"]');
  expect(archive.textContent).toBe('hadbyes2Checkforce_remove_log_archives=yes on the master');
  expect(container.querySelector('[data-testid="ha-plan-archives"]').textContent).toContain('Archive logs on the master (nodeA)');
});

it('leaves out the warning lines its tables already show, and keeps the others', async () => {
  const warnings = [
    'nodeX1: TMPDIR differs from this server (there: not set; here: /tmp)',
    'nodeX1: cubrid_ha.conf ha_apply_max_mem_size differs from this server (there: 300; here: 500)',
    'hadb on nodeA: force_remove_log_archives=yes on the master',
    'nodeX1: no node finds it',
    'hadb: primary keys not checked (not logged in)',
  ];
  await act(async () => root.render(inStore(<PlanView plan={{ ...hostsPlan, warnings }} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} />)));
  expect(container.querySelector('[data-testid="ha-plan-warnings"]').textContent).toBe('hadb: primary keys not checked (not logged in)');
});

const fullPlan = {
  ...hostsPlan,
  local: { host: 'nodeA', state: 'master' },
  convert: null,
  new_node_databases: [],
  master_host: 'nodeA',
  nodes: [
    { host: 'nodeA', role: 'master', new: false, local: true },
    { host: 'nodeB', role: 'slave', new: false, local: false },
    { host: 'nodeX1', role: 'slave', new: true, local: false },
  ],
  confirm_required: ['confirm_full_restart'],
  name_resolution: 'cubrid_hosts',
  name_resolution_used: 'cubrid_hosts',
  name_nodes: [
    { host: 'nodeA', use_user_hosts: false }, { host: 'nodeB', use_user_hosts: false }, { host: 'nodeX1', use_user_hosts: false },
  ],
  full_restart: {
    needed: true, chosen: true,
    reasons: [{ host: 'nodeA', reasons: ['hosts_added', 'use_user_hosts_changed'] }],
    stop_order: ['nodeB', 'nodeA'], start_order: ['nodeA', 'nodeX1', 'nodeB'], rollback_restarts_group: true, master_active_idle_sec: 60,
    nodes: [{ host: 'nodeA', broker: true, manager: true, gateway: false, other_databases: ['demodb'] }, { host: 'nodeB', broker: false, manager: true, gateway: true, other_databases: [] }],
  },
  service_heartbeat: { setting: 'yes', nodes: [
    { host: 'nodeA', service: 'server,broker,manager', after: 'server,broker,manager' },
    { host: 'nodeX1', service: 'server,broker,manager', after: 'server,broker,manager,heartbeat' },
  ] },
};

it('shows the full restart as part of the job, with its order, and asks for its agreement in its own box', async () => {
  const onAgree = vi.fn();
  await act(async () => root.render(inStore(<PlanView plan={fullPlan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={onAgree} />)));
  const box = container.querySelector('[data-testid="ha-plan-full-restart"]');
  expect(box.textContent).toContain('nodeA: New host names added to cubrid_hosts.conf, use_user_hosts changed to yes');
  expect(container.querySelector('[data-testid="ha-full-restart-in-job"]').textContent)
    .toBe('The new nodes\' first log copy also waits until the master has read the new names, so this restart is part of the job (it cannot be left for later by hand)');
  expect(container.querySelector('[data-testid="ha-full-restart-stop"]').textContent).toBe('Stop order: nodeB, nodeA');
  expect(container.querySelector('[data-testid="ha-full-restart-start"]').textContent).toBe('Start order: nodeA, nodeX1, nodeB');
  expect(box.textContent).toContain('once its databases run, the new nodes copy their first logs and start HA');
  expect(container.querySelector('[data-testid="ha-full-restart-node-nodeA"]').textContent).toBe('nodeArestarts-demodb');
  expect(container.querySelector('[data-testid="ha-full-restart-node-nodeB"]').textContent).toBe('nodeB-restarts-');
  expect(box.textContent).toContain('this screen stays connected');
  expect(box.textContent).toContain('nothing changes for 60 s');
  expect(box.textContent).toContain('a second service interruption');
  // No choice to restart later: CMS refuses it when the names need the restart (restart_needed_for_names).
  expect(container.querySelector('[data-testid="ha-full-restart-now"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-full-restart-later"]')).toBeNull();
  // Not in the general confirmations: its own checkbox.
  expect(container.querySelector('[data-testid="ha-plan-confirm"]')).toBeNull();
  await act(async () => box.querySelector('input[type="checkbox"]').click());
  expect(onAgree).toHaveBeenCalledWith('confirm_full_restart', true);
});

it('says when existing nodes switch from /etc/hosts, and shows the service values the job sets', async () => {
  await act(async () => root.render(inStore(<PlanView plan={fullPlan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} />)));
  const sw = container.querySelector('[data-testid="ha-plan-name-switch"]');
  expect(sw.textContent).toContain('To keep /etc/hosts, go back');
  expect(container.querySelector('[data-testid="ha-plan-name-node-nodeB"]').textContent).toBe('nodeB/etc/hosts (OS)');
  expect(container.querySelector('[data-testid="ha-plan-name-node-nodeX1"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-plan-service-nodeA"]').textContent).toBe('nodeAserver,broker,managerunchanged');
  expect(container.querySelector('[data-testid="ha-plan-service-nodeX1"]').textContent).toBe('nodeX1server,broker,managerserver,broker,manager,heartbeat');

  await act(async () => root.render(inStore(<PlanView plan={{ ...fullPlan, name_nodes: fullPlan.name_nodes.map((n) => ({ ...n, use_user_hosts: true })), full_restart: { needed: false } }} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={vi.fn()} />)));
  expect(container.querySelector('[data-testid="ha-plan-name-switch"]')).toBeNull();
  expect(container.querySelector('[data-testid="ha-plan-full-restart"]')).toBeNull();
});

it('shows one part at a time: the overview, the changes, the paths, the steps, the checks, and what is agreed', async () => {
  const q = (id) => container.querySelector(`[data-testid="${id}"]`);
  const show = (section) => act(async () => root.render(
    <PlanView plan={plan} W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={() => {}} section={section} />,
  ));
  await show('overview');
  expect(q('ha-plan').getAttribute('data-section')).toBe('overview');
  expect(q('ha-plan-node-nodeA')).not.toBeNull();
  expect(q('ha-plan-convert')).not.toBeNull();
  expect(q('ha-plan-changes')).toBeNull();
  expect(q('ha-plan-confirm')).toBeNull();
  await show('changes');
  expect(q('ha-plan-changes').textContent).toContain('cubrid@nodeA:nodeX1');
  expect(q('ha-plan-node-nodeA')).toBeNull();
  expect(q('ha-plan-change-node-nodeA')).toBeNull();
  // Changes on two nodes: one node at a time, its differences beside its settings.
  const envDiffs = [{ host: 'nodeA', key: 'PATH', value: '/a', local_value: '/h' }, { host: 'nodeX1', key: 'PATH', value: '/x', local_value: '/h' }];
  const twoNodes = { ...plan, env_diffs: envDiffs, changes: [...plan.changes, { host: 'nodeX1', file: 'cubrid.conf', key: 'service', before: 'server', after: 'server,heartbeat' }] };
  await act(async () => root.render(
    <PlanView
      plan={twoNodes}
      W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={() => {}} section="changes"
    />,
  ));
  expect(q('ha-plan-change-node-nodeA').getAttribute('aria-pressed')).toBe('true');
  expect(q('ha-plan-env-diffs')).toBeNull();
  expect(q('ha-plan-changes').textContent).not.toContain('server,heartbeat');
  await act(async () => q('ha-plan-change-node-nodeX1').click());
  expect(q('ha-plan-changes').textContent).toContain('server,heartbeat');
  expect(q('ha-plan-changes').textContent).not.toContain('cubrid@nodeA:nodeX1');
  // The differences from this host on their own part, one node at a time too.
  await act(async () => root.render(
    <PlanView
      plan={{ ...plan, env_diffs: envDiffs }}
      W={CM.haAddSlave} L={CM.haSlavePoc} agreed={[]} onAgree={() => {}} section="env"
    />,
  ));
  // The node picked on the changes stays picked.
  expect(q('ha-plan-changes')).toBeNull();
  expect(q('ha-plan-env-diffs-nodeA')).toBeNull();
  expect(q('ha-plan-env-diffs-nodeX1')).not.toBeNull();
  await act(async () => q('ha-plan-change-node-nodeA').click());
  expect(q('ha-plan-env-diffs-nodeA')).not.toBeNull();
  expect(q('ha-plan-env-diffs-nodeX1')).toBeNull();
  await show('paths');
  expect(q('ha-plan-paths')).not.toBeNull();
  expect(q('ha-plan-changes')).toBeNull();
  await show('steps');
  expect(q('ha-plan-steps')).not.toBeNull();
  expect(q('ha-plan-paths')).toBeNull();
  await show('checks');
  expect(container.textContent).toContain('log_max_archives is 0 on nodeA');
  expect(container.textContent).not.toContain('Backup at most 64.0 MB');
  expect(q('ha-plan-steps')).toBeNull();
  await show('transfer');
  expect(container.textContent).toContain('Backup at most 64.0 MB, transfer at most 64.0 MB');
  expect(container.textContent).not.toContain('log_max_archives is 0 on nodeA');
  await show('agree');
  expect(q('ha-plan-confirm-confirm_master_restart')).not.toBeNull();
  expect(q('ha-plan-pk-hadb')).not.toBeNull();
  // The databases the asked restarts are about, beside their agreements.
  expect(q('ha-plan-convert')).not.toBeNull();
  expect(q('ha-plan-new-node-dbs')).not.toBeNull();
  expect(q('ha-plan-node-nodeA')).toBeNull();
  expect(container.textContent).not.toContain('log_max_archives is 0 on nodeA');
});

it('has a part for each kind of thing the plan holds, and none for what it does not', () => {
  const bare = { nodes: [{ host: 'nodeA', role: 'master', new: false }], changes: [] };
  expect(planSectionsOf(bare)).toEqual(['overview', 'changes', 'steps']);
  const full = {
    ...bare,
    convert: null,
    name_resolution_used: 'cubrid_hosts',
    name_nodes: [{ host: 'nodeA', use_user_hosts: false }],
    hosts_table: [{ name: 'nodeA', ip: '10.0.0.1' }],
    env_diffs: [{ host: 'nodeA', key: 'PATH', value: '/a', local_value: '/h' }],
    node_paths: [{ host: 'nodeX1', db: 'hadb' }],
    full_restart: { needed: true },
    databases: [{ db: 'hadb' }],
    warnings: ['hadb: primary keys not checked (not logged in)'],
  };
  expect(planSectionsOf(full)).toEqual(PLAN_SECTIONS);
  // Nodes already on cubrid_hosts.conf do not switch.
  expect(planSectionsOf({ ...full, name_nodes: [{ host: 'nodeA', use_user_hosts: true }] })).not.toContain('names');
});
