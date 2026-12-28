import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// The raw editors no longer validate on the client: the server does, and a
// rejected save comes back as 400 with per-line `problems`, shown through
// the status modal. These cover that path for cubrid.conf/cm.conf
// (CubridConfigEditor) and broker.conf (BrokerConfigEditor).
const { confirmMock, heartbeatMock } = vi.hoisted(() => ({ confirmMock: vi.fn(), heartbeatMock: vi.fn() }));
vi.mock('../monitoringApi', () => ({ monitoringApi: { getHaHeartbeatList: heartbeatMock } }));
// CodeMirror needs layout jsdom lacks; these tests are about loading and
// saving, so the editor is a plain textarea with the same test id.
vi.mock('../confEditor/ConfEditor', () => ({
  default: ({ value, onChange, readOnly, testId }) => (
    <textarea data-testid={testId} value={value} readOnly={readOnly} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('../../../infrastructure/hooks/useConfirm', () => ({ useConfirm: () => confirmMock }));
vi.mock('../../host/hostApi', () => ({ hostApi: { getHostConfig: vi.fn(), setHostConfig: vi.fn() } }));
vi.mock('../../broker/brokerApi', () => ({ brokerApi: { getBrokerConfig: vi.fn(), updateBrokerConfig: vi.fn() } }));
vi.mock('../../layout/layoutSlice', () => ({
  setTabDirty: payload => ({ type: 'dirty', payload }),
  showStatusModal: payload => ({ type: 'status', payload }),
}));
import { hostApi } from '../../host/hostApi';
import { brokerApi } from '../../broker/brokerApi';
import { CM } from '../../../constants/cmLabels';
import CubridConfigEditor from './CubridConfigEditor';
import BrokerConfigEditor from './BrokerConfigEditor';

const config = text => ({ conflist: [{ confdata: text.split('\n') }] });
const changedOnHost = { response: { status: 409, data: { status: 409, data: { code: 'CHANGED_SINCE_LOADED' } } } };
const rejected400 = problems => ({ response: { status: 400, data: { status: 400, note: 'Invalid configuration', data: { problems } } } });

let container;
let root;
let store;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  // The save itself is confirmed first (restart notice); yes unless a test says otherwise.
  confirmMock.mockResolvedValue(true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  store = configureStore({
    reducer: (current = {
      host: { hosts: [] },
      layout: { refreshCounter: 0, refreshTabId: null },
      user: { preferences: { uiLocale: 'en' } },
      lastStatus: null,
      lastRestart: null,
    }, action) => {
      if (action.type === 'status') return { ...current, lastStatus: action.payload };
      if (action.type === 'haRestart/openHaRestart') return { ...current, lastRestart: action.payload };
      if (action.type === 'haRestart/openHaNodeRestart') return { ...current, lastRestart: { node: action.payload } };
      return current;
    },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const edit = async (textarea, next) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, next);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
});
// The editor is a lazy chunk: wait for it after each render.
const settle = () => act(async () => { await vi.dynamicImportSettled(); });
const q = id => container.querySelector(`[data-testid="${id}"]`);

async function saveCmConf(next) {
  hostApi.getHostConfig.mockResolvedValue(config('[cm]\ncm_port=8001'));
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="cmconf" /></Provider>));
  await settle();
  await edit(q('cubrid-config-textarea'), next);
  await act(async () => q('cubrid-config-save-btn').click());
}

it('sends cm.conf to the server without a client-side check, even when it is invalid', async () => {
  hostApi.setHostConfig.mockResolvedValue({ success: true });
  await saveCmConf('[cm]\ncm_port=70000');
  expect(hostApi.setHostConfig).toHaveBeenCalledWith('host', { confname: 'cmconf', confdata: ['[cm]', 'cm_port=70000'], loaded: ['[cm]', 'cm_port=8001'] });
});

it('shows the server\'s per-line reasons when it rejects the save', async () => {
  hostApi.setHostConfig.mockRejectedValue(rejected400([
    { lineNo: 2, key: 'cm_port', message: 'cm_port — Must be <= 65535' },
  ]));
  await saveCmConf('[cm]\ncm_port=70000');
  const status = store.getState().lastStatus;
  expect(status).toMatchObject({ type: 'error', title: CM.invalidConfigValues, guidance: ['Line 2: cm_port — Must be <= 65535'] });
  // Still dirty — nothing was saved.
  expect(q('cubrid-config-save-btn').disabled).toBe(false);
});

it('shows the server\'s warnings after a successful save', async () => {
  hostApi.setHostConfig.mockResolvedValue({ success: true, warnings: ['Line 3: server_long_query_time — not read by CMS; this line has no effect.'] });
  await saveCmConf('[cm]\ncm_port=8001\nserver_long_query_time=10');
  expect(store.getState().lastStatus).toMatchObject({ type: 'success', guidance: [expect.stringContaining('server_long_query_time')] });
});

it('saves a value the rules do not accept and asks to check the names and values (no longer refused)', async () => {
  hostApi.setHostConfig.mockResolvedValue({
    success: true,
    warnings: ['Line 2: cm_port — Must be ≤ 65535', 'Line 3: cm_prot — not a cm.conf parameter'],
    warningProblems: [
      { lineNo: 2, key: 'cm_port', code: 'MAX', params: { max: 65535 }, message: 'cm_port — Must be ≤ 65535' },
      { lineNo: 3, key: 'cm_prot', code: 'CM_UNKNOWN_KEY', message: 'cm_prot — not a cm.conf parameter' },
    ],
  });
  await saveCmConf('[cm]\ncm_port=70000\ncm_prot=8001');
  const status = store.getState().lastStatus;
  expect(status).toMatchObject({ type: 'success', title: CM.configSaved });
  expect(status.message).toBe(`${CM.configUpdatedMsg('cm.conf')} ${CM.confSavedUnverifiedMsg}`);
  expect(status.guidance).toHaveLength(2);
  expect(q('cubrid-config-save-btn').disabled).toBe(true);
});

it('keeps the plain saved message when every warning is only a warning', async () => {
  hostApi.setHostConfig.mockResolvedValue({ success: true, warnings: ['Line 2: x'], warningProblems: [{ lineNo: 2, key: 'data_buffer_pages', severity: 'warning', code: 'DEPRECATED_KEY', message: 'x' }] });
  await saveCmConf('[cm]\ncm_port=8002');
  expect(store.getState().lastStatus.message).toBe(CM.configUpdatedMsg('cm.conf'));
});

it('broker.conf: a saved file with values the rules do not accept asks to check them', async () => {
  brokerApi.getBrokerConfig.mockResolvedValue(config('[broker]\nMASTER_SHM_ID=30001'));
  brokerApi.updateBrokerConfig.mockResolvedValue({ success: true, warnings: ['Line 2: BROKR_PORT'], warningProblems: [{ lineNo: 2, key: 'BROKR_PORT', code: 'UNKNOWN_KEY', message: 'BROKR_PORT' }] });
  await act(async () => root.render(<Provider store={store}><BrokerConfigEditor hostUid="host" /></Provider>));
  await settle();
  await edit(q('broker-config-textarea'), '[broker]\nBROKR_PORT=1');
  await act(async () => q('broker-config-save-btn').click());
  expect(store.getState().lastStatus.message).toBe(`${CM.brokerConfigSaveSuccess} ${CM.confSavedUnverifiedMsg}`);
});

it('broker.conf: success shows only the server warnings (the restart was said before saving)', async () => {
  brokerApi.getBrokerConfig.mockResolvedValue(config('[broker]\nMASTER_SHM_ID=30001'));
  brokerApi.updateBrokerConfig.mockResolvedValue({ success: true, warnings: ['Line 1: some warning'] });
  await act(async () => root.render(<Provider store={store}><BrokerConfigEditor hostUid="host" /></Provider>));
  await settle();
  await edit(q('broker-config-textarea'), '[broker]\nMASTER_SHM_ID=30002');
  await act(async () => q('broker-config-save-btn').click());
  expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ description: CM.brokerConfigSaveConfirmDesc }));
  expect(store.getState().lastStatus.guidance).toEqual(['Line 1: some warning']);
});

