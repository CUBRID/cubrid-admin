import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { CM } from './cmLabels';
import { CM_KO } from './cmLabels.ko';

// Every action the server names for the API log (@LogAction) has a label in
// the log screen's table, in both languages: a missing one shows as its raw
// name. Run from apps/web-manager, as every web test is.
const API_SRC = join(process.cwd(), '../api-server/src');
const controllerFiles = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return controllerFiles(path);
  return name.endsWith('.controller.ts') ? [path] : [];
});

it('has a label for every action the server writes to the API log', () => {
  const actions = new Set();
  for (const file of controllerFiles(API_SRC)) {
    for (const [, action] of readFileSync(file, 'utf8').matchAll(/@LogAction\('([^']+)'\)/g)) actions.add(action);
  }
  expect(actions.size).toBeGreaterThan(50);
  expect([...actions].filter((a) => !(a in CM.apiLogActions))).toEqual([]);
  expect([...actions].filter((a) => !(a in CM_KO.apiLogActions))).toEqual([]);
});
