import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { settingsFile } from './settings';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-settings-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('a settings file from before the update notice keeps its values, with no release dismissed', async () => {
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ explanations: 'detailed', tipsDone: ['press-plus'] }));
  expect(await settingsFile(dir).get()).toEqual({ explanations: 'detailed', tipsDone: ['press-plus'], updateDismissed: null });
});
