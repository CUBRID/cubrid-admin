import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HaJobRegistry } from './ha-job-registry';

let mockDir = '';
jest.mock('@util', () => ({ getStoragePath: () => mockDir }));

describe('HaJobRegistry', () => {
  beforeEach(() => {
    mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-job-registry-'));
  });
  afterEach(() => {
    fs.rmSync(mockDir, { recursive: true, force: true });
  });

  const record = (uuid: string) => ({ uuid, action: 'run', startedAt: 't', newNodes: [], existingNodes: [] });

  it('keeps the newest runs first, per user and host, and only 20', async () => {
    const reg = new HaJobRegistry();
    expect(await reg.list('u', 'h')).toEqual([]);
    for (let i = 0; i < 22; i += 1) await reg.add('u', 'h', record(`j${i}`));
    const list = await reg.list('u', 'h');
    expect(list).toHaveLength(20);
    expect(list[0].uuid).toBe('j21');
    expect(await reg.list('u', 'other')).toEqual([]);
    expect(await reg.list('v', 'h')).toEqual([]);
  });

  it('keeps the HA settings apply runs apart from the node add runs', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('add1'));
    await reg.add('u', 'h', record('apply1'), 'apply-config');
    expect((await reg.list('u', 'h')).map((r) => r.uuid)).toEqual(['add1']);
    expect((await reg.list('u', 'h', 'apply-config')).map((r) => r.uuid)).toEqual(['apply1']);
  });

  it('marks a run CMS no longer has, keeps it listed, and leaves it out of the recent runs', async () => {
    const reg = new HaJobRegistry();
    const now = new Date().toISOString();
    await reg.add('u', 'h', { ...record('j1'), startedAt: now });
    await reg.add('u', 'h', { ...record('j2'), startedAt: now });
    expect(await reg.markGone('u', 'h', 'j1')).toBe(true);
    expect(await reg.markGone('u', 'h', 'j1')).toBe(false);
    expect(await reg.markGone('u', 'h', 'none')).toBe(false);
    expect((await reg.list('u', 'h')).find((r) => r.uuid === 'j1')?.gone).toEqual(expect.any(String));
    expect((await reg.recent('u', 0)).map((k) => k.record.uuid)).toEqual(['j2']);
    // A settings apply run in its own records.
    await reg.add('u', 'h', { ...record('a1'), startedAt: now }, 'apply-config');
    expect(await reg.markGone('u', 'h', 'a1')).toBe(false);
    expect(await reg.markGone('u', 'h', 'a1', 'apply-config')).toBe(true);
    expect((await reg.recent('u', 0)).map((k) => k.record.uuid)).toEqual(['j2']);
  });
});
