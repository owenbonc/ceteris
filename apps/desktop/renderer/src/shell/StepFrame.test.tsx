// @vitest-environment jsdom
// The step's top bar (4.1): the step's name first, then where it is, with no stage word.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Dataset, Project, Thread } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({ session: null as { project: Project; log: []; path: null; warnings: string[] } | null }));

vi.mock('../state', () => ({
  useSession: () => store.session,
  useSettings: () => ({ explanations: 'concise', tipsDone: [] }),
  onProjectClosed: () => undefined,
  actions: {},
}));
vi.mock('./steps', () => ({
  DATASET_STEPS: { data: () => null, clean: () => null, summary: () => null },
  ESTIMAND_STEPS: { estimand: () => null, model: () => null, check: () => null, result: () => null, robustness: () => null, report: () => null },
}));

const { TipProvider } = await import('../ui/buttons');
const { StepFrame } = await import('./StepFrame');

const hash = 'a'.repeat(64);
const dataset: Dataset = { meta: { name: 'wage1.csv', format: 'sample', rows: 526, hash, reading: READING, columns: [] }, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null };
const LONG = 'Among full-time workers in the 1976 Current Population Survey, how much does one more year of schooling raise hourly wages once experience, tenure and region are held fixed?';
const thread = (text: string): Thread => ({
  id: 't1',
  dataset: hash,
  estimand: { text, outcome: null, focus: null, unit: null, reading: null, expected: null },
  smallSample: false,
  lockedRunId: null,
  reached: ['estimand', 'model', 'check', 'result', 'robustness', 'report'],
  lockLog: [],
  cards: [],
  robustness: {},
  released: [],
});

function show(route: Parameters<typeof StepFrame>[0]['route'], question = 'Does education raise wages?') {
  store.session = { project: { ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T00:00:00.000Z' }), datasets: [dataset], threads: [thread(question)] }, log: [], path: null, warnings: [] };
  render(
    <TipProvider>
      <StepFrame route={route} />
    </TipProvider>,
  );
  return screen.getByRole('banner');
}
/** The bar's words in reading order, the coin left out. */
const words = (bar: HTMLElement) => [...bar.querySelectorAll('h1, .crumb')].map((part) => part.textContent);

afterEach(cleanup);

test('a dataset’s step names the step first, in the heading, then its place', () => {
  const bar = show({ screen: 'dataset', dataset: hash, step: 'summary' });
  expect(words(bar)).toEqual(['Summary', 'Datasets · WAGE1']);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Summary');
});

test.each(['model', 'check', 'result', 'robustness', 'report'] as const)('an estimand’s %s step names the step, then the question, with no stage word', (step) => {
  const bar = show({ screen: 'estimand', threadId: 't1', step });
  expect(words(bar)).toEqual([screen.getByRole('heading', { level: 1 }).textContent, 'Does education raise wages?']);
  expect(bar.textContent).not.toMatch(/Specify|Conclude|Estimands|·/);
});

test('the Estimand page’s bar shows the question alone, with no bold title', () => {
  const bar = show({ screen: 'estimand', threadId: 't1', step: 'estimand' });
  expect(words(bar)).toEqual(['Does education raise wages?']);
  expect(screen.queryByRole('heading')).toBeNull();
});

test('an estimand whose question isn’t written yet shows no place', () => {
  const bar = show({ screen: 'estimand', threadId: 't1', step: 'estimand' }, '');
  expect(words(bar)).toEqual([]);
});

test('a long question keeps its full text for screen readers and may shrink, while the step’s name never does', () => {
  const bar = show({ screen: 'estimand', threadId: 't1', step: 'check' }, LONG);
  expect(screen.getByText(LONG).className).toContain('nm');
  expect(words(bar)).toEqual(['Check', LONG]);
  expect(screen.getByRole('heading', { level: 1 }).className).not.toContain('nm');
});

test('a long question’s full text is reachable from the keyboard: Tab lands on it and its tooltip shows the whole', async () => {
  show({ screen: 'estimand', threadId: 't1', step: 'check' }, LONG);
  const user = userEvent.setup();
  // Back from the step, which takes focus as it opens: past the coin, onto the question.
  await user.tab({ shift: true });
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(document.querySelector('.crumb'));
  await waitFor(() => { expect(document.querySelector('.tip')?.textContent).toBe(LONG); });
});

test('a step takes the focus its press dropped, under its name, and leaves focus that is somewhere', () => {
  show({ screen: 'estimand', threadId: 't1', step: 'check' });
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Check' }));
  cleanup();
  const elsewhere = document.body.appendChild(document.createElement('button'));
  elsewhere.focus();
  show({ screen: 'estimand', threadId: 't1', step: 'result' });
  expect(document.activeElement).toBe(elsewhere);
  elsewhere.remove();
});

test('the next step takes focus when its button goes with the step before', () => {
  store.session = { project: { ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T00:00:00.000Z' }), datasets: [dataset], threads: [thread('Why?')] }, log: [], path: null, warnings: [] };
  const at = (step: 'check' | 'result') => (
    <TipProvider>
      <StepFrame route={{ screen: 'estimand', threadId: 't1', step }} />
    </TipProvider>
  );
  const { rerender } = render(at('check'));
  (document.activeElement as HTMLElement).blur();
  rerender(at('result'));
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Result' }));
});
