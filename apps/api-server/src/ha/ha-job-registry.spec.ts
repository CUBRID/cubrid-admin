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

  it('marks a run CMS no longer has, keeps it listed, and no longer finds its host', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('j1'));
    await reg.add('u', 'h', record('j2'));
    expect(await reg.markGone('u', 'h', 'j1')).toBe(true);
    expect(await reg.markGone('u', 'h', 'j1')).toBe(false);
    expect(await reg.markGone('u', 'h', 'none')).toBe(false);
    expect((await reg.list('u', 'h')).find((r) => r.uuid === 'j1')?.gone).toEqual(expect.any(String));
    expect(await reg.hostOf('u', 'j1')).toBeUndefined();
    expect(await reg.hostOf('u', 'j2')).toBe('h');
  });

  it('finds the host a run was started on by its uuid, among this user\'s hosts only', async () => {
    const reg = new HaJobRegistry();
    expect(await reg.hostOf('u', 'j1')).toBeUndefined();
    await reg.add('u', 'h/1', record('j1'));
    await reg.add('u', 'h2', record('j2'));
    await reg.add('other', 'h3', record('j3'));
    expect(await reg.hostOf('u', 'j1')).toBe('h/1');
    expect(await reg.hostOf('u', 'j2')).toBe('h2');
    expect(await reg.hostOf('u', 'j3')).toBeUndefined();
    expect(await reg.hostOf('u', 'none')).toBeUndefined();
  });

  it('reads only the hosts\' own files, and lets an error other than a missing folder out', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('j1'));
    const dir = path.join(mockDir, 'ha-poc-jobs');
    const userDir = path.join(dir, fs.readdirSync(dir)[0]);
    fs.writeFileSync(path.join(userDir, 'h.restart.json'), JSON.stringify([record('j2')]));
    expect(await reg.hostOf('u', 'j1')).toBe('h');
    expect(await reg.hostOf('u', 'j2')).toBeUndefined();
    fs.rmSync(userDir, { recursive: true });
    fs.writeFileSync(userDir, '');
    await expect(reg.hostOf('u', 'j1')).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('reads a registry file again only when its time or size changed, and passes over one it cannot read', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h', record('j1'));
    const dir = path.join(mockDir, 'ha-poc-jobs');
    const userDir = path.join(dir, fs.readdirSync(dir)[0]);
    const file = path.join(userDir, 'h.json');
    fs.writeFileSync(path.join(userDir, 'broken.json'), '{');
    fs.utimesSync(file, 1000, 1000);
    expect(await reg.hostOf('u', 'j1')).toBe('h');
    // The same size and time: the last read is used.
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('j1', 'k1'));
    fs.utimesSync(file, 1000, 1000);
    expect(await reg.hostOf('u', 'j1')).toBe('h');
    expect(await reg.hostOf('u', 'k1')).toBeUndefined();
    // Changed: read again.
    await reg.add('u', 'h', record('j2'));
    expect(await reg.hostOf('u', 'j1')).toBeUndefined();
    expect(await reg.hostOf('u', 'k1')).toBe('h');
  });

  it('drops what it read of a file once the file is gone', async () => {
    const reg = new HaJobRegistry();
    await reg.add('u', 'h1', record('j1'));
    await reg.add('u', 'h2', record('j2'));
    const cached = () => (reg as unknown as { read: Map<string, unknown> }).read.size;
    await reg.hostOf('u', 'j1');
    expect(cached()).toBe(2);
    const dir = path.join(mockDir, 'ha-poc-jobs');
    const userDir = path.join(dir, fs.readdirSync(dir)[0]);
    fs.rmSync(path.join(userDir, 'h2.json'));
    expect(await reg.hostOf('u', 'j2')).toBeUndefined();
    expect(await reg.hostOf('u', 'j1')).toBe('h1');
    expect(cached()).toBe(1);
    fs.rmSync(userDir, { recursive: true });
    expect(await reg.hostOf('u', 'j1')).toBeUndefined();
    expect(cached()).toBe(0);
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
