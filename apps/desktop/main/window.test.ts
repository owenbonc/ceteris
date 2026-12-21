import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MODE, bringForward, showWindow, windowOptions } from './window';

const tokens = readFileSync(path.join(import.meta.dirname, '../renderer/src/ui/tokens.css'), 'utf8');
/** A declaration's value inside :root. */
const declared = (property: string) => new RegExp(`:root \\{[^}]*?\\s${property}: ([^;]+);`).exec(tokens)?.[1];

test('on macOS the page draws the title bar: the native one is hidden and the traffic lights stay where macOS puts them', () => {
  const options = windowOptions('darwin');
  expect(options.titleBarStyle).toBe('hidden');
  expect(options).not.toHaveProperty('trafficLightPosition');
  // The page reads the native title bar's height from the window controls overlay, which is empty in full screen.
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
  expect(windowOptions(platform).backgroundColor).toBe(declared('--surface'));
  expect(declared('color-scheme')).toBe(MODE);
});

/** A window that records each call that would show it, raise it or give it the keyboard. */
function recorded(minimized = false) {
  const calls: string[] = [];
  const call = (name: string) => () => {
    calls.push(name);
  };
  return { calls, show: call('show'), showInactive: call('showInactive'), focus: call('focus'), restore: call('restore'), isMinimized: () => minimized };
}

test.each(['darwin', 'linux', 'win32'] as const)('by default on %s the window shows in front, and a second launch restores and focuses it', (platform) => {
  const window = recorded(true);
  showWindow(window, false, platform);
  bringForward(window, false);
  expect(window.calls).toEqual(['show', 'restore', 'focus']);
});

test('under the inactive hook on macOS the window is never shown, raised or focused, so a test run leaves the screen and the keyboard alone', () => {
  const window = recorded(true);
  showWindow(window, true, 'darwin');
  bringForward(window, true);
  expect(window.calls).toEqual([]);
});

test.each(['linux', 'win32'] as const)('under the inactive hook on %s the window shows without taking the keyboard, and is never raised or focused', (platform) => {
  const window = recorded(true);
  showWindow(window, true, platform);
  bringForward(window, true);
  expect(window.calls).toEqual(['showInactive']);
});