it('broker.conf: a server rejection shows its reasons and no restart notice', async () => {
  brokerApi.getBrokerConfig.mockResolvedValue(config('[broker]\nMASTER_SHM_ID=30001'));
  brokerApi.updateBrokerConfig.mockRejectedValue(rejected400([
    { lineNo: 4, key: 'MAX_NUM_APPL_SERVER', message: '[%query_editor] MAX_NUM_APPL_SERVER — Must be >= MIN_NUM_APPL_SERVER (currently 8)' },
  ]));
  await act(async () => root.render(<Provider store={store}><BrokerConfigEditor hostUid="host" /></Provider>));
  await settle();
  await edit(q('broker-config-textarea'), '[broker]\nMASTER_SHM_ID=30002');
  await act(async () => q('broker-config-save-btn').click());
  const status = store.getState().lastStatus;
  expect(status.type).toBe('error');
  expect(status.guidance).toEqual(['Line 4: [%query_editor] MAX_NUM_APPL_SERVER — Must be >= MIN_NUM_APPL_SERVER (currently 8)']);
});

it('offers to reload when the file changed on the host since it was opened, and reloads on confirm', async () => {
  hostApi.setHostConfig.mockRejectedValue(changedOnHost);
  confirmMock.mockResolvedValue(true);
  await saveCmConf('[cm]\ncm_port=8002');
  hostApi.getHostConfig.mockResolvedValue(config('[cm]\ncm_port=9000'));
  await act(async () => { await Promise.resolve(); });

  expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: CM.confChangedOnHostTitle, confirmLabel: CM.reloadFileBtn }));
  expect(hostApi.getHostConfig).toHaveBeenCalledTimes(2);
  expect(store.getState().lastStatus).toBeNull();
});

