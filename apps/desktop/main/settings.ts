import { SIDEBAR_WIDTH, projectView, settings, type Settings } from '@ceteris/contracts';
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
  // Per project: one bad view is dropped alone, the others keep theirs.
  projectViews: z
    .record(z.string(), z.unknown())
    .transform((views) => Object.fromEntries(Object.entries(views).flatMap(([key, view]) => {
      const parsed = projectView.safeParse(view);
      return key !== '' && parsed.success ? [[key, parsed.data] as const] : [];
    })))
    .catch(defaults.projectViews),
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
