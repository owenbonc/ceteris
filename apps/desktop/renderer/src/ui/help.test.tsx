// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { About, NOTICES } from './help';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Help › Licences', () => {
  test('names every package the build ships in its table', () => {
    // verify.sh builds before it tests, as the bridge's tests need the fetched Pyodide too.
    const file = path.resolve(import.meta.dirname, '../../../out/web/THIRD-PARTY-NOTICES.txt');
    expect(existsSync(file), 'out/web/THIRD-PARTY-NOTICES.txt: run pnpm build first').toBe(true);
    const shipped = [...readFileSync(file, 'utf8').matchAll(/^={80}\n(\S+).*\n={80}$/gm)].map(([, name]) => name ?? '');
    expect(shipped).toEqual(expect.arrayContaining(['electron', 'react', 'pyodide', 'python', 'statsmodels', 'wooldridge']));
    const named = new Set(NOTICES.flatMap((row) => row.packages));
    expect(shipped.filter((name) => !named.has(name))).toEqual([]);
  });

  test('shows the full licence texts in the app, read from the app’s own origin', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('react 19.3.1\n\nMIT License')));
    vi.stubGlobal('fetch', fetch);
    render(<About version="0.1.0" engine={null} />);
    const open = screen.queryByRole('button', { name: 'Read the full licence texts' });
    expect(open).not.toBeNull();
    if (open) await userEvent.click(open);
    expect(await screen.findByText(/MIT License/)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Third-party notices' })).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/THIRD-PARTY-NOTICES.txt');
  });

  test('says where Chromium’s notices are', () => {
    render(<About version="0.1.0" engine={null} />);
    expect(screen.queryByText(/LICENSES\.chromium\.html/)).not.toBeNull();
  });
});
