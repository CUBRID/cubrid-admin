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

  it('marks a run CMS no longer has, and keeps it listed', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('j1'));
    await reg.add('u', 'h', record('j2'));
    expect(await reg.markGone('u', 'h', 'j1')).toBe(true);
    expect(await reg.markGone('u', 'h', 'j1')).toBe(false);
    expect(await reg.markGone('u', 'h', 'none')).toBe(false);
    expect((await reg.list('u', 'h')).find((r) => r.uuid === 'j1')?.gone).toEqual(expect.any(String));
  });

  it('changes a file one change after another, so changes at the same time are all kept', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('j0'));
    await Promise.all([reg.add('u', 'h', record('j1')), reg.markGone('u', 'h', 'j0'), reg.add('u', 'h', record('j2')), reg.add('u', 'h', record('j3'))]);
    const list = await reg.list('u', 'h');
    expect(list.map((r) => r.uuid)).toEqual(['j3', 'j2', 'j1', 'j0']);
    expect(list.find((r) => r.uuid === 'j0')?.gone).toEqual(expect.any(String));
    // A change that failed does not stop the next one of the same file.
    const changeOf = (reg as unknown as { changeOf: (f: string, c: () => Promise<unknown>) => Promise<unknown> }).changeOf.bind(reg);
    const failed = changeOf('f', async () => { throw new Error('write failed'); });
    const next = changeOf('f', async () => 'written');
    await expect(failed).rejects.toThrow('write failed');
    await expect(next).resolves.toBe('written');
  });
  it('keeps the last whole file when a write fails part way', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('j1'));
    const dir = path.join(mockDir, 'ha-poc-jobs');
    const file = path.join(dir, fs.readdirSync(dir)[0], 'h.json');
    // The file beside it cannot be written (a folder there): the write fails before the registry file is touched.
    fs.mkdirSync(`${file}.${process.pid}.tmp`);
    await expect(reg.add('u', 'h', record('j2'))).rejects.toThrow();
    expect((await reg.list('u', 'h')).map((r) => r.uuid)).toEqual(['j1']);
    fs.rmdirSync(`${file}.${process.pid}.tmp`);
    await reg.add('u', 'h', record('j2'));
    expect((await reg.list('u', 'h')).map((r) => r.uuid)).toEqual(['j2', 'j1']);
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});