it('keeps the edits when the reload is declined', async () => {
  hostApi.setHostConfig.mockRejectedValue(changedOnHost);
  confirmMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await saveCmConf('[cm]\ncm_port=8002');

  expect(hostApi.getHostConfig).toHaveBeenCalledTimes(1);
  expect(q('cubrid-config-textarea').value).toBe('[cm]\ncm_port=8002');
  expect(store.getState().lastStatus).toBeNull();
});

it('broker.conf: sends the loaded file and offers a reload when it changed on the host', async () => {
  brokerApi.getBrokerConfig.mockResolvedValue(config('[broker]\nMASTER_SHM_ID=30001'));
  brokerApi.updateBrokerConfig.mockRejectedValue(changedOnHost);
  confirmMock.mockResolvedValue(true);
  await act(async () => root.render(<Provider store={store}><BrokerConfigEditor hostUid="host" /></Provider>));
  await settle();
  await edit(q('broker-config-textarea'), '[broker]\nMASTER_SHM_ID=30002');
  await act(async () => q('broker-config-save-btn').click());

  expect(brokerApi.updateBrokerConfig).toHaveBeenCalledWith('host', ['[broker]', 'MASTER_SHM_ID=30002'], ['[broker]', 'MASTER_SHM_ID=30001']);
  expect(brokerApi.getBrokerConfig).toHaveBeenCalledTimes(2);
  expect(store.getState().lastStatus).toBeNull();
});

