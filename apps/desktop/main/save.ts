import type { ChannelInput } from '@ceteris/contracts';
import { dialog, type BrowserWindow } from 'electron';
import path from 'node:path';
import { HELPER, withExtension, writeExport } from './projects/files';

const FILTERS = { html: { name: 'Web page', extension: 'html' }, python: { name: 'Python script', extension: 'py' }, stata: { name: 'Stata do-file', extension: 'do' } };

const BESIDE = {
  title: `Save Python script, with ${HELPER} beside it, replacing any file of that name`,
  message: `Ceteris also saves ${HELPER}, its own code that the script runs on, in the same folder, replacing any file of that name.`,
};

export async function saveFile(window: BrowserWindow | null, input: ChannelInput<'file:save'>): Promise<string | null> {
  const filter = FILTERS[input.kind];
  const options = { ...(input.kind === 'python' && BESIDE), defaultPath: path.basename(input.name), filters: [{ name: filter.name, extensions: [filter.extension] }] };
  const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return null;
  const file = withExtension(filePath, filter.extension);
  if (input.kind === 'python') {
    // macOS and Windows take names that differ only in case for one file.
    if (path.basename(file).toLowerCase() === HELPER) throw new Error(`Ceteris saves its own code as ${HELPER} beside the script, so the script needs another name.`);
    await writeExport(path.join(path.dirname(file), HELPER), input.helper);
  }
  await writeExport(file, input.content);
  return file;
}
