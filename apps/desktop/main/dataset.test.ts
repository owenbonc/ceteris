import { BrowserWindow } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { pickDataset } from './dataset';

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog, BrowserWindow: vi.fn() }));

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
