import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCM } from '../../constants/useCM';
import { JobResultModal } from './JobResultModal';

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

const render = (result) => act(async () => {
  const store = configureStore({ reducer: () => ({ user: { preferences: { uiLocale: 'en' } }, host: { hosts: [] } }) });
  root.render(<Provider store={store}><JobResultModal result={result} onClose={vi.fn()} /></Provider>);
});

it('shows a failed unload continued in the background with CMS\'s message in the body, as the unload dialog does', async () => {
  const CM = getCM('en');
  await render({ jobId: 'j1', type: 'unload', dbname: 'demodb', status: 'failed', error: { message: 'unloaddb: the output directory is not allowed' } });
  expect(document.body.textContent).toContain('unloaddb: the output directory is not allowed');
  expect(document.body.textContent).not.toContain(CM.operationCouldNotBeCompleted);
  expect([...document.querySelectorAll('button')].find((b) => b.textContent.includes(CM.showDetails))).toBeUndefined();
  expect(document.body.textContent).not.toContain(CM.thingsToCheck);
});
