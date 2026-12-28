import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it } from 'vitest';
import HomeFeatureList from './HomeFeatureList';
import { CM } from '../../../constants/cmLabels';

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

it('lists the four features as plain text that does not look clickable', async () => {
  const store = configureStore({ reducer: { user: () => ({ preferences: { uiLocale: 'en' } }) } });
  await act(async () => root.render(<Provider store={store}><HomeFeatureList /></Provider>));

  const items = [...container.querySelectorAll('li')];
  expect(items.map((li) => li.querySelector('span:last-child').textContent)).toEqual(
    [CM.hostManagement, CM.volumeMonitor, CM.performance, CM.lockInfo]
  );
  expect(container.querySelector('button, a, [role="button"], [onclick]')).toBeNull();
  const classes = [...container.querySelectorAll('*')].map((el) => String(el.className)).join(' ');
  expect(classes).not.toMatch(/\b(?:border|rounded-full|shadow|cursor-pointer)\b|hover:|\bbg-/);
  expect(container.querySelector('ul').className).toContain('cursor-default');
});
