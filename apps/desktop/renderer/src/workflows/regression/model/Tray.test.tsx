// @vitest-environment jsdom
// The tray's variables as one Tab stop (section 10). jsdom lays nothing out, so each test says how the rows wrap.
import { DndContext } from '@dnd-kit/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TipProvider } from '../../../ui/buttons';
import { PlaceContext } from '../../../ui/place';
import { Tray, type Section, type TrayItem } from './Tray';

const item = (name: string, section: Section): TrayItem => ({ key: `c:${name}`, name, section, terms: [name], ref: { column: name } });
const ITEMS = [item('wage', 'numeric'), item('female', 'binary'), item('educ', 'numeric'), item('exper', 'numeric'), item('married', 'binary'), item('tenure', 'numeric')];
// Drawn as Numeric: wage educ / exper tenure, Binary: female married.
const ROWS: Record<string, [left: number, right: number, row: number]> = { wage: [0, 50, 0], educ: [60, 200, 0], exper: [0, 80, 1], tenure: [90, 120, 1], female: [0, 100, 2], married: [110, 300, 2] };

let take: (name: string) => void;
const added: string[] = [];
let places = 0;
let place = '';

/** keeps: Enter leaves the variable where it is, as while the engine judges an instrument. */
function Harness({ from, keeps = false }: { from: TrayItem[]; keeps?: boolean }) {
  const [items, setItems] = useState(from);
  const search = useRef<HTMLInputElement>(null);
  take = (name) => { setItems((now) => now.filter((i) => i.name !== name)); };
  const nothing = () => undefined;
  return (
    <Tray
      items={items}
      target="the equation"
      refused={[]}
      search={search}
      onAdd={({ name }) => {
        added.push(name);
        if (!keeps) take(name);
      }}
      onBuild={nothing}
      details={{ open: nothing, hover: nothing, press: nothing, leave: nothing }}
    />
  );
}
const show = (from = ITEMS, keeps = false) =>
  render(
    <TipProvider>
      <PlaceContext value={place}>
        <DndContext>
          <Harness from={from} keeps={keeps} />
        </DndContext>
        <button type="button">Estimate</button>
      </PlaceContext>
    </TipProvider>,
  );

