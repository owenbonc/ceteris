// Exports every board of readme-graphics.html to docs/readme/<id>.png with the machine's own Chrome.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = (/** @type {string} */ path) => new URL(path, import.meta.url);
const { chromium } = createRequire(here('../../apps/desktop/package.json'))('@playwright/test');

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await page.goto(here('readme-graphics.html').href);
  if ((await page.evaluate(() => document.fonts.load('16px "Google Sans Flex"'))).length === 0) throw new Error('Google Sans Flex did not load: run pnpm install first');
  for (const board of await page.locator('.board').all()) {
    const path = fileURLToPath(here(`../readme/${await board.getAttribute('id')}.png`));
    // Byte 25 is a PNG's color type: 6 has transparency, so this screenshot already has its corners, and a second pass would thicken them.
    if ((await board.evaluate((el) => el.matches('.shot'))) && readFileSync(path)[25] === 6) continue;
    await board.screenshot({ path, omitBackground: true });
    console.log(path);
  }
} finally {
  await browser.close();
}
