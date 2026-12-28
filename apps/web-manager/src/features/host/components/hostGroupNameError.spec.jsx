import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

vi.mock('../hostApi', () => ({
  hostApi: {
    createGroup: vi.fn(),
    updateGroup: vi.fn(),
  },
}));
import { hostApi } from '../hostApi';
import hostReducer from '../hostSlice';
import HostGroupNameModal from './HostGroupNameModal';
import SuggestedHaNodesModal from './SuggestedHaNodesModal';
import { UNGROUPED_GROUP_ID } from '../hostGroupUtils';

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

function makeStore(hostState) {
  const host = {
    ...hostReducer(undefined, { type: '@@init' }),
    hostGroups: {
      [UNGROUPED_GROUP_ID]: { name: '', hosts: {} },
      'g-prod': { name: 'Production', hosts: {} },
      'g-dev': { name: 'Dev', hosts: {} },
    },
    ...hostState,
  };
  return configureStore({
    reducer: {
      host: hostReducer,
      user: () => ({ preferences: { uiLocale: 'en' } }),
      layout: () => ({ statusModal: { isOpen: false } }),
    },
    preloadedState: { host },
  });
}

// What apiClient leaves on a rejected request: the server's reason in the UI language.
const serverRefusal = (message) => Object.assign(new Error(message), { response: { status: 400, data: { message } } });

const render = (store) => act(async () => {
  root.render(<Provider store={store}><HostGroupNameModal /></Provider>);
});

const typeName = (value) => act(async () => {
  const input = container.querySelector('input[name="groupName"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setValue.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

const submit = () => act(async () => {
  container.querySelector('[data-testid="group-name-submit-btn"]').click();
});

describe('HostGroupNameModal server refusals', () => {
  it('shows why creating a group was refused and stays open', async () => {
    const reason = 'A group named "production" already exists.';
    hostApi.createGroup.mockRejectedValue(serverRefusal(reason));
    const store = makeStore({ isCreateGroupModalOpen: true });
    await render(store);
    await typeName('production');
    await submit();
    expect(hostApi.createGroup).toHaveBeenCalledWith({ name: 'production' });
    expect(container.textContent).toContain(reason);
    expect(store.getState().host.isCreateGroupModalOpen).toBe(true);
  });

  it('shows why renaming a group was refused and stays open', async () => {
    const reason = '"Ungrouped" cannot be used as a group name — "Ungrouped" is reserved.';
    hostApi.updateGroup.mockRejectedValue(serverRefusal(reason));
    const store = makeStore({ isRenameGroupModalOpen: true, groupToEditId: 'g-dev', groupToEditName: 'Dev' });
    await render(store);
    await typeName('Ungrouped');
    await submit();
    expect(hostApi.updateGroup).toHaveBeenCalledWith('g-dev', { name: 'Ungrouped' });
    expect(container.textContent).toContain(reason);
    expect(store.getState().host.isRenameGroupModalOpen).toBe(true);
  });
});

describe('SuggestedHaNodesModal server refusals', () => {
  it('shows why creating the HA group was refused, and leaves no error for the Add Host dialog', async () => {
    const reason = 'A group named "production" already exists.';
    hostApi.createGroup.mockRejectedValue(serverRefusal(reason));
    const store = makeStore({
      isDiscoveryModalOpen: true,
      suggestedHaNodes: [{ hostname: 'haslave', ip: '10.0.0.2', state: 'slave' }],
      suggestedHaGroupId: UNGROUPED_GROUP_ID,
      suggestedHaAnchorHostUid: 'h1',
      hosts: [{ uid: 'h1', address: '10.0.0.1', port: 8001 }],
    });
    await act(async () => root.render(<Provider store={store}><SuggestedHaNodesModal /></Provider>));
    const input = document.querySelector('input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'production');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const create = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Create'));
    await act(async () => create.click());
    expect(hostApi.createGroup).toHaveBeenCalledWith({ name: 'production' });
    expect(document.body.textContent).toContain(reason);
    expect(store.getState().host.error).toBeNull();
  });
});
