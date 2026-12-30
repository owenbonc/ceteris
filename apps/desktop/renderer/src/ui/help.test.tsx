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

  test('the statuses entry says where Normality can read violated: only where the result rests on it (P2.2)', () => {
    const rule = WHY.find((entry) => entry.id === 'status')?.rule ?? '';
    expect(rule).toMatch(/Normality is violated only where your result rests on it: under fixed effects with classical SEs and under 250 rows\./);
    expect(rule).toMatch(/Otherwise it looks fine on a rejection too: the SEs are robust, the conclusion follows HC3, or there are 250 rows or more and the tests rest on large-sample results\./);
  });

  test('the statuses entry says a rejection consistent with the chosen estimator looks fine (P2.2, P2.3)', () => {
    const rule = WHY.find((entry) => entry.id === 'status')?.rule ?? '';
    expect(rule).toMatch(/When fixed and random effects differ, a fixed effects model’s card looks fine, and so does a 2SLS model’s when OLS and 2SLS differ: that is consistent with the choice\./);
  });

  test('P2-27: what fixed effects can’t estimate, and why no test chooses the estimator, each have an entry', () => {
    const text = (id: string) => Object.values(WHY.find((entry) => entry.id === id) ?? {}).join(' ');
    expect(text('within')).toMatch(/never changes within a unit/);
    expect(text('estimator')).toMatch(/no test changes your choice/);
    expect(text('estimator')).toMatch(/before the lock as a statistic, its degrees of freedom and its p value/);
  });

  test('P2-27: the Hausman and endogeneity entries say what each test gives away before the lock (rule 5)', () => {
    const text = (id: string) => Object.values(WHY.find((entry) => entry.id === id) ?? {}).join(' ');
    expect(text('estimator')).toMatch(/With the standard errors on screen it can give the size of the gap between the two, exactly when it compares one coefficient/);
    expect(text('endogeneity')).toMatch(/With the standard errors on screen it can give the exact size of the gap between the two/);
    for (const id of ['estimator', 'endogeneity']) {
      expect(text(id)).toMatch(/neither estimate and no sign/);
      expect(text(id)).toMatch(/If you have looked at one, that narrows down the other/);
    }
    expect(text('endogeneity')).not.toMatch(/not by how much|give the result away/);
  });

  test('P2-27: what can be an instrument, the first stage, the rule of thumb of 10 and exclusion each have an entry', () => {
    const text = (id: string) => Object.values(WHY.find((entry) => entry.id === id) ?? {}).join(' ');
    expect(text('instruments')).toMatch(/can't be an instrument when it is in the equation, when it is the outcome, is built from it/);
    expect(text('firststage')).toMatch(/first stage .* shows before the lock\. The reduced form .* shows with the result/);
    expect(text('firststage')).toMatch(/The reduced form gives the effect away/);
    expect(text('weak')).toMatch(/F of the instruments of 10 or more counts as strong enough\. Under 10 .* reads violated/);
    expect(text('exclusion')).toMatch(/No test shows that an instrument is valid, so 2SLS\.4 never reads looks fine\..* the best status is reasoned through/);
  });

  test('the standard errors entry offers fixed and random effects a cluster column above the unit (P2-6)', () => {
    const se = WHY.find((entry) => entry.id === 'se');
    expect(se?.rule).toMatch(/fixed and random effects offer those, classical ones, and SEs clustered by a column that never changes within the unit/);
  });

  test('how to use Model says where the estimator and the instruments are chosen (P2.2, P2.3)', () => {
    render(<HowTo />);
    const model = screen.getByRole('row', { name: /Drag variables into the equation/ }).textContent;
    expect(model).toMatch(/On a panel, choose the estimator first/);
    expect(model).toMatch(/give a regressor instruments from its details card/);
  });

  test('the keyboard list names Search’s key, the tray’s arrow keys, moving a sidebar section and opening a menu from the keyboard', () => {
    render(<HowTo />);
    const rows = [...document.querySelectorAll('.key-row')].map((row) => [[...row.querySelectorAll('kbd')].map((k) => k.textContent).join('+'), row.querySelector('dd')?.textContent]);
    expect(rows).toEqual(
      expect.arrayContaining([
        [expect.stringMatching(/^(⌘|Ctrl)\+K$/), expect.stringMatching(/Search/)],
        ['Alt', 'Move the focused sidebar section, with ↑ or ↓'],
        ['←+→+↑+↓', 'Move between the variables in Model’s tray'],
        ['Shift+F10', expect.stringMatching(/menu/)],
      ]),
    );
  });
});
