import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it } from 'vitest';
import SidebarEmptyState from './SidebarEmptyState';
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

const render = async (element, uiLocale = 'en') => {
  const store = configureStore({ reducer: () => ({ user: { preferences: { uiLocale } } }) });
  await act(async () => root.render(<Provider store={store}>{element}</Provider>));
};

it('says no host is selected and points to the host list by default', async () => {
  await render(<SidebarEmptyState />);
  expect(container.textContent).toContain(CM.noHostSelectedTitle);
  expect(container.textContent).toContain(CM.serverListAbove);
});

it('shows another state with its own action in place of the pointer to the host list', async () => {
  await render(
    <SidebarEmptyState title={CM_KO.hostNotConnectedTitle} message={CM_KO.hostNotConnectedMsg} action={<button>{CM_KO.connect}</button>} />,
    'ko',
  );
  expect(container.textContent).toContain('연결 안 됨');
  expect(container.textContent).toContain('호스트를 더블클릭해 연결하세요.');
  expect(container.querySelector('button').textContent).toBe('연결');
  expect(container.textContent).not.toContain(CM_KO.serverListAbove);
  expect(container.textContent).not.toContain(CM_KO.noHostSelectedTitle);
});
