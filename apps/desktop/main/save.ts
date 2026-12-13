import type { ChannelInput } from '@ceteris/contracts';
import { dialog, type BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';

const FILTERS = { html: { name: 'Web page', extensions: ['html'] }, python: { name: 'Python script', extensions: ['py'] } };

/** The save dialog for a report or the Python script; writes the file and answers its path, or null when cancelled. */
export async function saveFile(window: BrowserWindow | null, { name, kind, content }: ChannelInput<'file:save'>): Promise<string | null> {
  const options = { defaultPath: name, filters: [FILTERS[kind]] };
  const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return null;
  await writeFile(filePath, content, 'utf8');
  return filePath;
}
