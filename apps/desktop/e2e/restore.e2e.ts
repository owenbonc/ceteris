import { createProject } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
let dir: string;
let ceteris: ElectronApplication;
let page: Page;

// Three working copies a crash left behind, as main finds them on launch.
test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-restore-'));
  const userData = path.join(dir, 'user-data');
  const names = ['Returns to education', 'House prices', 'Class size and test scores'];
  for (const [i, name] of names.entries()) {
    const copy = path.join(userData, 'working', `p${String(i)}`);
    await mkdir(copy, { recursive: true });
    await writeFile(path.join(copy, 'recipe.json'), JSON.stringify(createProject({ id: `p${String(i)}`, name, track: 'question-first', now: '2026-12-13T14:31:00.000Z' })));
  }
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await launch(userData));
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

const rect = async (selector: string) => {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} isn’t laid out.`);
  return box;
};

test('restore cards sit low, under the composer, which keeps the focus and stays put as they go', async () => {
  await expect(page.getByRole('textbox', { name: /Research question/ })).toBeFocused();
  for (const [width, height] of [
    [1512, 945],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(3);
    const under = await rect('.under');
    const cards = await rect('.restore');
    const first = await rect('.restore .notice');
    expect(first.y).toBeGreaterThan(Math.max(under.y + under.height, height / 2));
    expect(cards.y).toBeGreaterThanOrEqual(under.y + under.height);
    expect(cards.y + cards.height).toBeGreaterThan(height - 64);
    await page.screenshot({ path: path.join(shots, `start-restore-3-${String(width)}.png`) });
  }
  const box = await rect('.box');
  await page.getByRole('button', { name: 'Not now' }).first().click();
  await page.getByRole('button', { name: 'Not now' }).first().click();
  await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(1);
  expect(await rect('.box')).toEqual(box);
  for (const [width, height] of [
    [1280, 800],
    [1512, 945],
  ] as const) {
    await page.setViewportSize({ width, height });
    const card = await rect('.restore .notice');
    expect(card.y).toBeGreaterThan(height / 2);
    expect(card.y + card.height).toBeGreaterThan(height - 64);
    await page.screenshot({ path: path.join(shots, `start-restore-1-${String(width)}.png`) });
  }
});
