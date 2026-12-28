import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import UnfinishedJobs from './UnfinishedJobs';
import { CM } from '../../../../constants/cmLabels';

it('leaves out entries without a run, and shows a date it cannot read as -', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  const items = [null, { record: null }, { record: { uuid: 'abcdef123', startedAt: 'nope', newNodes: null }, status: { job_status: 'interrupted' } }];
  await act(async () => root.render(<UnfinishedJobs items={items} onOpen={() => {}} W={CM.haAddSlave} L={CM.haSlavePoc} nodesOf={(r) => r.newNodes} />));
  const rows = container.querySelectorAll('[data-testid="ha-unfinished"] > [data-testid^="ha-unfinished-"]');
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain('abcdef12-');
  await act(async () => root.unmount());
});
