import { DEFAULT_SETTINGS, projectView, settings, type Settings } from '@ceteris/contracts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { serial, writeAtomic } from './projects/files';

// Settings are preferences, never data: each value missing or bad on disk falls back to its default, keeping the rest.
const stored = z.object({
  explanations: settings.shape.explanations.catch(DEFAULT_SETTINGS.explanations),
  tipsDone: settings.shape.tipsDone.catch(DEFAULT_SETTINGS.tipsDone),
  updateDismissed: settings.shape.updateDismissed.catch(DEFAULT_SETTINGS.updateDismissed),
  sidebarWidth: settings.shape.sidebarWidth.catch(DEFAULT_SETTINGS.sidebarWidth),
  // Per project: one bad view is dropped alone, the others keep theirs.
  projectViews: z
    .record(z.string(), z.unknown())
    .transform((views) => Object.fromEntries(Object.entries(views).flatMap(([key, view]) => {
      const parsed = projectView.safeParse(view);
      return key !== '' && parsed.success ? [[key, parsed.data] as const] : [];
    })))
    .catch(DEFAULT_SETTINGS.projectViews),
  autofill: settings.shape.autofill.catch(DEFAULT_SETTINGS.autofill),
  model: settings.shape.model.catch(DEFAULT_SETTINGS.model),
});

export function settingsFile(userData: string) {
  const file = path.join(userData, 'settings.json');
  return {
    /** Defaults when the file is missing or unreadable; after every write asked for before it, so it reads what they saved. */
    get: (): Promise<Settings> =>
      serial(file, async () => {
        try {
          return stored.parse(JSON.parse(await readFile(file, 'utf8')));
        } catch {
          return DEFAULT_SETTINGS;
        }
      }),
    set: (value: Settings): Promise<void> => serial(file, () => writeAtomic(file, JSON.stringify(value))),
  };
}
