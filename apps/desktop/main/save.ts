import type { ChannelInput } from '@ceteris/contracts';
import { dialog, type BrowserWindow } from 'electron';
import path from 'node:path';
import { withExtension, writeAtomic } from './projects/files';

const FILTERS = { html: { name: 'Web page', extension: 'html' }, python: { name: 'Python script', extension: 'py' }, stata: { name: 'Stata do-file', extension: 'do' } };

export async function saveFile(window: BrowserWindow | null, { name, kind, content }: ChannelInput<'file:save'>): Promise<string | null> {
  const filter = FILTERS[kind];
  const options = { defaultPath: path.basename(name), filters: [{ name: filter.name, extensions: [filter.extension] }] };
  const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return null;
  const file = withExtension(filePath, filter.extension);
  await writeAtomic(file, content);
  return file;
}
