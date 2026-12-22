import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ModalStatusError } from './ActionStatus';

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

const render = (locale, props) => act(async () => {
  const store = configureStore({ reducer: { user: (s = { preferences: { uiLocale: locale } }) => s } });
  root.render(<Provider store={store}><ModalStatusError {...props} /></Provider>);
});

it('says at once that a change was refused while an HA node add runs, whatever form the error has', async () => {
  await render('ko', { error: 'HA 작업(노드 추가 또는 그룹 재시작)이 실행 중이라 끝날 때까지 변경할 수 없습니다.' });
  expect(container.textContent).toContain('HA 작업(노드 추가 또는 그룹 재시작)이 실행 중이라 끝날 때까지 변경할 수 없습니다.');
  expect(container.textContent).not.toContain('작업을 완료할 수 없습니다');

  await render('en', { error: { message: 'x', response: { data: { type: '/errors/ha/job_running' } } }, message: 'Could not stop' });
  expect(container.textContent).toContain('An HA job (node add or group restart) is running. Changes are blocked until it ends.');
  expect(container.textContent).not.toContain('Could not stop');
});

it('keeps its general line, or the caller\'s, for other errors', async () => {
  await render('en', { error: 'Database not found' });
  expect(container.textContent).toContain('The operation could not be completed');
  await render('en', { error: 'Database not found', message: 'Could not stop' });
  expect(container.textContent).toContain('Could not stop');
});
