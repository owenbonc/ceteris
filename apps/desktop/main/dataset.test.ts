import { BrowserWindow } from 'electron';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { pickDataset } from './dataset';

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog, BrowserWindow: vi.fn() }));

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

const window = new BrowserWindow();
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-dataset-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

it.each([
  ['wage.csv', 'csv'],
  ['wage.xlsx', 'xlsx'],
  ['WAGE.XLS', 'xls'],
  ['wage.dta', 'dta'],
] as const)('offers every format and reads %s as %s', async (name, format) => {
  const file = path.join(dir, name);
  await writeFile(file, 'bytes');
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
  expect(await pickDataset(window)).toEqual({ name, format, bytes: Buffer.from('bytes') });
  expect(dialog.showOpenDialog).toHaveBeenLastCalledWith(window, expect.objectContaining({ filters: [{ name: 'Datasets', extensions: ['csv', 'xlsx', 'xls', 'dta'] }] }));
});

it('reads nothing for a file of another kind', async () => {
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(dir, 'notes.pdf')] });
  expect(await pickDataset(window)).toBeNull();
});

it.each([
  ['ENOENT', 'it was moved or deleted'],
  ['EPERM', 'Ceteris isn’t allowed to read it'],
  ['EBUSY', 'another program has it open'],
  ['ERR_FS_FILE_TOO_LARGE', 'it is too large. Try a file with fewer rows or columns'],
])('names a file it can’t read and says why in plain words, on %s (5.11)', async (code, why) => {
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(dir, 'wage.csv')] });
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error(`${code}: some system words '${dir}'`), { code }));
  await expect(pickDataset(window)).rejects.toThrow(new Error(`Ceteris couldn’t read wage.csv: ${why}`));
});
