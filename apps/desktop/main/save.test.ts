import { mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveFile } from './save';

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog }));
// Lets a test fail a save between writing its temporary file and renaming it over the old one.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open), rename: vi.fn(fs.rename) };
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-save-'));
});
afterEach(async () => {
  vi.resetAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const saveTo = (file: string) => dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });

describe('file:save', () => {
  it('writes the file where the user picked and answers its path', async () => {
    const file = path.join(dir, 'report.html');
    saveTo(file);
    expect(await saveFile(null, { name: 'report.html', kind: 'html', content: '<!DOCTYPE html>' })).toBe(file);
    expect(await readFile(file, 'utf8')).toBe('<!DOCTYPE html>');
  });

  it('leaves an existing file as it was, and no temporary file, when the write fails midway', async () => {
    const file = path.join(dir, 'report.html');
    await writeFile(file, 'the old report');
    saveTo(file);
    vi.mocked(rename).mockRejectedValueOnce(new Error('disk full'));
    await expect(saveFile(null, { name: 'report.html', kind: 'html', content: 'the new report' })).rejects.toThrow('disk full');
    expect(await readFile(file, 'utf8')).toBe('the old report');
    expect(await readdir(dir)).toEqual(['report.html']);
  });

  it('names the file and says why in plain words when it can’t be written (5.11)', async () => {
    saveTo(path.join(dir, 'report.html'));
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error(`ENOSPC: no space left on device, open '${dir}'`), { code: 'ENOSPC', syscall: 'open' }));
    await expect(saveFile(null, { name: 'report.html', kind: 'html', content: '' })).rejects.toThrow(new Error('Ceteris couldn’t write report.html: the disk is full'));
  });

  it('adds the extension the user left off, and only then', async () => {
    saveTo(path.join(dir, 'report'));
    expect(await saveFile(null, { name: 'report.html', kind: 'html', content: '' })).toBe(path.join(dir, 'report.html'));
    saveTo(path.join(dir, 'analysis'));
    expect(await saveFile(null, { name: 'analysis.py', kind: 'python', content: '', helper: '' })).toBe(path.join(dir, 'analysis.py'));
    saveTo(path.join(dir, 'kept.py'));
    expect(await saveFile(null, { name: 'analysis.py', kind: 'python', content: '', helper: '' })).toBe(path.join(dir, 'kept.py'));
    saveTo(path.join(dir, 'analysis'));
    expect(await saveFile(null, { name: 'analysis.do', kind: 'stata', content: '' })).toBe(path.join(dir, 'analysis.do'));
    expect((await readdir(dir)).sort()).toEqual(['analysis.do', 'analysis.py', 'ceteris_replication.py', 'kept.py', 'report.html']);
  });

  it('writes ceteris_replication.py beside the Python script, over any file of that name, which the dialog says', async () => {
    await writeFile(path.join(dir, 'ceteris_replication.py'), 'an earlier one');
    saveTo(path.join(dir, 'mine.py'));
    await saveFile(null, { name: 'analysis.py', kind: 'python', content: 'the analysis', helper: 'the app’s code' });
    expect(await readFile(path.join(dir, 'mine.py'), 'utf8')).toBe('the analysis');
    expect(await readFile(path.join(dir, 'ceteris_replication.py'), 'utf8')).toBe('the app’s code');
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('replacing any file of that name') as unknown }));
  });

  it('writes no script when the file it imports can’t be written', async () => {
    saveTo(path.join(dir, 'analysis.py'));
    vi.mocked(rename).mockRejectedValueOnce(new Error('disk full'));
    await expect(saveFile(null, { name: 'analysis.py', kind: 'python', content: '', helper: '' })).rejects.toThrow('Ceteris couldn’t write ceteris_replication.py');
    expect(await readdir(dir)).toEqual([]);
  });

  it.each(['ceteris_replication.py', 'Ceteris_Replication.py', 'ceteris_replication'])('refuses to save the script itself as %s, which its helper would replace', async (name) => {
    saveTo(path.join(dir, name));
    await expect(saveFile(null, { name: 'analysis.py', kind: 'python', content: 'the analysis', helper: '' })).rejects.toThrow('the script needs another name');
    expect(await readdir(dir)).toEqual([]);
  });

  it('suggests only a file name, never a folder the renderer chose', async () => {
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await saveFile(null, { name: '../../Library/LaunchAgents/report.html', kind: 'html', content: '' })).toBeNull();
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'report.html' }));
  });
});
