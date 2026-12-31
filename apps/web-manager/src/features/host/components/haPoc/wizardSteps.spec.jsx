import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
import { OptionsTable } from './wizardSteps';
import HostsTable from './HostsTable';
import { SummaryStrip } from './wizardParts';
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

const W = CM.haAddSlave;
const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
const tid = (id) => container.querySelector(`[data-testid="${id}"]`);
const show = (ui) => act(async () => root.render(<Provider store={store}>{ui}</Provider>));
const options = { startHa: true, rollbackConvert: false, transferLimit: '16', serviceHeartbeat: true, nameResolution: null };
const table = (props) => <OptionsTable W={W} options={options} setOption={vi.fn()} onNameRes={vi.fn()} limitOk {...props} />;

it('marks the way the script takes for a promotion as the default, with no other to pick', async () => {
  await show(table({ single: true, isHaDb: false, nameRes: { auto: 'cubrid_hosts', picked: 'cubrid_hosts', decided: 'cubrid_hosts', fullRestart: false } }));
  expect(tid('ha-name-resolution-cubrid_hosts').textContent).toBe('cubrid_hosts.confDefault');
  expect(tid('ha-name-resolution-os_hosts').textContent).toBe('/etc/hosts(OS)');
  expect(tid('ha-name-resolution-os_hosts').querySelector('input').disabled).toBe(true);
  expect(tid('ha-name-resolution-decided').textContent).toBe('The check decided on cubrid_hosts.conf.');
  // Undoing the promotion too is a single server's choice.
  expect(tid('ha-option-rollback-convert')).not.toBeNull();
});

it('marks the way an HA group uses as the current one, and no mark or note before the options are checked', async () => {
  const onNameRes = vi.fn();
  await show(table({ isHaDb: true, onNameRes, nameRes: { auto: 'os_hosts', picked: 'os_hosts', decided: 'os_hosts', fullRestart: false } }));
  expect(tid('ha-name-resolution-os_hosts').textContent).toBe('/etc/hosts(OS)Current');
  expect(tid('ha-option-rollback-convert')).toBeNull();
  await act(async () => tid('ha-name-resolution-cubrid_hosts').querySelector('input').click());
  expect(onNameRes).toHaveBeenCalledWith('cubrid_hosts');
  // No check said the script's way yet, or one goes on: nothing to pick for now.
  await show(table({ isHaDb: true, nameRes: { auto: undefined, picked: undefined, decided: undefined, fullRestart: false, locked: true } }));
  expect(tid('ha-name-resolution').textContent).toBe('/etc/hosts(OS)cubrid_hosts.conf');
  expect(tid('ha-name-resolution-decided')).toBeNull();
  expect([...tid('ha-name-resolution').querySelectorAll('input')].map((i) => i.disabled)).toEqual([true, true]);
});

it('says a transfer limit that is not a whole number under its input', async () => {
  await show(table({ isHaDb: true, limitOk: false, nameRes: {} }));
  expect(tid('ha-transfer-limit').textContent).toContain(W.transferLimitInvalid);
});

it('shows the IP the nodes find for a host name once when they agree, else each IP with the nodes that find it', async () => {
  const rows = [
    { name: 'nodeA', ip: '10.0.0.1', used_by: ['ha_node'], ip_by_node: { nodeA: '10.0.0.1', nodeB: '10.0.0.1', nodeC: '10.0.0.1' }, problem: null },
    { name: 'nodeB', ip: '10.0.0.2', used_by: ['ha_node'], ip_by_node: { nodeA: '10.0.0.2', nodeB: '127.0.1.1', nodeC: '10.0.0.2' }, problem: 'inconsistent', message: 'differs' },
    { name: 'nodeX', ip: null, used_by: ['ha_node'], ip_by_node: {}, problem: 'unresolved' },
  ];
  const onEdit = vi.fn();
  await show(<HostsTable rows={rows} W={W} edits={{ nodeX: '10.0.0.9' }} onEdit={onEdit} testId="hosts" />);
  const cells = (name) => [...tid(`hosts-${name}`).closest('tr').querySelectorAll('td')];
  expect(cells('nodeA')[3].textContent).toBe('10.0.0.1');
  expect([...cells('nodeB')[3].querySelectorAll('span')].map((x) => x.textContent)).toEqual(['10.0.0.2: nodeA, nodeC', '127.0.1.1: nodeB']);
  expect(cells('nodeX')[3].textContent).toBe('-');
  // A typed IP can be taken back; one not typed has nothing to take back.
  expect(tid('hosts-ip-nodeX').value).toBe('10.0.0.9');
  expect(tid('hosts-undo-nodeA')).toBeNull();
  await act(async () => tid('hosts-undo-nodeX').click());
  expect(onEdit).toHaveBeenCalledWith('nodeX', null);
  // Without a way to edit: shown only.
  await show(<HostsTable rows={rows} W={W} testId="hosts" />);
  expect(tid('hosts').querySelector('input, button')).toBeNull();
  await show(<HostsTable rows={[]} W={W} testId="hosts" />);
  expect(tid('hosts')).toBeNull();
});

it('shows what was entered so far above the steps, the step on marked, and a dash for what is not reached', async () => {
  await show(<SummaryStrip items={[{ key: 'target', label: 'Target', value: 'hamaster', on: false }, { key: 'options', label: 'Options', value: null, on: true }]} />);
  expect(tid('ha-wizard-summary-target').textContent).toBe('Targethamaster');
  expect(tid('ha-wizard-summary-options').textContent).toBe('Options-');
  expect(tid('ha-wizard-summary').querySelector('button, a')).toBeNull();
});
