import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MODE, windowOptions } from './window';

const css = (file: string) => readFileSync(path.join(import.meta.dirname, '../renderer/src', file), 'utf8');
/** A declaration's value inside the first rule for selector. */
const declared = (sheet: string, selector: string, property: string) => new RegExp(`${selector} \\{[^}]*?\\s${property}: ([^;]+);`).exec(sheet)?.[1];
const strip = Number.parseInt(declared(css('shell/shell.css'), '\\.top', 'height') ?? '', 10);
// The close, minimise and zoom buttons' own height, as the built app measures it on macOS 26 and later.
const LIGHTS = 14;

test('on macOS the app’s surface runs to the top edge, with the traffic lights centred in the top strip’s height', () => {
  const options = windowOptions('darwin');
  expect(options.titleBarStyle).toBe('hiddenInset');
  expect(strip).toBe(56);
  expect((options.trafficLightPosition?.y ?? Number.NaN) + LIGHTS / 2).toBe(strip / 2);
  expect(options.trafficLightPosition?.x).toBe(options.trafficLightPosition?.y);
  // The renderer reads the lights' area from the window controls overlay, which is empty in full screen.
  expect(options.titleBarOverlay).toBe(true);
});

test.each(['win32', 'linux'] as const)('%s keeps its native frame, which holds the File and View menus', (platform) => {
  const options = windowOptions(platform);
  expect(options).not.toHaveProperty('titleBarStyle');
  expect(options).not.toHaveProperty('trafficLightPosition');
  expect(options).not.toHaveProperty('titleBarOverlay');
  expect(options).not.toHaveProperty('frame');
});

test.each(['darwin', 'win32', 'linux'] as const)('on %s the window is painted the shell’s surface colour before the page loads, in the app’s mode', (platform) => {
  const tokens = css('ui/tokens.css');
  expect(windowOptions(platform).backgroundColor).toBe(declared(tokens, ':root', '--surface'));
  expect(declared(tokens, ':root', 'color-scheme')).toBe(MODE);
});
