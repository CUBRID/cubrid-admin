import React, { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('../../hostApi', () => ({ hostApi: { haAddNodesCheck: mocks.check } }));
import BulkSshTools from './BulkSshTools';
import { CM } from '../../../../constants/cmLabels';

let container;
let root;
// The list as the harness holds it, and its setter.
const seen = { nodes: [], setNodes: null };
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

const node = (id, host) => ({ id, ssh: { host, sshPort: '22', osUser: 'cubrid', osPassword: '', ip: '' }, check: null, checking: false, accepted: false });
function Harness() {
  const [nodes, setNodes] = useState([node(1, 'n1'), node(2, 'n2')]);
  useEffect(() => {
    seen.nodes = nodes;
    seen.setNodes = setNodes;
  }, [nodes]);
  return <BulkSshTools hostUid="h1" nodes={nodes} setNodes={setNodes} W={CM.haAddSlave} L={CM.haSlavePoc} testId="bulk" />;
}

it('drops a check\'s answer for a node whose inputs changed meanwhile, and keeps the others\'', async () => {
  const answers = [];
  mocks.check.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  await act(async () => root.render(<Provider store={store}><Harness /></Provider>));
  await act(async () => container.querySelector('[data-testid="bulk-check"]').click());
  // The first node's host changed while its check was on its way.
  await act(async () => seen.setNodes((prev) => prev.map((n) => (n.id === 1 ? { ...n, ssh: { ...n.ssh, host: 'other' } } : n))));
  await act(async () => answers[0]({ result: 'hostkey_unknown', hostkey_sha256: 'SHA256:n1' }));
  await act(async () => answers[1]({ result: 'hostkey_unknown', hostkey_sha256: 'SHA256:n2' }));
  expect(seen.nodes[0]).toMatchObject({ checking: false, check: null });
  expect(seen.nodes[1].check).toMatchObject({ hostkey_sha256: 'SHA256:n2' });
});
