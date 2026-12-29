import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataTable, Group, KV, Notice, Pairs, Pick, State } from './haParts';

vi.mock('../../../../constants/useCM', () => ({ useCM: () => ({ haAddSlave: { colItem: 'Item', colValue: 'Value' } }) }));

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
const show = (node) => act(async () => root.render(node));
const q = (id) => container.querySelector(`[data-testid="${id}"]`);

it('puts the test id on the box of a section and of a notice, with the title and the content inside', async () => {
  await show(<><Group title="Nodes" right={<State variant="rose" label="fail" />} data-testid="g">in group</Group><Notice variant="danger" title="Stopped" data-testid="n">in notice</Notice></>);
  expect(q('g').querySelector('legend').textContent).toBe('Nodesfail');
  expect(q('g').textContent).toContain('in group');
  expect(q('n').textContent).toContain('Stopped');
  expect(q('n').textContent).toContain('in notice');
});

it('leaves out the empty rows of a value list', async () => {
  await show(<KV rows={[['Host', 'h1'], false, null, ['Port', 0]]} />);
  expect([...container.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Host', 'Port']);
  expect(container.textContent).toBe('Hosth1Port0');
});

it('draws a table whose text can be selected, keeping a column\'s own header class', async () => {
  await show(<DataTable columns={[{ header: 'ha_db_list', accessor: 'a', className: 'normal-case!' }]} data={[{ rowKey: 'r', a: 'v' }]} />);
  expect(container.querySelector('th').className).toContain('normal-case!');
  expect(container.querySelector('td').textContent).toBe('v');
  expect(container.querySelector('table').parentElement.className).toContain('select-text');
});

it('shows names and values as a table, without the empty rows', async () => {
  await show(<Pairs rows={[['Host', 'h1'], null, ['Port', 0]]} />);
  expect([...container.querySelectorAll('tr')].map((r) => r.textContent)).toEqual(['ItemValue', 'Hosth1', 'Port0']);
});

it('ticks when its text or its box is pressed, not when disabled', async () => {
  const onChange = vi.fn();
  await show(<Pick label="I agree" checked={false} onChange={onChange} data-testid="p" />);
  expect(q('p').type).toBe('checkbox');
  await act(async () => container.querySelector('label span').click());
  await act(async () => container.querySelector('label').click());
  expect(onChange).toHaveBeenCalledTimes(2);
  await show(<Pick label="I agree" checked={false} onChange={onChange} disabled data-testid="p" />);
  await act(async () => container.querySelector('label').click());
  expect(onChange).toHaveBeenCalledTimes(2);
});
