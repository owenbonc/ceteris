import type { FileFormat, PickedFile } from '@ceteris/contracts';
import { dialog, type BrowserWindow } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const formats: Record<string, FileFormat> = { '.csv': 'csv', '.xlsx': 'xlsx', '.dta': 'dta' };

/** The file dialog for a dataset; its bytes go to the renderer, which hands them to the engine and the project. */
export async function pickDataset(window: BrowserWindow): Promise<PickedFile | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    properties: ['openFile'],
    filters: [{ name: 'Datasets', extensions: ['csv', 'xlsx', 'dta'] }],
  });
  const file = filePaths[0];
  const format = file && formats[path.extname(file).toLowerCase()];
  if (canceled || !file || !format) return null;
  return { name: path.basename(file), format, bytes: await readFile(file) };
}
