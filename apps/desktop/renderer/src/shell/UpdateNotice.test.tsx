// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const release = { version: '0.2.0', url: 'https://github.com/owenbonc/ceteris/releases/tag/v0.2.0' };
let calls: [string, unknown][];

/** A fresh module per test, since the check runs once per launch; main answers the check with update. */
async function mount(update: unknown, dismissed: string | null = null) {
  vi.stubGlobal('ceteris', {
    invoke: (channel: string, input: unknown) => {
      calls.push([channel, input]);
      if (channel === 'app:checkUpdate') return update instanceof Error ? Promise.reject(update) : Promise.resolve(update);
      if (channel === 'settings:get') return Promise.resolve({ explanations: 'concise', tipsDone: [], updateDismissed: dismissed, sidebarWidth: 272, projectViews: {} });
      return Promise.resolve(channel === 'sidebar:get' ? { first: 'groups', sort: 'recent' } : []);
    },
    on: () => () => undefined,
  });
  const { UpdateNotice, UpdateLine } = await import('./UpdateNotice');
  render(
    <>
      <UpdateNotice />
      <div data-testid="about">
        <UpdateLine />
      </div>
    </>,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

beforeEach(() => {
  vi.resetModules();
  calls = [];
});
afterEach(cleanup);

test('a newer release shows one quiet notice whose link asks main to open the page the check answered', async () => {
  await mount(release);
  expect(screen.queryByRole('status')?.textContent).toContain('Ceteris 0.2.0 is available');
  const open = screen.queryAllByRole('button', { name: 'See what’s new' })[0];
  expect(open).toBeDefined();
  fireEvent.click(open as HTMLElement);
  expect(calls.filter(([channel]) => channel === 'app:openUpdate')).toEqual([['app:openUpdate', { url: release.url }]]);
  expect(calls.filter(([channel]) => channel === 'app:checkUpdate')).toHaveLength(1);
});

test('Dismiss hides it and keeps the version in settings; About still names the release', async () => {
  await mount(release);
  const dismiss = screen.queryByRole('button', { name: 'Dismiss' });
  expect(dismiss).not.toBeNull();
  fireEvent.click(dismiss as HTMLElement);
  await act(() => Promise.resolve());
  expect(screen.queryByRole('status')).toBeNull();
  expect(calls).toContainEqual(['settings:set', { explanations: 'concise', tipsDone: [], updateDismissed: '0.2.0', sidebarWidth: 272, projectViews: {} }]);
  expect(screen.getByTestId('about').textContent).toContain('Ceteris 0.2.0 is available');
});

test('a dismissed release shows no notice, only About’s line', async () => {
  await mount(release, '0.2.0');
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByTestId('about').textContent).toContain('Ceteris 0.2.0 is available');
});

test('a release newer than the one dismissed shows again', async () => {
  await mount({ ...release, version: '0.3.0' }, '0.2.0');
  expect(screen.queryByRole('status')?.textContent).toContain('Ceteris 0.3.0 is available');
});

test.each([
  ['no newer release', null],
  ['a failed check', new Error('offline')],
])('%s shows nothing anywhere', async (_, update) => {
  await mount(update);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByTestId('about').textContent).toBe('');
});