it.each([
  ['cubridconf', '[common]\ncubrid_port_id=1523', '[common]\ncubrid_port_id=1524', 'cubridConfSaveConfirmDesc'],
  ['cmconf', '[cm]\ncm_port=8001', '[cm]\ncm_port=8002', 'cmConfSaveConfirmDesc'],
  ['haconf', '[common]\nha_node_list=g@a:b', '[common]\nha_node_list=g@a:b:c', 'haConfSaveConfirmDesc'],
  ['databases', 'hadb\t/d/hadb\ta:b\t/d/hadb\tfile:/d/hadb/lob', 'hadb\t/d/hadb\ta:b:c\t/d/hadb\tfile:/d/hadb/lob', 'databasesTxtSaveConfirmDesc'],
])('%s: asks before saving with what must be restarted, and saves nothing if declined', async (confname, loaded, next, desc) => {
  hostApi.getHostConfig.mockResolvedValue(config(loaded));
  confirmMock.mockResolvedValue(false);
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname={confname} /></Provider>));
  await edit(q('cubrid-config-textarea'), next);
  await act(async () => q('cubrid-config-save-btn').click());

  expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ description: CM[desc] }));
  expect(hostApi.setHostConfig).not.toHaveBeenCalled();
  expect(q('cubrid-config-textarea').value).toBe(next);
  expect(store.getState().lastStatus).toBeNull();
});

it('broker.conf: saves nothing and keeps the edits when the save is declined', async () => {
  brokerApi.getBrokerConfig.mockResolvedValue(config('[broker]\nMASTER_SHM_ID=30001'));
  confirmMock.mockResolvedValue(false);
  await act(async () => root.render(<Provider store={store}><BrokerConfigEditor hostUid="host" /></Provider>));
  await edit(q('broker-config-textarea'), '[broker]\nMASTER_SHM_ID=30002');
  await act(async () => q('broker-config-save-btn').click());

  expect(brokerApi.updateBrokerConfig).not.toHaveBeenCalled();
  expect(q('broker-config-textarea').value).toBe('[broker]\nMASTER_SHM_ID=30002');
});

it('says a CMS admin account is needed when CMS refuses databases.txt for that reason', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('hadb\t/d/hadb\ta:b\t/d/hadb\tfile:/d/hadb/lob'));
  hostApi.setHostConfig.mockRejectedValue({ response: { status: 500, data: { note: "The user don't have authority to execute the task: setsysparam for cm.conf or databases.txt (ADMIN is required)" } } });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="databases" /></Provider>));
  await edit(q('cubrid-config-textarea'), 'hadb\t/d/hadb\ta:b:c\t/d/hadb\tfile:/d/hadb/lob');
  await act(async () => q('cubrid-config-save-btn').click());

  expect(store.getState().lastStatus).toMatchObject({ type: 'error', title: CM.saveFailed, message: CM.confSaveNeedsCmsAdminMsg('databases.txt') });
});

it('shows the real file name for cubrid_ha.conf and databases.txt', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]'));
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  expect(document.body.textContent).toContain(CM.configEditorColonLabel('cubrid_ha.conf'));
  expect(document.body.textContent).not.toContain('haconf');
});

it('names cm.conf, not its confname, when CMS refuses it for a non-admin account', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[cm]\ncm_port=8001'));
  hostApi.setHostConfig.mockRejectedValue({ response: { status: 500, data: { note: "The user don't have authority to execute the task: setsysparam for cm.conf or databases.txt (ADMIN is required)" } } });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="cmconf" /></Provider>));
  await edit(q('cubrid-config-textarea'), '[cm]\ncm_port=8002');
  await act(async () => q('cubrid-config-save-btn').click());

  expect(store.getState().lastStatus).toMatchObject({ message: CM.confSaveNeedsCmsAdminMsg('cm.conf') });
});

