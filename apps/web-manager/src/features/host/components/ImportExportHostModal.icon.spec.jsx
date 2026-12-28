import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// layoutSlice reads the OS theme at import time; jsdom has no matchMedia.
vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
import ImportExportHostModal from './ImportExportHostModal';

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

const render = async (importExportMode) => {
  const store = configureStore({
    reducer: {
      host: () => ({ isImportExportModalOpen: true, importExportMode, hosts: [], hostGroups: {}, authorizedHosts: [] }),
      user: () => ({ preferences: { uiLocale: 'en' } }),
    },
  });
  await act(async () => root.render(<Provider store={store}><ImportExportHostModal /></Provider>));
};
// The icon next to the dialog's title (the close button has its own).
const titleIcon = () => [...document.body.querySelectorAll('[data-testid="import-export-host-modal"] .material-symbols-outlined')]
  .map((el) => el.textContent.trim()).find((name) => name !== 'close');

it('shows export with a download icon', async () => {
  await render('export');
  expect(titleIcon()).toBe('file_download');
});

it('shows import with an upload icon', async () => {
  await render('import');
  expect(titleIcon()).toBe('file_upload');
});
