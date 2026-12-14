import { beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ dispatched: [] }));
vi.mock('../app/store', () => ({
  store: {
    dispatch: (action) => { bridge.dispatched.push(action); return action; },
    getState: () => ({ host: { authorizedHosts: ['h1'], hostNotResponding: {} } }),
  },
}));

let apiClient;
let setHaRunLock;
let sent;

beforeEach(async () => {
  vi.resetModules();
  bridge.dispatched.length = 0;
  sent = 0;
  ({ default: apiClient } = await import('./apiClient'));
  ({ setHaRunLock } = await import('../infrastructure/haRunLock'));
  apiClient.defaults.adapter = (config) => {
    sent += 1;
    return Promise.resolve({ status: 200, data: { data: { ok: true } }, headers: {}, config });
  };
});

it('refuses a change before sending it while an HA node add runs, and lets reads through', async () => {
  setHaRunLock({ hostUid: 'h1', uuid: 'r1' });
  const err = await apiClient.post('/h2/database/stop/demodb', {}).catch((e) => e);
  expect(err.message).toBe('An HA job (node add or settings apply) is running. Changes are blocked until it ends.');
  expect(err.response.data.message).toBe(err.message);
  expect(sent).toBe(0);
  expect(bridge.dispatched).toEqual([]);

  await apiClient.get('/h2/database/start-info');
  await apiClient.post('/h1/ha/add-nodes/status', { uuid: 'r1', offset: 0 });
  expect(sent).toBe(2);
});

it('sends everything when no run goes on', async () => {
  setHaRunLock(null);
  await apiClient.post('/h2/database/stop/demodb', {});
  expect(sent).toBe(1);
});