// Disabled for this release: the HA group restart (was: '..., and opens the group restart only from its button').
it('says a saved cubrid_ha.conf saved, even on a host of a running HA group, with no group restart button', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_mode=on'));
  hostApi.setHostConfig.mockResolvedValue({ success: true });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  await settle();
  expect(confirmMock).not.toHaveBeenCalled();
  await edit(q('cubrid-config-textarea'), '[common]\nha_mode=on\nha_copy_sync_mode=sync');
  // Disabled for this release: the toolbar's HA group restart button.
  // // Not while the edit is not saved.
  // expect(q('cubrid-config-ha-restart-btn').disabled).toBe(true);
  expect(q('cubrid-config-ha-restart-btn')).toBeNull();
  await act(async () => q('cubrid-config-save-btn').click());
  expect(confirmMock.mock.calls[0][0].description).toBe('Make the same change on every HA node. The saved values take effect when the whole group is restarted. Save it?');
  expect(heartbeatMock).not.toHaveBeenCalled();
  expect(store.getState().lastRestart).toBeNull();
  expect(store.getState().lastStatus).toMatchObject({ type: 'success' });

  // Disabled for this release: the toolbar's HA group restart button.
  // expect(q('cubrid-config-ha-restart-btn').textContent).toContain('Restart the whole group');
  // await act(async () => q('cubrid-config-ha-restart-btn').click());
  // expect(store.getState().lastRestart).toEqual({ hostUid: 'host' });
  expect(q('cubrid-config-ha-restart-btn')).toBeNull();
});

// Disabled for this release: the HA group restart (was: 'offers the group restart on the HA files only').
it('offers no group restart on the other files either', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\ncubrid_port_id=1523'));
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="cubridconf" /></Provider>));
  await settle();
  expect(q('cubrid-config-ha-restart-btn')).toBeNull();
});

// Disabled for this release: the HA group restart (was: '... and offers the group restart').
it('after saving cubrid_ha.conf, says how each changed key takes effect, with no group restart button', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_port_id=59901\nha_mode=on'));
  hostApi.setHostConfig.mockResolvedValue({ success: true });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  await settle();
  expect(q('ha-saved-notice')).toBeNull();
  await edit(q('cubrid-config-textarea'), '[common]\nha_port_id=59902\nha_mode=on\nha_copy_sync_mode=sync:sync\nha_max_heartbeat_gap=6');
  await act(async () => q('cubrid-config-save-btn').click());

  expect(q('ha-saved-group').textContent).toBe(CM.haSaved.group('ha_port_id'));
  expect(q('ha-saved-group-only').textContent).toBe(CM.haSaved.groupOnly('ha_max_heartbeat_gap'));
  expect(q('ha-saved-node').textContent).toBe(CM.haSaved.node('ha_copy_sync_mode'));
  expect(q('ha-saved-sync-mode').textContent).toBe(CM.haSaved.replicaAsync);
  expect(q('ha-saved-not-while-running')).toBeNull();
  expect(q('ha-saved-node-restart-btn')).toBeNull();

  // Disabled for this release: the notice's HA group restart button.
  // await act(async () => q('ha-saved-group-restart-btn').click());
  // expect(store.getState().lastRestart).toEqual({ hostUid: 'host' });
  expect(q('ha-saved-group-restart-btn')).toBeNull();
  expect(store.getState().lastRestart).toBeNull();
  await act(async () => q('ha-saved-close-btn').click());
  expect(q('ha-saved-notice')).toBeNull();
});

it('after saving cubrid_ha.conf, names the keys that cannot change while the group runs', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_mode=on\nha_db_list=a'));
  hostApi.setHostConfig.mockResolvedValue({ success: true });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  await settle();
  await edit(q('cubrid-config-textarea'), '[common]\nha_mode=on\nha_db_list=a,b');
  await act(async () => q('cubrid-config-save-btn').click());
  expect(q('ha-saved-group').textContent).toBe(CM.haSaved.group('ha_db_list'));
  expect(q('ha-saved-not-while-running').textContent).toBe(CM.haSaved.notWhileRunning('ha_db_list'));
});

it('shows no HA notice when a save changes nothing or fails', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_mode=on'));
  hostApi.setHostConfig.mockRejectedValue(rejected400([{ lineNo: 2, key: 'ha_port_id', message: 'ha_port_id — bad' }]));
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  await settle();
  await edit(q('cubrid-config-textarea'), '[common]\nha_mode=on\nha_port_id=x');
  await act(async () => q('cubrid-config-save-btn').click());
  expect(q('ha-saved-notice')).toBeNull();
});

