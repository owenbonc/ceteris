import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { settingsFile } from './settings';
import type { Settings } from '@ceteris/contracts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-settings-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const defaults: Settings = { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {}, autofill: false, model: 'claude-sonnet-5-6' };
const write = (value: unknown) => writeFile(path.join(dir, 'settings.json'), JSON.stringify(value));

test('a value missing from the file takes its default and the rest keep theirs', async () => {
  await write({ explanations: 'detailed', tipsDone: ['press-plus'] });
  expect(await settingsFile(dir).get()).toEqual({ ...defaults, explanations: 'detailed', tipsDone: ['press-plus'] });
});

test('a bad stored width or the only view falls back to its default, never read unparsed', async () => {
  const views = { p: { open: ['datasets'], last: { t: 'check' } } };
  for (const width of [80, 9000, 300.5, '300', null]) {
    await write({ ...defaults, explanations: 'detailed', sidebarWidth: width, projectViews: views });
    expect(await settingsFile(dir).get()).toEqual({ ...defaults, explanations: 'detailed', projectViews: views });
  }
  await write({ ...defaults, sidebarWidth: 330, projectViews: { p: { open: 'all', last: {} } } });
  expect(await settingsFile(dir).get()).toEqual({ ...defaults, sidebarWidth: 330 });
});

test('AI autofill is off until it is turned on, and a model the app doesn’t offer falls back to Sonnet 5.6', async () => {
  await write({ ...defaults, autofill: 'yes', model: 'claude-2' });
  expect(await settingsFile(dir).get()).toEqual(defaults);
  await write({ ...defaults, autofill: true, model: 'claude-haiku-5-5' });
  expect(await settingsFile(dir).get()).toEqual({ ...defaults, autofill: true, model: 'claude-haiku-5-5' });
});

test('one bad project view is dropped alone and every other project keeps its view', async () => {
  const good = { open: ['estimands', 't'], last: { t: 'model' } };
  await write({ ...defaults, projectViews: { a: good, p: { open: [], last: { t: 'nowhere' } }, q: 'folded', b: good } });
  expect((await settingsFile(dir).get()).projectViews).toEqual({ a: good, b: good });
});

test('a file that is not JSON gives every default, and what set writes, get reads back', async () => {
  await writeFile(path.join(dir, 'settings.json'), '{ not json');
  expect(await settingsFile(dir).get()).toEqual(defaults);
  const saved: Settings = { ...defaults, sidebarWidth: 380, projectViews: { p: { open: ['estimands', 't'], last: { t: 'model' } } } };
  await settingsFile(dir).set(saved);
  expect(await settingsFile(dir).get()).toEqual(saved);
});

test('a read asked for while a write is still under way answers what that write saves', async () => {
  const file = settingsFile(dir);
  await file.set(defaults);
  const saved: Settings = { ...defaults, explanations: 'detailed' };
  const writing = file.set(saved);
  expect(await file.get()).toEqual(saved);
  await writing;
});
