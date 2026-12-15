import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
const server = vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  return { groups: {}, store: null, next: 0 };
});

vi.mock('../../../app/store', () => ({ store: { getState: () => server.store.getState() } }));
vi.mock('../hostApi', () => ({
  hostApi: { createGroup: vi.fn(), addHost: vi.fn(), deleteGroup: vi.fn(), deleteHost: vi.fn() },
}));
import { hostApi } from '../hostApi';
import hostReducer from '../hostSlice';
import ImportExportHostModal from './ImportExportHostModal';
import { UNGROUPED_GROUP_ID, flattenHostsFromGroups } from '../hostGroupUtils';

const key = (name) => String(name ?? '').trim().toLowerCase();
const reply = () => ({ host_groups: structuredClone(server.groups) });
const refusal = (message) => Object.assign(new Error(message), { response: { status: 400, data: { message } } });

// The server's group rules (host.service.ts createHostGroup / addHost), enough for an import.
function fakeServer(groups) {
  server.groups = structuredClone(groups);
  server.next = 0;
  hostApi.createGroup.mockImplementation(async ({ name }) => {
    if (key(name) === 'ungrouped') throw refusal(`"${name}" cannot be used as a group name — "Ungrouped" is reserved.`);
    if (Object.entries(server.groups).some(([id, g]) => id !== UNGROUPED_GROUP_ID && key(g.name) === key(name))) {
      throw refusal(`A group named "${name}" already exists.`);
    }
    server.groups[`new-${server.next++}`] = { name: name.trim(), hosts: {} };
    return reply();
  });
  hostApi.addHost.mockImplementation(async ({ groupId, ...host }) => {
    const target = groupId ?? UNGROUPED_GROUP_ID;
    if (!server.groups[target]) {
      if (groupId) throw refusal(`Group "${groupId}" does not exist.`);
      server.groups[target] = { name: 'Ungrouped', hosts: {} };
    }
    const uid = `h-${server.next++}`;
    server.groups[target].hosts[uid] = { ...host, uid };
    return reply();
  });
}

let container;
let root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

async function importFile(fileName, text) {
  const host = {
    ...hostReducer(undefined, { type: '@@init' }),
    isImportExportModalOpen: true,
    importExportMode: 'import',
    hostGroups: structuredClone(server.groups),
    hosts: flattenHostsFromGroups(server.groups),
  };
  server.store = configureStore({
    reducer: {
      host: hostReducer,
      user: () => ({ preferences: { uiLocale: 'en' } }),
      layout: () => ({ statusModal: { isOpen: false } }),
    },
    preloadedState: { host },
  });
  await act(async () => {
    root.render(<Provider store={server.store}><ImportExportHostModal /></Provider>);
  });
  const input = container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File([text], fileName)] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // The file is read by FileReader, outside act.
  await until(() => expect(container.querySelector('input[type="file"]')).toBeNull());
  await act(async () => {
    container.querySelector('[data-testid="import-export-host-action-btn"]').click();
  });
  await until(() => expect(hostApi.addHost.mock.calls.length).toBeGreaterThan(0));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
}

async function until(check) {
  for (let i = 0; i < 100; i += 1) {
    try {
      check();
      return;
    } catch {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
  }
  check();
}

const nativeJson = (groups) => JSON.stringify({ format: 'cubrid-webmanager-hosts', version: 1, groups });
const entry = (alias, address) => ({ alias, address, port: 8001, id: 'admin' });
const aliasesIn = (groupId) => Object.values(server.groups[groupId]?.hosts ?? {}).map((h) => h.alias).sort();
const groupNames = () => Object.values(server.groups).map((g) => g.name);

describe('importing into a group name that is already there', () => {
  it('puts the hosts into the existing group, whatever its case, without making another', async () => {
    fakeServer({ 'g-prod': { name: 'Production', hosts: { old: { uid: 'old', alias: 'Old', address: '10.0.0.1', port: 8001, id: 'admin' } } } });

    await importFile('hosts.json', nativeJson([{ name: ' production ', hosts: [entry('A1', '10.0.1.1')] }]));

    expect(hostApi.createGroup).not.toHaveBeenCalled();
    expect(hostApi.addHost).toHaveBeenCalledWith(expect.objectContaining({ alias: 'A1', groupId: 'g-prod' }));
    expect(aliasesIn('g-prod')).toEqual(['A1', 'Old']);
    expect(groupNames()).toEqual(['Production']);
  });

  it('puts hosts without a group into the "Imported" group a previous import made', async () => {
    fakeServer({ 'g-imp': { name: 'Imported', hosts: { old: { uid: 'old', alias: 'Old', address: '10.0.0.1', port: 8001, id: 'admin' } } } });

    // No groups in the file and no name in the file name: the fallback group is "Imported".
    await importFile('.xml', '<hosts><host id="n1" name="B1" address="10.0.2.1" port="8001" user="admin"/></hosts>');

    expect(hostApi.createGroup).not.toHaveBeenCalled();
    expect(aliasesIn('g-imp')).toEqual(['B1', 'Old']);
    expect(groupNames()).toEqual(['Imported']);
  });

  it('makes one group for names in the file that differ only in case or spaces', async () => {
    fakeServer({});

    await importFile('hosts.json', nativeJson([
      { name: 'Staging', hosts: [entry('S1', '10.0.3.1')] },
      { name: ' STAGING', hosts: [entry('S2', '10.0.3.2')] },
      { name: 'staging ', hosts: [entry('S3', '10.0.3.3')] },
    ]));

    expect(hostApi.createGroup).toHaveBeenCalledTimes(1);
    expect(hostApi.createGroup).toHaveBeenCalledWith({ name: 'Staging' });
    expect(groupNames()).toEqual(['Staging']);
    expect(aliasesIn('new-0')).toEqual(['S1', 'S2', 'S3']);
  });

  it('still rolls back what it added when a host cannot be added', async () => {
    fakeServer({ 'g-prod': { name: 'Production', hosts: {} } });
    hostApi.deleteGroup.mockImplementation(async (groupId) => {
      delete server.groups[groupId];
      return reply();
    });
    hostApi.deleteHost.mockImplementation(async (uid) => {
      for (const g of Object.values(server.groups)) delete g.hosts[uid];
      return reply();
    });
    const addHost = hostApi.addHost.getMockImplementation();
    hostApi.addHost.mockImplementation(async (payload) => {
      if (payload.alias === 'BAD') throw refusal('Host refused.');
      return addHost(payload);
    });

    await importFile('hosts.json', nativeJson([
      { name: 'production', hosts: [entry('P1', '10.0.4.1')] },
      { name: 'New', hosts: [entry('N1', '10.0.4.2'), entry('BAD', '10.0.4.3')] },
    ]));

    // The new group is deleted, the host added to the existing group is deleted on its own.
    expect(hostApi.deleteGroup).toHaveBeenCalledWith('new-1');
    expect(hostApi.deleteHost).toHaveBeenCalledWith('h-0');
    expect(groupNames()).toEqual(['Production']);
    expect(aliasesIn('g-prod')).toEqual([]);
  });
});
