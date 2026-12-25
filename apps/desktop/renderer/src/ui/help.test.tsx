// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { About, HowTo, NOTICES, WHY } from './help';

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
    render(<About version="0.1.0" engine={null} update={null} />);
    const open = screen.queryByRole('button', { name: 'Read the full licence texts' });
    expect(open).not.toBeNull();
    if (open) await userEvent.click(open);
    expect(await screen.findByText(/MIT License/)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Third-party notices' })).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/THIRD-PARTY-NOTICES.txt');
  });

  test('tries again on reopening after a failed read, instead of keeping the failure', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('no file')).mockResolvedValue(new Response('react 19.3.1\n\nMIT License'));
    vi.stubGlobal('fetch', fetch);
    render(<About version="0.1.0" engine={null} update={null} />);
    await userEvent.click(screen.getByRole('button', { name: 'Read the full licence texts' }));
    expect(await screen.findByText(/Couldn’t read the licence texts/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.click(screen.getByRole('button', { name: 'Read the full licence texts' }));
    expect(await screen.findByText(/MIT License/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('announces that the texts are loading, then lets the keyboard scroll them', async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    render(<About version="0.1.0" engine={null} update={null} />);
    await userEvent.click(screen.getByRole('button', { name: 'Read the full licence texts' }));
    expect(screen.getByRole('status', { name: 'Loading the licence texts' }).getAttribute('aria-busy')).toBe('true');
    answer(new Response('react 19.3.1\n\nMIT License'));
    const texts = await screen.findByRole('region', { name: 'Licence texts' });
    expect(texts.tabIndex).toBe(0);
    expect(texts.textContent).toMatch(/MIT License/);
  });

  test('says where Chromium’s notices are', () => {
    render(<About version="0.1.0" engine={null} update={null} />);
    expect(screen.queryByText(/LICENSES\.chromium\.html/)).not.toBeNull();
  });
});

describe('Help', () => {
  test('the standard errors entry says what cluster-robust SEs are and when the app shows them', () => {
    const se = WHY.find((entry) => entry.id === 'se');
    const text = `${se?.rule ?? ''} ${se?.why ?? ''} ${se?.means ?? ''}`;
    expect(text).toMatch(/cluster-robust/i);
    expect(text).toMatch(/group/);
    expect(text).toMatch(/MLR\.2/);
    expect(text).toMatch(/panel every model starts with SEs clustered by the unit/);
    expect(text).toMatch(/under about 40/);
  });

  test('P2-27: what fixed effects can’t estimate, and why no test chooses the estimator, each have an entry', () => {
    const text = (id: string) => Object.values(WHY.find((entry) => entry.id === id) ?? {}).join(' ');
    expect(text('within')).toMatch(/never changes within a unit/);
    expect(text('estimator')).toMatch(/no test changes your choice/);
    expect(text('estimator')).toMatch(/before the lock as a statistic, its degrees of freedom and its p value/);
  });

  test('the keyboard list names Search’s key, moving a sidebar section and opening a menu from the keyboard', () => {
    render(<HowTo />);
    const rows = [...document.querySelectorAll('.key-row')].map((row) => [[...row.querySelectorAll('kbd')].map((k) => k.textContent).join('+'), row.querySelector('dd')?.textContent]);
    expect(rows).toEqual(
      expect.arrayContaining([
        [expect.stringMatching(/^(⌘|Ctrl)\+K$/), expect.stringMatching(/Search/)],
        ['Alt', 'Move the focused sidebar section, with ↑ or ↓'],
        ['Shift+F10', expect.stringMatching(/menu/)],
      ]),
    );
  });
});