it('cubrid.conf: shows the HA notice only on an HA host, for its HA keys', async () => {
  const render = async (isHA) => {
    store = configureStore({ reducer: (current = { host: { hosts: [], haInfo: { host: { isHA } } }, layout: { refreshCounter: 0 }, user: { preferences: { uiLocale: 'en' } }, lastStatus: null, lastRestart: null }) => current });
    hostApi.getHostConfig.mockResolvedValue(config('[common]\ncubrid_port_id=1523\nuse_user_hosts=no'));
    hostApi.setHostConfig.mockResolvedValue({ success: true });
    await act(async () => root.render(<Provider store={store}><CubridConfigEditor key={String(isHA)} hostUid="host" confname="cubridconf" /></Provider>));
    await settle();
    await edit(q('cubrid-config-textarea'), '[common]\ncubrid_port_id=1524\nuse_user_hosts=yes');
    await act(async () => q('cubrid-config-save-btn').click());
  };
  await render(false);
  expect(q('ha-saved-notice')).toBeNull();
  await render(true);
  expect(q('ha-saved-group-only').textContent).toBe(CM.haSaved.groupOnly('use_user_hosts'));
  expect(q('ha-saved-node')).toBeNull();
});

describe('cubrid_ha.conf compared with the other HA nodes', () => {
  const haStore = (haNodes) => configureStore({ reducer: (current = {
    host: {
      hosts: [{ uid: 'host', address: '10.0.0.1' }, { uid: 'hb', address: '10.0.0.2' }, { uid: 'hc', address: '10.0.0.3' }],
      authorizedHosts: ['host', 'hb'],
      haInfo: { host: { isHA: true, haNodes } },
    },
    layout: { refreshCounter: 0 }, user: { preferences: { uiLocale: 'en' } }, lastStatus: null, lastRestart: null,
  }) => current });
  const node = (hostname, ip) => ({ hostname, ip, state: 'slave' });
  const files = (byHost) => hostApi.getHostConfig.mockImplementation(async (uid) => {
    if (byHost[uid] instanceof Error) throw byHost[uid];
    return config(byHost[uid]);
  });
  const open = async (haNodes) => {
    store = haStore(haNodes);
    await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
    await settle();
  };
  const row = (name) => q(`ha-common-compare-${name}`);

  // Disabled for this release: the comparison with the other HA nodes (the four skipped tests below are its own).
  it('reads no other node\'s file and shows no comparison', async () => {
    files({ host: '[common]\nha_port_id=59901', hb: '[common]\nha_port_id=59902' });
    await open([node('a', '10.0.0.1'), node('b', '10.0.0.2')]);
    expect(hostApi.getHostConfig).toHaveBeenCalledTimes(1);
    expect(hostApi.getHostConfig).toHaveBeenCalledWith('host', 'haconf');
    expect(heartbeatMock).not.toHaveBeenCalled();
    expect(q('ha-common-compare')).toBeNull();
  });

  it.skip('reads each connected node\'s file and names the common keys that differ, and why a node was not compared', async () => {
    files({ host: '[common]\nha_port_id=59901\nha_node_list=g@a:b', hb: '[common]\nha_port_id=59902\nha_node_list=g@a:b\nha_copy_sync_mode=sync' });
    await open([node('a', '10.0.0.1'), node('b', '10.0.0.2'), node('c', '10.0.0.3'), node('d', '10.0.0.4')]);

    expect(hostApi.getHostConfig).toHaveBeenCalledWith('hb', 'haconf');
    expect(hostApi.getHostConfig).not.toHaveBeenCalledWith('hc', 'haconf');
    expect(row('a')).toBeNull();
    expect(row('b').textContent).toBe(`b: ${CM.haCommonCompare.different('ha_port_id')}`);
    expect(row('c').textContent).toBe(`c: ${CM.haCommonCompare.notCompared(CM.haCommonCompare.notConnected)}`);
    expect(row('d').textContent).toBe(`d: ${CM.haCommonCompare.notCompared(CM.haCommonCompare.unregistered)}`);
  });

  it.skip('compares again after a save', async () => {
    files({ host: '[common]\nha_port_id=59901', hb: '[common]\nha_port_id=59902' });
    hostApi.setHostConfig.mockResolvedValue({ success: true });
    await open([node('a', '10.0.0.1'), node('b', '10.0.0.2')]);
    expect(row('b').dataset.status).toBe('different');

    await edit(q('cubrid-config-textarea'), '[common]\nha_port_id=59902');
    await act(async () => q('cubrid-config-save-btn').click());
    expect(q('ha-common-compare').textContent).toContain(CM.haCommonCompare.allSame);
    expect(row('b')).toBeNull();
  });

  it.skip('leaves out its own node by the heartbeat\'s current node, also when the host is registered under another address', async () => {
    files({ host: '[common]\nha_port_id=59901', hb: '[common]\nha_port_id=59901' });
    heartbeatMock.mockResolvedValue({ currentnode: 'a', hanodelist: [{ node: [node('a', '172.18.0.2'), node('b', '10.0.0.2')] }] });
    await open([node('a', '172.18.0.2'), node('b', '10.0.0.2')]);
    expect(heartbeatMock).toHaveBeenCalledWith('host', { nodesOnly: true });
    expect(row('a')).toBeNull();
    expect(q('ha-common-compare').textContent).toContain(CM.haCommonCompare.allSame);
  });

  it.skip('says when a node\'s file could not be read', async () => {
    files({ host: '[common]\nha_port_id=59901', hb: new Error('down') });
    await open([node('a', '10.0.0.1'), node('b', '10.0.0.2')]);
    expect(row('b').dataset.status).toBe('readFailed');
  });

  it('compares nothing on a host that is not HA', async () => {
    store = configureStore({ reducer: (current = { host: { hosts: [], authorizedHosts: [], haInfo: {} }, layout: { refreshCounter: 0 }, user: { preferences: { uiLocale: 'en' } } }) => current });
    hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_port_id=59901'));
    await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
    await settle();
    expect(hostApi.getHostConfig).toHaveBeenCalledTimes(1);
    expect(q('ha-common-compare')).toBeNull();
  });
});

