import React, { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BulkSshTools from './BulkSshTools';
import { CM } from '../../../../constants/cmLabels';

let container;
let root;
// The list as the harness holds it.
const seen = { nodes: [] };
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

const node = (id, host, more) => ({ id, ssh: { host, sshPort: '22', osUser: 'cubrid', osPassword: '', ip: '' }, check: null, checking: false, accepted: false, ...more });
const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
const tid = (id) => container.querySelector(`[data-testid="${id}"]`);
const type = (input, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
function Harness({ first, onCheck, locked }) {
  const [nodes, setNodes] = useState(first);
  useEffect(() => { seen.nodes = nodes; }, [nodes]);
  return <BulkSshTools nodes={nodes} setNodes={setNodes} onCheck={onCheck} locked={locked} W={CM.haAddSlave} L={CM.haSlavePoc} testId="bulk" />;
}
const render = (props) => act(async () => root.render(<Provider store={store}><Harness {...props} /></Provider>));

it('checks the nodes not confirmed yet one at a time, the next once the one before ended', async () => {
  const answers = [];
  const onCheck = vi.fn(() => new Promise((resolve) => { answers.push(resolve); }));
  const done = { ...node(2, 'n2'), ssh: { ...node(2, 'n2').ssh, osPassword: 'pw' }, accepted: true, check: { result: 'ok', hostkey_sha256: 'SHA256:n2' } };
  await render({ first: [node(1, 'n1'), done, node(3, 'n3'), node(4, '')], onCheck });
  expect(tid('bulk-count').textContent).toBe(CM.haAddSlave.confirmedCount(1, 4));
  await act(async () => tid('bulk-check').click());
  expect(onCheck.mock.calls.map(([n]) => n.id)).toEqual([1]);
  expect(tid('bulk-check').disabled).toBe(true);
  await act(async () => answers[0]());
  // The confirmed one and the one without a name are passed over.
  expect(onCheck.mock.calls.map(([n]) => n.id)).toEqual([1, 3]);
  await act(async () => answers[1]());
  expect(tid('bulk-check').disabled).toBe(false);
});

it('puts one account into every node, which drops their earlier checks, and starts nothing while another check goes on', async () => {
  const onCheck = vi.fn();
  const first = [node(1, 'n1', { accepted: true, check: { result: 'ok', hostkey_sha256: 'SHA256:n1' } }), node(2, 'n2')];
  await render({ first, onCheck });
  expect(tid('bulk-fill').disabled).toBe(true);
  await type(tid('bulk-os-user'), 'dba');
  await type(tid('bulk-os-password'), 'pw');
  await act(async () => tid('bulk-fill').click());
  expect(seen.nodes.map((n) => n.ssh)).toEqual([expect.objectContaining({ host: 'n1', osUser: 'dba', osPassword: 'pw' }), expect.objectContaining({ host: 'n2', osUser: 'dba', osPassword: 'pw' })]);
  expect(seen.nodes[0]).toMatchObject({ check: null, accepted: false });
  await render({ first, onCheck, locked: true });
  expect(tid('bulk-fill').disabled).toBe(true);
  expect(tid('bulk-check').disabled).toBe(true);
});
