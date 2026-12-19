import { SIDEBAR_WIDTH, settings, type Settings } from '@ceteris/contracts';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const defaults: Settings = { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: SIDEBAR_WIDTH.start, projectViews: {} };

// Settings are preferences, never data: each value missing or bad on disk falls back to its default, keeping the rest.
const stored = z.object({
  explanations: settings.shape.explanations.catch(defaults.explanations),
  tipsDone: settings.shape.tipsDone.catch(defaults.tipsDone),
  updateDismissed: settings.shape.updateDismissed.catch(defaults.updateDismissed),
  sidebarWidth: settings.shape.sidebarWidth.catch(defaults.sidebarWidth),
  projectViews: settings.shape.projectViews.catch(defaults.projectViews),
});

export function settingsFile(userData: string) {
  const file = path.join(userData, 'settings.json');
  return {
    /** Defaults when the file is missing or unreadable. */
    async get(): Promise<Settings> {
      try {
        return stored.parse(JSON.parse(await readFile(file, 'utf8')));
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
