import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
});
vi.mock('../../../../api/apiClient', () => ({ default: { defaults: { headers: { common: {} } } } }));
import SshTargetCard from './SshTargetCard';
import { NodeLoginFailure } from './SshProblem';
import { CM } from '../../../../constants/cmLabels';
import { CM_KO } from '../../../../constants/cmLabels.ko';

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
const node = (check) => ({ id: 1, ssh: { host: 'haxs1', sshPort: '22', osUser: 'cubrid', osPassword: 'pw' }, check, accepted: false });
const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
const L = CM.haSlavePoc;
const labels = { host: W.newNodeHost, sshPort: L.sshPort, osUser: L.osUser, osPassword: L.osPassword, acceptFingerprint: W.acceptNodeFingerprint };
const render = (check) => act(async () => root.render(
  <Provider store={store}>
    <SshTargetCard node={node(check)} onChange={() => {}} onCheck={() => {}} onAccept={() => {}} L={L} W={W} labels={labels} testId="ha-ssh" />
  </Provider>
));
const problem = () => container.querySelector('[data-testid="ha-ssh-problem"]');

it('names the node, the cause and what to do for a failed check, not just "failed"', async () => {
  await render({ result: 'no_password_auth', message: 'publickey only' });
  expect(problem().textContent).toBe('haxs1 · Cause: Password login is offTo do: Turn PasswordAuthentication on in the node\'s sshd settingsDetail: publickey only');
});

it('takes CMS\'s own action line, and shows an unknown code as it is', async () => {
  await render({ result: 'brand_new_code', message: 'x', error_action: 'do this' });
  expect(problem().textContent).toBe('haxs1 · Cause: brand_new_codeTo do: do thisDetail: x');
});

it('shows no problem for the first round or a good check, and says where the login stands', async () => {
  const result = () => container.querySelector('[data-testid="ha-ssh-result"]');
  await render({ result: 'hostkey_unknown', hostkey_sha256: 'SHA256:k' });
  expect(problem()).toBeNull();
  expect(result().getAttribute('data-result')).toBe('hostkey_unknown');
  expect(result().textContent).toBe(L.sshStateTodo);
  await render({ result: 'ok', hostkey_sha256: 'SHA256:k' });
  expect(problem()).toBeNull();
  expect(result().textContent).toBe(L.sshStateConfirmed);
  await render({ result: 'auth_failed' });
  expect(result().textContent).toBe(L.sshStateFailed);
});

it('shows what the node\'s check found under the login, and nothing before a check', async () => {
  const checks = () => container.querySelector('[data-testid="ha-ssh-checks"]');
  await render(null);
  expect(checks()).toBeNull();
  await render({ result: 'ok', hostkey_sha256: 'SHA256:k', report: { result: 'fail', errors: [{ code: 'no_room', node: 'haxs1', message: '1 GB free', action: 'free space' }], warnings: [], info: { hostname: 'haxs1', version: '11.4.5', cubrid_databases: '/db' } } });
  expect(checks().getAttribute('data-state')).toBe('done');
  expect(container.querySelector('[data-testid="ha-ssh-checks-error-0"]').getAttribute('data-code')).toBe('no_room');
  expect(container.textContent).toContain('/db');
  // The check did not run: why, in its place.
  await render({ result: 'ok', hostkey_sha256: 'SHA256:k', notRun: { error: 'busy', lock_owner: { job: 'add_nodes', status: 'running', action: 'run' } } });
  expect(checks().getAttribute('data-state')).toBe('notRun');
  expect(container.querySelector('[data-testid="ha-ssh-checks-reason"]').textContent).toBe(W.busyTitle);
});

it('says a different CUBRID version per node', async () => {
  await render({ result: 'version_mismatch', message: '11.4.5 vs 11.4.4' });
  expect(problem().textContent).toContain('The CUBRID version differs from this host\'s');
});

it('says the new node\'s replication log folder differs from this host\'s (cases 5, 6)', async () => {
  await render({ result: 'copy_log_path_mismatch', message: 'haxs1: /a/b, this server /c/d' });
  expect(problem().textContent).toBe('haxs1 · Cause: The new node\'s replication log folder differs from this host\'sTo do: Give the new node the same replication log folder as this host, or run this on the masterDetail: haxs1: /a/b, this server /c/d');
});

const notTried = (name) => ({ node: name, code: 'not_started', message: `${name}: not logged in: ns1 was refused first`, action: '' });
const renderFailure = (failure, K) => act(async () => root.render(<NodeLoginFailure failure={failure} causes={K.sshCauses} labels={K.sshLabels} title="t" testId="nl" />));
const textOf = (id) => container.querySelector(`[data-testid="nl${id}"]`)?.textContent;

it.each([
  ['en', CM.haAddSlave, 'Login not tried: hasl1, harep'],
  ['ko', CM_KO.haAddSlave, '로그인을 시도하지 않은 노드: hasl1, harep'],
])('names the nodes CMS did not try apart from the one it refused (%s)', async (_, K, line) => {
  await renderFailure({ error: 'login_failed', node_checks: [notTried('hasl1'), { node: 'ns1', code: 'auth_failed', message: 'ns1: refused', action: '' }, notTried('harep')] }, K);
  expect(textOf('-ns1')).toContain(K.sshCauses.auth_failed.cause);
  expect(textOf('-hasl1')).toBeUndefined();
  expect(textOf('-not-tried')).toBe(line);
});

it('shows the cause of the request itself when no node was tried', async () => {
  await renderFailure({ error: 'job_dir_unwritable', message: 'cannot write the lock', error_action: '', node_checks: [notTried('hasl1')] }, W);
  expect(textOf('')).toContain(W.sshCauses.job_dir_unwritable.cause);
  expect(textOf('')).not.toContain(W.sshCauses.not_started.cause);
});
