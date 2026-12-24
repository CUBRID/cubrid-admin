import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
// The real slice and screen; only the HTTP calls are stand-ins.
vi.mock('../../host/hostApi', () => ({ hostApi: { getHostEnv: vi.fn() } }));
vi.mock('../../database/databaseApi', () => {
  const databaseApi = { getStartInfo: vi.fn(), getVolumeInfo: vi.fn() };
  databaseApi.readStartInfo = (hostUid) => Promise.resolve()
    .then(() => databaseApi.getStartInfo(hostUid))
    .then((value) => ({ ok: true, value, seq: 0 }), (error) => ({ ok: false, error, seq: 0 }));
  return { databaseApi };
});
vi.mock('../../broker/brokerApi', () => ({ brokerApi: { getBrokerList: vi.fn() } }));
vi.mock('../monitoringApi', () => ({ default: { getHostStat: vi.fn() } }));

import { hostApi } from '../../host/hostApi';
import { databaseApi } from '../../database/databaseApi';
import { brokerApi } from '../../broker/brokerApi';
import monitoringApi from '../monitoringApi';
import globalMonitoring from '../globalMonitoringSlice';
import ServiceDashboard from './ServiceDashboard';
import { resetDatabaseState } from '../../database/databaseCoreSlice';
import { resetBrokerState } from '../../broker/brokerSlice';

let container;
let root;
let actions;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  actions = [];
  monitoringApi.getHostStat.mockResolvedValue({ cpu_user: '1', cpu_kernel: '1', cpu_idle: '1', cpu_iowait: '0', mem_phy_total: '100', mem_phy_free: '50' });
  brokerApi.getBrokerList.mockResolvedValue([{ broker: [] }]);
  hostApi.getHostEnv.mockResolvedValue({});
  databaseApi.getStartInfo.mockResolvedValue({ dblist: { dbs: [] }, activelist: { active: [] } });
  databaseApi.getVolumeInfo.mockResolvedValue({ freespace: '1', spaceinfo: [] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

// Two connected hosts, h0 shown. The host state follows selection and highlight only.
const render = async () => {
  const h0 = { uid: 'h0', id: 'admin', alias: 'host-zero', address: '10.0.0.1', port: 8001 };
  const h1 = { uid: 'h1', id: 'admin', alias: 'host-one', address: '10.0.0.2', port: 8001 };
  const initial = {
    hosts: [h0, h1], hostGroups: { g: { name: 'G', hosts: { h0, h1 } } }, authorizedHosts: ['h0', 'h1'],
    haInfo: {}, selectedHostUid: 'h0', highlightedHostUid: 'h0', reconnectQueue: [], loading: false,
  };
  const store = configureStore({
    reducer: {
      globalMonitoring,
      host: (s = initial, a) => {
        actions.push(a);
        if (a.type === 'host/setSelectedHost') return { ...s, selectedHostUid: a.payload, highlightedHostUid: a.payload };
        if (a.type === 'host/setHighlightedHost') return { ...s, highlightedHostUid: a.payload };
        return s;
      },
      user: (s = { preferences: { dashboardInterval: 3, brokerStatusInterval: 3, serviceVolumeInterval: 30, uiLocale: 'en' } }) => s,
      layout: (s = { activeMainTab: 'service_dashboard', refreshCounter: 0, openTabs: ['service_dashboard'] }) => s,
      databaseMonitoring: (s = { volumesChangedSeq: {} }) => s,
    },
  });
  await act(async () => root.render(<Provider store={store}><ServiceDashboard /></Provider>));
  return store;
};
const rowOf = (text) => [...container.querySelectorAll('tr')].find((tr) => tr.textContent.includes(text));
const of = (type) => actions.filter((a) => a.type === type).map((a) => a.payload);

it('a click on a host row clears the state of the host shown before it, not of the clicked host', async () => {
  const store = await render();
  await act(async () => rowOf('host-one').click());
  expect(store.getState().host.selectedHostUid).toBe('h1');
  expect(of(resetDatabaseState.type)).toEqual(['h0']);
  expect(of(resetBrokerState.type)).toEqual(['h0']);
});
