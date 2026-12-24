import React, { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../hostApi', () => ({ hostApi: { haAddNodesStatus: vi.fn() } }));

import { hostApi } from '../../hostApi';
import { useHaJobPolling } from './useHaJobPolling';

let container;
let root;
// The job as the probe last rendered it.
const seen = { job: null };
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.resetAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

function Probe({ initial }) {
  const [job, setJob] = useState(initial);
  useHaJobPolling('h1', job, setJob);
  useEffect(() => { seen.job = job; });
  return null;
}
const render = (initial) => act(async () => root.render(<Probe initial={initial} />));
const tick = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const running = (output, next) => ({ job_status: 'running', steps: [], output, next_offset: String(next) });

it('sends one status request at a time and takes the answers in order', async () => {
  const answers = [];
  hostApi.haAddNodesStatus.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
  await render({ uuid: 'u1', job_status: 'running', steps: [], log: '', offset: 0 });
  await tick(5000); // an answer slower than the poll interval
  expect(hostApi.haAddNodesStatus).toHaveBeenCalledTimes(1);
  await act(async () => answers[0](running('a\n', 2)));
  await tick(1000);
  expect(hostApi.haAddNodesStatus).toHaveBeenCalledTimes(2);
  expect(hostApi.haAddNodesStatus).toHaveBeenLastCalledWith('h1', 'u1', 2);
  await act(async () => answers[1](running('b\n', 4)));
  expect(seen.job.log).toBe('a\nb\n');
});

it('reads a job opened again on from the log it already has', async () => {
  hostApi.haAddNodesStatus.mockResolvedValue(running('', 10));
  await render({ uuid: 'u1', job_status: 'running', steps: [], log: '0123456789', offset: 10 });
  await tick(1000);
  expect(hostApi.haAddNodesStatus).toHaveBeenCalledWith('h1', 'u1', 10);
  expect(seen.job.log).toBe('0123456789');
});

it('starts the log again when CMS has started its log again', async () => {
  hostApi.haAddNodesStatus
    .mockResolvedValueOnce(running('', 3))
    .mockResolvedValueOnce(running('new', 3));
  await render({ uuid: 'u1', job_status: 'running', steps: [], log: '0123456789', offset: 10 });
  await tick(1000);
  expect(seen.job.log).toBe('');
  await tick(1000);
  expect(hostApi.haAddNodesStatus).toHaveBeenLastCalledWith('h1', 'u1', 0);
  expect(seen.job.log).toBe('new');
});
