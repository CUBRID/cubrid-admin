import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CM } from '../../../../constants/cmLabels';
import { CM_KO } from '../../../../constants/cmLabels.ko';
import HaCheckResult, { HaCheckTable } from './HaCheckResult';

const labels = CM.haAddSlave.checkResult;
const causes = { no_room: { cause: 'Not enough space', todo: 'Make room' } };
const errors = [
  { code: 'no_room', node: 'haxn', message: '/home: 1 GB free', action: 'Free some space' },
  { code: 'new_code', node: '', message: '', action: 'Look at the log' },
];
const warnings = [{ code: 'env_differs', node: 'haxn', message: 'PATH differs' }];

const store = configureStore({ reducer: { user: (state = { preferences: { uiLocale: 'en' } }) => state } });
const inStore = (el) => <Provider store={store}>{el}</Provider>;

let root;
let container;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const show = (props) => act(async () => root.render(inStore(<HaCheckResult causes={causes} labels={labels} testId="c" {...props} />)));
const q = (id) => container.querySelector(`[data-testid="${id}"]`);
const title = () => (q('c-title') ?? container.querySelector('legend')).textContent;
const cells = (id) => [...q(id).closest('tr').querySelectorAll('td')].map((td) => td.textContent);

describe('HaCheckResult', () => {
  it('shows the title only before the first check, and passed only once a check is done with nothing found', async () => {
    await show({});
    expect(title()).toBe(labels.title);
    expect(container.querySelector('table')).toBeNull();
    await show({ state: 'done' });
    expect(title()).toBe(`${labels.title}${labels.passed}`);
    // The title is all there is: no empty box.
    expect(container.querySelector('fieldset')).toBeNull();
    expect(q('c').children).toHaveLength(1);
  });

  it('shows the errors, then the warnings, with what NCA says of a code before what the script says', async () => {
    await show({ state: 'done', errors, warnings });
    expect(title()).toBe(`${labels.title}${labels.errorCount(2)}${labels.warningCount(1)}`);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(cells('c-error-0')).toEqual([labels.error, 'haxn', 'Not enough space/home: 1 GB free', 'Make room']);
    expect(cells('c-error-1')).toEqual([labels.error, '-', 'new_code', 'Look at the log']);
    expect(cells('c-warning-0')).toEqual([labels.warning, 'haxn', 'env_differsPATH differs', '-']);
  });

  it('covers the section while it runs, with no badge, the earlier result still under it', async () => {
    await show({ state: 'running', runningLabel: 'Checking...' });
    expect(q('c-running').textContent).toContain('Checking...');
    expect(title()).toBe(labels.title);
    await show({ state: 'running', errors });
    expect(q('c-error-0')).not.toBeNull();
    expect(title()).toBe(labels.title);
    await show({ state: 'done' });
    expect(q('c-running')).toBeNull();
  });

  it('says why it could not run, a line of its own for each item, without an earlier result', async () => {
    await show({ state: 'notRun', errors, notRun: { reason: 'Another HA job is running', items: [['Type', 'HA node add'], ['Host', 'm']] } });
    expect(title()).toBe(`${labels.title}${labels.notRun}`);
    expect(q('c-reason').textContent).toBe('Another HA job is running');
    expect(container.textContent).toContain('HA node add');
    expect(container.querySelector('table')).toBeNull();
  });

  it('gives the table alone', async () => {
    await act(async () => root.render(inStore(<HaCheckTable errors={errors} labels={labels} testId="p" />)));
    expect(container.querySelector('fieldset')).toBeNull();
    expect(cells('p-error-0')[2]).toContain('no_room');
  });

  it('has the same labels in Korean', () => {
    expect(Object.keys(CM_KO.haAddSlave.checkResult)).toEqual(Object.keys(labels));
  });

  it('names every warning code of ha_task, and the errors added with them, in both languages', () => {
    const codes = [
      'backup_on_replica', 'manager_auto_jobs', 'pk_missing', 'pk_partial', 'pk_check_failed',
      'pk_not_logged_in', 'db_size_unknown', 'archive_check_failed', 'archive_warning', 'env_differs',
      'ha_param_differs', 'user_hosts_in_use', 'name_lookup_failed', 'peer_not_tried', 'port_listener_left',
      'ports_not_checked', 'hosts_inconsistent', 'hosts_conflict', 'hosts_unresolved',
      'hosts_loopback', 'hosts_ip_shared', 'hosts_invalid', 'no_ssh_config',
      'invalid_request', 'interface_mismatch',
    ];
    for (const { haAddSlave } of [CM, CM_KO]) {
      for (const code of codes) expect(haAddSlave.sshCauses[code], code).toEqual({ cause: expect.any(String), todo: expect.any(String) });
    }
  });
});
