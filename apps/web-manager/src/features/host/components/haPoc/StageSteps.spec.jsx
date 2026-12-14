import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import StageSteps from './StageSteps';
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

const L = CM.haSlavePoc;
const step = (no, stage, id, node) => ({ no, stage, id, title: `${id} title`, node, state: 'pending' });

// Node restart (off for now: a settings apply always restarts the whole group); kept for when it comes back.
it.skip('keeps each node restart of a settings apply with its replication check, one node after the other', async () => {
  const steps = [
    step(1, 'S1', 'precheck', ''),
    step(2, 'A2', 'apply_node_restart', 'nodeB'),
    step(3, 'S19', 'verify', 'nodeB'),
    step(4, 'A2', 'apply_node_restart', 'nodeC'),
    step(5, 'S19', 'verify', 'nodeC'),
    step(6, 'A5', 'apply_mark', 'nodeA'),
  ];
  await act(async () => root.render(<StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={false} testId="steps" />));
  const restart = container.querySelector('[data-testid="ha-stage-group-nodeRestart"]');
  expect(restart.textContent).toContain('Node restart, one node at a time');
  const rows = [...restart.querySelectorAll('li')].map((li) => li.textContent);
  expect(rows).toEqual([
    '2A2apply_node_restart titlenodeB',
    '3S19verify titlenodeB',
    '4A2apply_node_restart titlenodeC',
    '5S19verify titlenodeC',
  ]);
  // One block for the restarts; remembering the settings goes with the checks after them.
  expect(container.querySelectorAll('[data-testid="ha-stage-group-nodeRestart"]')).toHaveLength(1);
  expect(container.querySelector('[data-testid="ha-stage-group-verify"]').textContent).toContain('apply_mark title');
});

it('leaves the replication checks after a full restart in their own group', async () => {
  const steps = [
    step(1, 'S18', 'full_stop', 'nodeB'),
    step(2, 'S19', 'verify', 'nodeB'),
  ];
  await act(async () => root.render(<StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={false} testId="steps" />));
  expect(container.querySelector('[data-testid="ha-stage-group-fullRestart"]').textContent).not.toContain('verify title');
  expect(container.querySelector('[data-testid="ha-stage-group-verify"]').textContent).toContain('verify title');
  expect(container.querySelector('[data-testid="ha-stage-group-nodeRestart"]')).toBeNull();
});
