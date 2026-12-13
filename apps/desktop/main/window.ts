// The window's frame and first paint (SPEC §6), chosen from the platform and the app's mode.
import type { BrowserWindowConstructorOptions } from 'electron';

/** The app's mode, which native menus and dialogs follow instead of the system's. Light is the only one in Phase 1. */
export const MODE = 'light';

// The shell's surface (tokens.css --surface) in each mode: painted before the page loads, so no other colour flashes.
const SURFACE = { light: '#fff' };

export function windowOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  const backgroundColor = SURFACE[MODE];
  // Windows and Linux keep the native frame: the File and View menus live in it there.
  if (platform !== 'darwin') return { backgroundColor };
  // macOS can't colour its own title bar, so the page draws one in its place (tokens.css .title-strip).
  // titleBarOverlay gives the page the native bar's height as CSS env(titlebar-area-height), nothing in full screen.
  return { backgroundColor, titleBarStyle: 'hidden', titleBarOverlay: true };
}
