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

// The engine's -633 message as CMS passes it on.
const OTHER_DB_BACKUP = '/backup/demodb_bk0v000 is a backup of database demodb created on 12/01/26 10:00:00 instead of given database demodb created on 12/10/26 09:00:00';

const detailsButton = (CM) => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(CM.showDetails));

it('shows a failed restore continued in the background as the restore dialog does: CMS\'s message in the body, and the -633 note', async () => {
  const CM = getCM('en');
  await render({ jobId: 'j1', type: 'restore', dbname: 'demodb', status: 'failed', error: { message: OTHER_DB_BACKUP, cmsNote: OTHER_DB_BACKUP } });
  expect(document.body.textContent).toContain(OTHER_DB_BACKUP);
  for (const line of CM.restoreOtherDbBackupGuidance) expect(document.body.textContent).toContain(line);
  for (const line of CM.restoreDbGuidance) expect(document.body.textContent).not.toContain(line);

  await render({ jobId: 'j2', type: 'restore', dbname: 'demodb', status: 'failed', error: { message: 'LOG FATAL ERROR: logpb_restore<end>Restoredb cancelled or an error occurred.<end>' } });
  expect(detailsButton(CM)).toBeUndefined();
  expect(document.body.textContent).toContain('LOG FATAL ERROR: logpb_restore Restoredb cancelled or an error occurred.');
  expect(document.body.textContent).not.toContain('<end>');
  expect(document.body.textContent).not.toContain(CM.operationCouldNotBeCompleted);
  expect(document.body.textContent).not.toContain(CM.restoreOtherDbBackupGuidance[0]);
  for (const line of CM.restoreDbGuidance) expect(document.body.textContent).not.toContain(line);
});

it('keeps another job\'s failure under its details', async () => {
  const CM = getCM('en');
  await render({ jobId: 'j3', type: 'backup', dbname: 'demodb', status: 'failed', error: { message: 'backupdb: no room<end>' } });
  expect(document.body.textContent).toContain(CM.operationCouldNotBeCompleted);
  await act(async () => detailsButton(CM).click());
  expect(document.body.textContent).toContain('backupdb: no room');
  expect(document.body.textContent).not.toContain('<end>');
});
