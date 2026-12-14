import { settings, type Settings } from '@ceteris/contracts';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const defaults: Settings = { explanations: 'concise', tipsDone: [], updateDismissed: null };

export function settingsFile(userData: string) {
  const file = path.join(userData, 'settings.json');
  return {
    /** Defaults when the file is missing or unreadable: settings are preferences, never data. */
    async get(): Promise<Settings> {
      try {
        return settings.parse(JSON.parse(await readFile(file, 'utf8')));
      } catch {
        return defaults;
      }
    },
    async set(value: Settings): Promise<void> {
      await writeFile(`${file}.tmp`, JSON.stringify(value));
      await rename(`${file}.tmp`, file);
    },
  };
}
