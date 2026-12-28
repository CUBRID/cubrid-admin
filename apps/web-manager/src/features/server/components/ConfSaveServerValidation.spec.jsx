import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';

// The raw editors no longer validate on the client: the server does, and a
// rejected save comes back as 400 with per-line `problems`, shown through
// the status modal. These cover that path for cubrid.conf/cm.conf
// (CubridConfigEditor) and broker.conf (BrokerConfigEditor).
const { confirmMock } = vi.hoisted(() => ({ confirmMock: vi.fn() }));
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
    }, action) => (action.type === 'status' ? { ...current, lastStatus: action.payload } : current),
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