it('offers the restart of this node only when every changed key takes effect with it', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_mode=on\nha_copy_sync_mode=async'));
  hostApi.setHostConfig.mockResolvedValue({ success: true });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  await settle();
  await edit(q('cubrid-config-textarea'), '[common]\nha_mode=on\nha_copy_sync_mode=sync');
  await act(async () => q('cubrid-config-save-btn').click());
  expect(q('ha-saved-node-restart-btn').textContent).toBe(CM.haSaved.nodeButton);
  await act(async () => q('ha-saved-node-restart-btn').click());
  expect(store.getState().lastRestart).toEqual({ node: { hostUid: 'host' } });

  await edit(q('cubrid-config-textarea'), '[common]\nha_mode=on\nha_copy_sync_mode=sync\nha_port_id=59902');
  await act(async () => q('cubrid-config-save-btn').click());
  expect(q('ha-saved-node-restart-btn')).toBeNull();
});

it('names a key not to be changed while the group runs only as that, with no restart of this node offered', async () => {
  hostApi.getHostConfig.mockResolvedValue(config('[common]\nha_mode=on\nha_copy_log_base=/a'));
  hostApi.setHostConfig.mockResolvedValue({ success: true });
  await act(async () => root.render(<Provider store={store}><CubridConfigEditor hostUid="host" confname="haconf" /></Provider>));
  await settle();
  await edit(q('cubrid-config-textarea'), '[common]\nha_mode=on\nha_copy_log_base=/b');
  await act(async () => q('cubrid-config-save-btn').click());
  expect(q('ha-saved-not-while-running').textContent).toBe(CM.haSaved.notWhileRunning('ha_copy_log_base'));
  expect(q('ha-saved-node')).toBeNull();
  expect(q('ha-saved-node-restart-btn')).toBeNull();
});