beforeEach(() => {
  place = `project/tray-${String(places++)}`;
  added.length = 0;
  vi.stubGlobal('ceteris', { invoke: () => new Promise(() => undefined), on: () => () => undefined });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [left, right, row] = ROWS[this.getAttribute('title') ?? ''] ?? [0, 0, 0];
    return new DOMRect(left, row * 30, right - left, 24);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const chip = (name: string) => screen.getByRole('button', { name: `${name}. Enter adds it to the equation` });
const search = () => screen.getByRole('searchbox');
/** What has focus: a variable by its name, any other control by its first words. */
const at = () => document.activeElement?.getAttribute('title') ?? document.activeElement?.getAttribute('aria-label')?.split('.')[0] ?? document.activeElement?.textContent;
const focus = (el: HTMLElement) => { act(() => { el.focus(); }); };

test('Tab goes from the section heads to one variable, +, search and Estimate, and comes back to the variable last focused', async () => {
  show();
  const seen: (string | null | undefined)[] = [];
  for (let i = 0; i < 7; i++) {
    await userEvent.tab();
    seen.push(at());
  }
  expect(seen).toEqual(['Numeric4', 'wage', 'Binary2', 'Built0', 'Build a new variable', 'Search variables', 'Estimate']);
  focus(chip('married'));
  focus(screen.getByRole('button', { name: 'Estimate' }));
  for (const to of ['Search variables', 'Build a new variable', 'Built0', 'married', 'Binary2', 'Numeric4']) {
    await userEvent.tab({ shift: true });
    expect(at()).toBe(to);
  }
});

test('the arrow keys go along the reading order and to the nearest variable in the row above or below, Home and End to the ends', async () => {
  show();
  focus(chip('wage'));
  const go = async (key: string) => {
    await userEvent.keyboard(`{${key}}`);
    return at();
  };
  for (const [key, to] of [
    ['ArrowLeft', 'wage'],
    ['ArrowUp', 'wage'],
    ['ArrowRight', 'educ'],
    ['ArrowRight', 'exper'],
    ['ArrowRight', 'tenure'],
    ['ArrowRight', 'female'],
    ['ArrowLeft', 'tenure'],
    ['ArrowUp', 'educ'],
    ['ArrowDown', 'tenure'],
    ['ArrowDown', 'female'],
    ['ArrowDown', 'female'],
    ['End', 'married'],
    ['ArrowRight', 'married'],
    ['ArrowUp', 'tenure'],
    ['Home', 'wage'],
    ['ArrowDown', 'exper'],
  ] as const)
    expect([key, await go(key)]).toEqual([key, to]);
  // The system's own keys stay its own.
  expect(fireEvent.keyDown(chip('exper'), { key: 'ArrowRight', metaKey: true })).toBe(true);
  expect(at()).toBe('exper');
});

test('a folded section’s variables are passed over, and it opens again with the one last focused still the stop', async () => {
  show();
  focus(chip('educ'));
  const head = screen.getByRole('button', { name: /^Numeric/ });
  await userEvent.click(head);
  await userEvent.tab();
  await userEvent.tab();
  expect(at()).toBe('female');
  await userEvent.keyboard('{Home}{ArrowLeft}{ArrowUp}');
  expect(at()).toBe('female');
  focus(chip('married'));
  await userEvent.click(head);
  focus(head);
  await userEvent.tab();
  await userEvent.tab();
  expect(at()).toBe('married');
});

test('a variable Enter takes out hands focus to the next one, the last to the one before, and the only one to search', async () => {
  show();
  focus(chip('tenure'));
  for (const to of ['female', 'married', 'exper', 'educ', 'wage', 'Search variables']) {
    await userEvent.keyboard('{Enter}');
    expect(at()).toBe(to);
  }
  expect(added).toEqual(['tenure', 'female', 'married', 'exper', 'educ', 'wage']);
});

test('Enter held down adds one variable', () => {
  show();
  focus(chip('wage'));
  fireEvent.keyDown(chip('wage'), { key: 'Enter' });
  expect(at()).toBe('educ');
  for (let i = 0; i < 3; i++) expect(fireEvent.keyDown(chip('educ'), { key: 'Enter', repeat: true })).toBe(false);
  expect(added).toEqual(['wage']);
});

test('a variable that leaves without focus moves only the stop: focus stays where the user is', async () => {
  show();
  focus(chip('exper'));
  focus(chip('educ'));
  act(() => { take('exper'); });
  expect(at()).toBe('educ');
  focus(screen.getByRole('button', { name: 'Estimate' }));
  act(() => { take('educ'); });
  expect(at()).toBe('Estimate');
  focus(chip('tenure'));
  act(() => { chip('tenure').blur(); });
  act(() => { take('tenure'); });
  expect(document.activeElement).toBe(document.body);
  focus(screen.getByRole('button', { name: /^Numeric/ }));
  await userEvent.tab();
  await userEvent.tab();
  expect(at()).toBe('female');
});

test('one that leaves later, once the engine has judged it, hands focus on too, also while another window has the keyboard', () => {
  show(ITEMS, true);
  focus(chip('educ'));
  fireEvent.keyDown(chip('educ'), { key: 'Enter' });
  expect(at()).toBe('educ');
  // The window's own blur leaves the element active.
  fireEvent.blur(chip('educ'));
  act(() => { take('educ'); });
  expect(at()).toBe('exper');
});

test('search adds its top match from the field, which keeps focus, and the stop goes on from the variable it took', async () => {
  show();
  focus(chip('exper'));
  focus(search());
  await userEvent.keyboard('exp{Enter}');
  expect(added).toEqual(['exper']);
  expect(document.activeElement).toBe(search());
  await userEvent.tab({ shift: true });
  await userEvent.tab({ shift: true });
  await userEvent.tab({ shift: true });
  await userEvent.tab({ shift: true });
  expect(at()).toBe('tenure');
});

test('coming back to the step keeps the folds and the stop', () => {
  const { unmount } = show();
  focus(chip('married'));
  fireEvent.click(screen.getByRole('button', { name: /^Numeric/ }));
  unmount();
  show();
  expect(screen.queryByRole('button', { name: /^wage/ })).toBeNull();
  expect([chip('female').tabIndex, chip('married').tabIndex]).toEqual([-1, 0]);
});

test.each([[ITEMS, 'Numeric4'], [[], 'Built0']])('the arrow keys do nothing on the tray’s other controls (%#)', async (from, head) => {
  show(from);
  await userEvent.tab();
  await userEvent.keyboard('{ArrowRight}{ArrowDown}{End}');
  expect(at()).toBe(head);
});
