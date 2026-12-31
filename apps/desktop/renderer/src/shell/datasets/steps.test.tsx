// @vitest-environment jsdom
// The Datasets steps over a stand-in store: the Log picker stores loaded-file names, a Clean change after a look asks
// first (rule 3), and Summary leads with the estimand's pair before any look.
import { READING } from '@ceteris/contracts/reading.test-util';
import { EngineError } from '@ceteris/engine-bridge';
import type { CleanBlock, ColumnMeta, Dataset, Reading, LogEntry, Panel, Project, Thread } from '@ceteris/contracts';
import { builtFrom, columnName, createProject, datasetColumns } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({
  session: null as { project: Project; log: LogEntry[]; path: null; warnings: string[] } | null,
  requests: [] as { type: string; payload: Record<string, unknown> }[],
  actions: {
    setColumnType: vi.fn(() => Promise.resolve()),
    setColumnRecipe: vi.fn(() => Promise.resolve()),
    setPanel: vi.fn((_dataset: string, _panel: Panel | null | ((panel: Panel | null) => Panel | null)) => Promise.resolve()),
    changeClean: vi.fn((_dataset: string, _update: (clean: CleanBlock[]) => CleanBlock[]) => Promise.resolve()),
    reach: vi.fn((_route: { screen: string; dataset: string; step: string }) => Promise.resolve()),
    navigate: vi.fn(),
    setFirstRow: vi.fn((_dataset: string, _row: number) => Promise.resolve()),
    setSource: vi.fn(() => Promise.resolve()),
    describeColumn: vi.fn(() => Promise.resolve()),
    newEstimand: vi.fn(() => Promise.resolve()),
    retireTip: vi.fn(() => Promise.resolve()),
    setSettings: vi.fn(() => Promise.resolve()),
    fail: vi.fn(),
  },
}));

vi.mock('../../state', () => ({
  useSession: () => store.session,
  useLoadingDataset: () => null,
  useSettings: () => ({ explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} }),
  useTipsDone: () => [],
  actions: store.actions,
  plainMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  onProjectClosed: () => undefined,
  engine: {
    request(type: string, payload: Record<string, unknown>) {
      store.requests.push({ type, payload });
      if (said.held.includes(type)) return new Promise(() => undefined);
      if (said.faults(type, payload)) return Promise.reject(new EngineError({ kind: 'internal', message: `A fault in ${type}.` }));
      if (said.unanswered.includes(type)) return Promise.reject(new EngineError({ kind: 'stopped', message: `No answer to ${type}.` }));
      return Promise.resolve(answer(type, payload));
    },
  },
}));

const { PlaceContext, placeKey, stepScreen } = await import('../../ui/place');
const { expectIconButtonsTipped, expectOff } = await import('../../ui/tips.testing');
const { Data } = await import('./Data');
const { RowsGrid } = await import('./RowsGrid');
const { showRepeats } = await import('./RowsAre');
const { Clean } = await import('./Clean');
const { Summary } = await import('./Summary');

const hash = 'a'.repeat(64);
const WAGE = ['wage', 'lwage', 'educ'];
let columns = WAGE;
// What the stand-in engine answers beside its defaults: a health report, how many categories each column has, a grid's
// first row, some columns' statistics, the columns Clean leaves as numbers, and the panel it suggests and counts.
const healthy = { missing: [], codes: [], duplicates: { count: 0, rows: [], handled: false }, constant: [], created: [], repeats: { count: 0, rows: [], handled: false } };
const said = { health: null as unknown, categories: 0, text: [] as string[], unanswered: [] as string[], faults: (_type: string, _payload: Record<string, unknown>) => false, rows: 3, held: [] as string[], pair: null as { unit: string; time: string } | null, shape: null as unknown, row: null as (number | string)[] | null, stats: {} as Record<string, object>, cleaned: [] as string[], reading: READING };

function answer(type: string, payload: Record<string, unknown>): unknown {
  const key = { dataset: hash, pipeline: 'b'.repeat(64), recipes: 'c'.repeat(64) };
  switch (type) {
    case 'applyPipeline':
      return {
        meta: { name: 'wage1.csv', format: 'csv', rows: said.rows, hash, reading: READING, columns: columns.map((name) => ({ name: columnName(name, payload.clean as CleanBlock[]), kind: said.text.includes(name) && !((payload.clean as CleanBlock[]).length > 0 && said.cleaned.includes(name)) ? 'text' : 'numeric' })) },
        pipelineHash: key.pipeline,
        recipeHash: key.recipes,
        effects: (payload.clean as CleanBlock[]).filter((b) => b.enabled).map((b) => ({ block: b.id, dropped: 1, changed: 0, kept: 2 })),
        warnings: [],
      };
    case 'rows': {
      const values = [said.row ?? [3.1, 1.131, 11], [3.24, 1.175, 12], [3, 1.099, 11]];
      const positions = (payload.positions as number[] | undefined) ?? [0, 1, 2];
      return { total: positions.length, positions, values: positions.map((p) => values[p] ?? values[0]) };
    }
    case 'suggestPanel':
      return payload.firstRow === 2 ? said.pair : null;
    case 'panelShape':
      return said.shape;
    case 'healthCheck':
      return said.health ?? { ...healthy, duplicates: { ...healthy.duplicates } };
    case 'summarize': {
      const asked = payload.columns as { name: string }[];
      const correlate = payload.correlate as string[];
      const scatter = payload.scatter as [string, string][];
      return {
        columns: asked.map(({ name }) =>
          said.categories > 0
            ? { kind: 'categorical', name, count: 3, missing: 0, frequencies: Array.from({ length: said.categories }, (_, i) => ({ value: `c${String(i)}`, count: 1, share: 1 / said.categories })) }
            : { kind: 'numeric', name, count: 3, missing: 0, mean: 1, sd: 1, min: 0, q1: 0, median: 1, q3: 2, max: 3, whole: false, histogram: { edges: [0, 1, 2], counts: [1, 2], shares: [1 / 3, 2 / 3] }, ...said.stats[name] },
        ),
        correlations: { columns: correlate, matrix: correlate.map((_, i) => correlate.map((_, j) => (i === j ? 1 : 0.4059))) },
        scatter: scatter.map(([x, y]) => ({ x, y, xs: [11, 12], ys: [1.1, 1.2] })),
      };
    }
    default:
      throw new Error(`not in this test: ${type}`);
  }
}

// Each test on a screen place of its own, so an editor or pick one test leaves open never reaches the next.
let places = 0;
const show = (ui: ReactElement) => render(ui, { wrapper: ({ children }) => <PlaceContext.Provider value={`test-${String(places)}`}>{children}</PlaceContext.Provider> });

const rename: CleanBlock = { id: 'r1', enabled: true, kind: 'rename', params: { from: 'wage', to: 'hourly_wage' } };
const filter: CleanBlock = { id: 'f1', enabled: true, kind: 'filter', params: { column: 'hourly_wage', op: '<', value: 20 } };

function open(clean: CleanBlock[], threads: Thread[] = [], log: LogEntry[] = []) {
  const dataset: Dataset = {
    meta: { name: 'wage1.csv', format: 'csv', rows: 3, hash, reading: said.reading, columns: columns.map((name) => ({ name, kind: said.text.includes(name) ? ('text' as const) : ('numeric' as const) })) },
    clean,
    terms: [],
    overlap: [],
    recipeHistory: [],
    panel: null,
  };
  store.session = { project: { ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T00:00:00.000Z' }), datasets: [dataset], threads }, log, path: null, warnings: [] };
}

/** Each Clean change sent so far, run in order over the pipeline the session holds, as the store's queue runs them. */
const changed = () => store.actions.changeClean.mock.calls.reduce((clean, [, update]) => update(clean), store.session?.project.datasets[0]?.clean ?? []);

const thread = (outcome: string, focus: string): Thread => ({
  id: 't1',
  dataset: hash,
  estimand: { text: 'q', outcome: { column: outcome }, focus: { column: focus }, unit: null, reading: null, expected: null },
  smallSample: false,
  lockedRunId: null,
  reached: ['estimand'],
  lockLog: [],
  cards: [],
  robustness: {},
  released: [],
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  store.requests = [];
  places++;
  said.health = null;
  said.categories = 0;
  said.text = [];
  said.row = null;
  said.stats = {};
  said.cleaned = [];
  said.reading = READING;
  said.unanswered = [];
  said.faults = () => false;
  said.rows = 3;
  said.held = [];
  said.pair = null;
  said.shape = null;
  columns = WAGE;
  for (const action of Object.values(store.actions)) action.mockReset();
  for (const action of [store.actions.setPanel, store.actions.setColumnType, store.actions.setColumnRecipe, store.actions.changeClean, store.actions.reach, store.actions.setSource, store.actions.describeColumn, store.actions.newEstimand, store.actions.retireTip, store.actions.setSettings]) {
    action.mockImplementation(() => Promise.resolve());
  }
});
afterEach(cleanup);

describe('a step whose engine gave no answer (section 8)', () => {
  test.each([
    ['Data', 'applyPipeline', Data],
    ['Data', 'summarize', Data],
    ['Data', 'rows', Data],
    ['Clean', 'applyPipeline', Clean],
    ['Clean', 'healthCheck', Clean],
    ['Clean', 'rows', Clean],
    ['Summary', 'applyPipeline', Summary],
    ['Summary', 'summarize', Summary],
  ] as const)('%s says so and asks again in place (%s)', async (_, type, Step) => {
    open([]);
    said.unanswered = [type];
    show(<Step dataset={hash} />);
    const [again] = await screen.findAllByRole('button', { name: 'Try again' });
    expect(screen.getAllByText(`No answer to ${type}.`)).not.toHaveLength(0);
    said.unanswered = [];
    again?.focus();
    if (again) fireEvent.click(again);
    const region = document.activeElement;
    expect(region).not.toBe(document.body);
    await waitFor(() => {
      expect(screen.queryByText(`No answer to ${type}.`)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
    // The button is gone, and the part of the step it was in holds the keyboard's place.
    expect(document.activeElement).toBe(region);
    // The rows grid scrolls by keyboard, so Tab still reaches it.
    if (region?.getAttribute('role') === 'region') expect(region.getAttribute('tabindex')).toBe('0');
    if (Step === Clean) expect(await screen.findByText(/0 duplicate rows/)).toBeTruthy();
    if (Step !== Summary) await waitFor(() => { expect(screen.getAllByText('3.24')).not.toHaveLength(0); });
  });
});

describe('a file past the target size (5.1)', () => {
  test.each([
    [100_000, 50, false],
    [100_001, 50, true],
    [100_000, 51, true],
  ])('of %i rows by %i columns: Data says each step may be slow, %s', async (rows, wide, warned) => {
    columns = Array.from({ length: wide }, (_, i) => `x${String(i)}`);
    open([]);
    const [dataset] = store.session?.project.datasets ?? [];
    if (!dataset) throw new Error('no dataset');
    // Another file than the other tests', since answers are kept by it.
    Object.assign(dataset.meta, { rows, hash: 'd'.repeat(64) });
    show(<Data dataset={dataset.meta.hash} />);
    await screen.findAllByText('3.24');
    expect(document.body.textContent.includes('This file is past the target size of 100,000 rows by 50 columns')).toBe(warned);
  });
});

describe('a step the engine failed', () => {
  test('offers no Try again for a fault, which would repeat', async () => {
    open([]);
    said.faults = (type) => type === 'applyPipeline';
    show(<Data dataset={hash} />);
    expect(await screen.findByText('A fault in applyPipeline.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  test('shows what got no answer first, so a fault beside it never hides Try again', async () => {
    open([]);
    // The statistics fault; the correlation table gets no answer.
    said.faults = (type, payload) => type === 'summarize' && payload.correlate?.toString() === '';
    said.unanswered = ['summarize'];
    show(<Summary dataset={hash} />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(store.requests.filter((r) => r.type === 'summarize')).toHaveLength(2);
  });

  test('takes a failed health check’s words away while it is asked again', async () => {
    open([]);
    said.unanswered = ['healthCheck'];
    show(<Clean dataset={hash} />);
    const again = await screen.findByRole('button', { name: 'Try again' });
    said.held = ['healthCheck'];
    fireEvent.click(again);
    expect(screen.queryByText('No answer to healthCheck.')).toBeNull();
  });

  test('takes the grid’s words away once scrolling on brings its rows', async () => {
    open([]);
    said.rows = 1000;
    said.unanswered = ['rows'];
    show(<Data dataset={hash} />);
    await screen.findByText('No answer to rows.');
    said.unanswered = [];
    const grid = screen.getByRole('region', { name: /^Rows of / });
    grid.scrollTop = 35 * 100;
    fireEvent.scroll(grid);
    await waitFor(() => { expect(screen.queryByText('No answer to rows.')).toBeNull(); });
  });
});

describe('Data', () => {
  test('every cell of the rows grid keeps its whole value in a tooltip, as its headers keep their names, for a cell cut short', async () => {
    open([]);
    show(<Data dataset={hash} />);
    const grid = await screen.findByRole('region', { name: /^Rows of / });
    await waitFor(() => { expect(within(grid).getAllByText('3.24')).not.toHaveLength(0); });
    const cells = [...grid.querySelectorAll('tbody td.num')];
    expect(cells).toHaveLength(9);
    for (const cell of cells) expect(cell.getAttribute('title')).toBe(cell.textContent);
  });

  test('a number cut short in the rows grid keeps its power of ten apart from the digits that are cut', async () => {
    said.row = [7.431573945123e299, -1.5000001e-60, 'a long text with an e'];
    open([]);
    show(<Data dataset={hash} />);
    const grid = await screen.findByRole('region', { name: /^Rows of / });
    await waitFor(() => { expect(within(grid).getAllByText('e+299')).not.toHaveLength(0); });
    const parts = [...grid.querySelectorAll('tbody tr:first-child td.num')].map((cell) => [...cell.querySelectorAll('.grid-power > *')].map((part) => part.textContent));
    expect(parts).toEqual([['7.431573945123', 'e+299'], ['-1.5000001', 'e-60'], []]);
  });

  test.each([
    [[12345678.9, 1234567890.12, 524288.12], ['12345678.9', '1234567890.12', '524288.12']],
    [[99999999.5, 0.1234567891, 4194304.1], ['99999999.5', '0.1234567891', '4194304.1']],
    [[3.0999999046325684, 3.0999999, 1.1314021], ['3.1', '3.1', '1.1314021']],
    [[1.2000001e-300, -1.5000001e-60, 1.7976931348623157e308], ['1.2000001e-300', '-1.5000001e-60', '1.7976931348623157e+308']],
    [[1234567.5, 0.1000000001, 3.0000001], ['1234567.5', '0.1000000001', '3.0000001']],
  ])('the rows grid shows %j as the file holds them, and one stored in single precision as it was written', async (row, texts) => {
    said.row = row;
    open([]);
    show(<Data dataset={hash} />);
    const grid = await screen.findByRole('region', { name: /^Rows of / });
    await waitFor(() => {
      expect([...grid.querySelectorAll('tbody tr:first-child td.num')].map((cell) => cell.textContent)).toEqual(texts);
    });
  });

  test('a text column Clean renames and leaves as numbers is offered the number types, whatever type it has', async () => {
    said.text = ['wage'];
    said.cleaned = ['wage'];
    open([
      { id: 'r1', enabled: true, kind: 'rename', params: { from: 'wage', to: 'pay' } },
      { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['pay'], values: ['NA'] } },
    ]);
    const wage = store.session?.project.datasets[0]?.meta.columns[0];
    if (wage) wage.kind = 'categorical';
    const user = userEvent.setup();
    show(<Data dataset={hash} />);
    const type = await screen.findByRole('combobox', { name: 'Type of wage' });
    expect(type.textContent).toContain('categorical');
    await user.click(type);
    expect(await screen.findByRole('option', { name: 'binary' })).toBeTruthy();
  });

  test('Escape in a column’s description cancels the typing: nothing is saved and the field shows the saved text again', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Data dataset={hash} />);
    const field = await screen.findByRole('textbox', { name: 'Description of lwage' });
    await user.type(field, 'log of the hourly wage');
    await user.keyboard('{Escape}');
    expect(store.actions.describeColumn).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe('');
    expect(document.activeElement).not.toBe(field);
    await user.click(field);
    await user.tab();
    expect(store.actions.describeColumn).not.toHaveBeenCalled();
  });

  test('the grid has room for its last row’s number, which a few rows from a long file still show, and for a whole number of any length', async () => {
    said.row = ['123456789012345678901234', 1.131, 11];
    render(<RowsGrid frame={{ dataset: hash, pipeline: 'p', recipes: 'r' }} columns={WAGE} total={1} positions={[99_999]} label="Rows" />);
    await screen.findByText('100,000');
    const [row, wage, lwage] = [...document.querySelectorAll('col')].map((col) => parseFloat(col.style.width));
    expect(row).toBeGreaterThanOrEqual(20 + '100,000'.length * 9);
    expect(wage).toBeGreaterThanOrEqual(20 + 24 * 9);
    expect(lwage).toBeNaN();
  });

  test('lines pasted into a column’s description are saved as one paragraph', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('textbox', { name: 'Description of lwage' }));
    await user.paste('log of the wage,\r\n  1976 dollars');
    await user.tab();
    expect(store.actions.describeColumn).toHaveBeenCalledWith(hash, 'lwage', 'log of the wage, 1976 dollars');
  });

  test('the variables are one Tab stop: the arrow keys move between their controls, in a text once the cursor is at its end', async () => {
    const user = userEvent.setup();
    open([]);
    const [first] = store.session?.project.datasets[0]?.meta.columns ?? [];
    if (first) Object.assign(first, { description: 'pay' });
    show(<Data dataset={hash} />);
    const type = (name: string) => screen.getByRole('combobox', { name: `Type of ${name}` });
    const says = (name: string) => screen.getByRole<HTMLTextAreaElement>('textbox', { name: `Description of ${name}` });
    await screen.findByRole('combobox', { name: 'Type of wage' });
    const grid = screen.getByRole('grid', { name: 'Variables' });
    await user.click(screen.getByRole('button', { name: 'Search columns' }));
    await user.keyboard('{Escape}');
    screen.getByRole('button', { name: 'Search columns' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(type('wage'));
    await user.tab();
    expect(grid.contains(document.activeElement)).toBe(false);
    await user.tab({ shift: true });
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(type('lwage'));
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowRight}{ArrowRight}');
    expect(document.activeElement).toBe(says('wage'));
    expect(says('wage').selectionStart).toBe(0);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(says('wage'));
    says('wage').setSelectionRange(3, 3);
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(document.activeElement).toBe(says('educ'));
    // Left and right move by eye and the cursor's place counts by reading order, so there the field keeps them.
    fireEvent.change(says('educ'), { target: { value: 'سنوات' } });
    says('educ').setSelectionRange(0, 0);
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(says('educ'));
    await screen.findByRole('textbox', { name: 'Description of educ', description: /^Missing \d+$/ });
    await user.tab();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(says('educ'));
    await user.keyboard('years{Enter}');
    expect(store.actions.describeColumn).toHaveBeenCalledWith(hash, 'educ', 'years');
    expect(document.activeElement).toBe(type('educ'));
  });

  test('a press that takes its own control away in the variables keeps the keyboard in its row, and a search leaves one Tab stop', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Data dataset={hash} />);
    (await screen.findByRole('combobox', { name: 'Type of lwage' })).focus();
    await user.keyboard('{ArrowRight}{Enter}');
    expect(screen.queryByRole('button', { name: 'Name what lwage is built from' })).toBeNull();
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Type of lwage' })); });
    await user.click(screen.getByRole('button', { name: 'Search columns' }));
    await user.keyboard('educ');
    const stops = () => [...screen.getByRole('grid', { name: 'Variables' }).querySelectorAll<HTMLElement>('tbody [tabindex="0"]')].map((stop) => stop.getAttribute('aria-label'));
    await waitFor(() => { expect(stops()).toEqual(['Type of educ']); });
  });

  test('a field that saves on Enter spends the key, so the key presses nothing that takes focus next', async () => {
    open([]);
    show(<Data dataset={hash} />);
    for (const field of [await screen.findByLabelText(/Where is this data from/), screen.getByRole('textbox', { name: 'Description of lwage' })]) {
      expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    }
  });

  test('the Enter and Escape that end an input method’s composition leave a field on Data as typed', async () => {
    const user = userEvent.setup();
    open([]);
    const meta = store.session?.project.datasets[0]?.meta;
    if (meta) {
      meta.columns[2] = { name: 'educ', kind: 'numeric', recipe: { kind: 'rescale', inputs: ['wage'], params: { factor: 2 } } };
      meta.columns[3] = { name: 'nonwhite', kind: 'binary', recipe: { kind: 'dummies', inputs: ['wage'], params: { values: [1] } } };
    }
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('combobox', { name: 'Type of lwage' }));
    await user.click(await screen.findByRole('option', { name: 'log' }));
    await user.click(screen.getByRole('combobox', { name: 'lwage is the log of' }));
    await user.click(await screen.findByRole('option', { name: /^Not in this file/ }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    vi.clearAllMocks();
    // The log's field closes once it is left empty.
    const names = ['lwage is the log of', /Where is this data from/, 'Description of lwage', /^educ is how many times/, /^nonwhite is 1 where/, 'First data row'];
    for (const name of names) {
      const field = screen.getByRole<HTMLInputElement>('textbox', { name });
      act(() => { field.focus(); });
      fireEvent.change(field, { target: { value: '3' } });
      for (const key of ['Enter', 'Escape']) expect(fireEvent.keyDown(field, { key, isComposing: true })).toBe(true);
      expect([document.activeElement, field.value]).toEqual([field, '3']);
      for (const save of Object.values(store.actions)) if (vi.isMockFunction(save)) expect(save).not.toHaveBeenCalled();
      fireEvent.change(field, { target: { value: '' } });
      vi.clearAllMocks();
    }
    await user.click(screen.getByRole('button', { name: 'Search columns' }));
    const search = screen.getByRole('textbox', { name: 'Search columns' });
    fireEvent.change(search, { target: { value: 'l' } });
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true });
    expect(screen.queryByRole('textbox', { name: 'Search columns' })).toBe(search);
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Search columns' })).toBeNull();
  });

  test('the file name keeps its whole text in a tooltip, and one shared column that can’t tell rows apart reads in the singular', async () => {
    open([]);
    const datasets = store.session?.project.datasets ?? [];
    const other = { name: 'other.csv', format: 'csv' as const, rows: 3, hash: 'd'.repeat(64), reading: READING, columns: [{ name: 'wage', kind: 'numeric' as const }] };
    datasets.push({ meta: other, clean: [], terms: [], overlap: [{ with: hash, share: null, reverse: null }], recipeHistory: [], panel: null });
    show(<Data dataset={hash} />);
    expect((await screen.findByText('wage1.csv')).getAttribute('title')).toBe('wage1.csv');
    expect(screen.getAllByRole('status').map((said) => said.textContent).join()).toContain('the 1 column they share can’t tell rows apart');
  });

  test('a chosen log or built-from column keeps its whole name in the picker’s tooltip, for when the Type column cuts it short', async () => {
    open([]);
    const meta = store.session?.project.datasets[0]?.meta;
    if (meta) {
      meta.columns[1] = { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } };
      meta.columns[2] = { name: 'educ', kind: 'numeric', recipe: { kind: 'other', inputs: ['wage'], params: {} } };
    }
    show(<Data dataset={hash} />);
    expect((await screen.findByRole('combobox', { name: 'lwage is the log of' })).getAttribute('title')).toBe('wage');
    expect(screen.getByRole('button', { name: 'Not built from wage' }).parentElement?.querySelector('[title="wage"]')).toBeTruthy();
  });

  test('Log asks which variable, and stores its loaded-file name even after a Rename block', async () => {
    const user = userEvent.setup();
    open([rename]);
    show(<Data dataset={hash} />);
    const type = await screen.findByRole('combobox', { name: 'Type of lwage' });
    await user.click(type);
    await user.click(await screen.findByRole('option', { name: 'log' }));
    expect(store.actions.setColumnType).not.toHaveBeenCalled();
    await user.click(screen.getByRole('combobox', { name: 'lwage is the log of' }));
    const wage = await screen.findByRole('option', { name: /^wage/ });
    expect(wage.textContent).toContain('now hourly_wage');
    await user.click(wage);
    expect(store.actions.setColumnType).toHaveBeenCalledWith(hash, 'lwage', { kind: 'log', of: 'wage' });
  });

  test('a variable the file doesn’t hold is named in a field that keeps the focus once the list closes', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('combobox', { name: 'Type of lwage' }));
    await user.click(await screen.findByRole('option', { name: 'log' }));
    await user.click(screen.getByRole('combobox', { name: 'lwage is the log of' }));
    await user.click(await screen.findByRole('option', { name: /^Not in this file/ }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await user.keyboard('hourly pay{Enter}');
    expect(store.actions.setColumnType).toHaveBeenCalledWith(hash, 'lwage', { kind: 'log', of: 'hourly pay' });
  });

  test('Built from names the kind, then its columns by their loaded-file names, and saves only a complete choice', async () => {
    const user = userEvent.setup();
    open([rename]);
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Name what educ is built from' }));
    await user.click(screen.getByRole('combobox', { name: 'What educ is built from' }));
    await user.click(await screen.findByRole('option', { name: /Product of/ }));
    await user.click(screen.getByRole('combobox', { name: 'educ is built from, column 1' }));
    await user.click(await screen.findByRole('option', { name: /^wage/ }));
    expect(store.actions.setColumnRecipe).not.toHaveBeenCalled();
    await user.click(screen.getByRole('combobox', { name: 'educ is built from, column 2' }));
    await user.click(await screen.findByRole('option', { name: /^lwage/ }));
    expect(store.actions.setColumnRecipe).toHaveBeenCalledWith(hash, 'educ', { kind: 'interaction', inputs: ['wage', 'lwage'], params: {} });
  });

  test('Built from offers a dummy: its columns, each with the category it is 1 for, and the column stays hidden with its input (rule 5)', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Name what educ is built from' }));
    await user.click(screen.getByRole('combobox', { name: 'What educ is built from' }));
    await user.click(await screen.findByRole('option', { name: /Dummy for/ }));
    await user.click(screen.getByRole('combobox', { name: 'Add a column educ is built from' }));
    await user.click(await screen.findByRole('option', { name: /^wage/ }));
    expect(store.actions.setColumnRecipe).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: 'educ is 1 where wage is' }), '3{Enter}');
    expect(store.actions.setColumnRecipe).toHaveBeenCalledWith(hash, 'educ', { kind: 'dummies', inputs: ['wage'], params: { values: [3] } });
    const dataset = store.session?.project.datasets[0];
    if (!dataset) throw new Error('no dataset');
    const columns = dataset.meta.columns.map((c): ColumnMeta => (c.name === 'educ' ? { name: 'educ', kind: 'numeric', recipe: { kind: 'dummies', inputs: ['wage'], params: { values: [3] } } } : c));
    expect(builtFrom('wage', [], datasetColumns({ ...dataset, meta: { ...dataset.meta, columns } }, []))).toContain('educ');
  });

  test('a column with a recipe shows it, and the cross clears it', async () => {
    const user = userEvent.setup();
    open([]);
    const meta = store.session?.project.datasets[0]?.meta;
    if (meta) meta.columns[2] = { name: 'educ', kind: 'numeric', recipe: { kind: 'dummies', inputs: ['wage'], params: { values: [3] } } };
    show(<Data dataset={hash} />);
    expect((await screen.findByRole('combobox', { name: 'What educ is built from' })).textContent).toContain('Dummy for');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'educ is 1 where wage is' }).value).toBe('3');
    await user.click(screen.getByRole('button', { name: 'educ isn’t built from other columns' }));
    expect(store.actions.setColumnRecipe).toHaveBeenCalledWith(hash, 'educ', null);
  });

  test('removing the last column of an other form clears the recipe it saved', async () => {
    const user = userEvent.setup();
    open([]);
    const meta = store.session?.project.datasets[0]?.meta;
    if (meta) meta.columns[2] = { name: 'educ', kind: 'numeric', recipe: { kind: 'other', inputs: ['wage'], params: {} } };
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Not built from wage' }));
    expect(store.actions.setColumnRecipe).toHaveBeenCalledWith(hash, 'educ', null);
  });
});

describe('how the file was read (5.1)', () => {
  const read = (reading: Partial<Reading>) => {
    said.reading = { ...READING, ...reading };
    open([]);
    show(<Data dataset={hash} />);
  };
  const notes = () => screen.getAllByRole('listitem').map((item) => item.textContent);

  test('a file read as it stands shows its first data row and nothing else', () => {
    read({});
    expect(screen.getByLabelText<HTMLInputElement>('First data row').value).toBe('2');
    expect(screen.queryByRole('list', { name: 'How the file was read' })).toBeNull();
  });

  test('says each thing reading decided, and names the columns', () => {
    read({
      firstRow: 3,
      textAbove: ['wage'],
      renamed: [{ column: 'lwage', was: '' }, { column: 'wage.1', was: 'wage' }],
      textNumbers: ['educ', 'wage'],
      keptText: [{ column: 'lwage', why: 'leadingZero' }, { column: 'educ', why: 'longWhole' }],
    });
    expect(notes()).toEqual([
      'The first row of data holds text in wage, over numbers. If it holds names or units, set the first data row below it; if it is data, the column stays text.',
      '2 columns have no name of their own in the file: the empty name is now lwage, a repeated wage is now wage.1.',
      'educ and wage: stored as text in Excel, read as numbers.',
      'lwage: kept as text, since it has leading zeros, as ids and codes do.',
      'educ: kept as text to keep every digit of its long whole numbers.',
    ]);
  });

  test('a new first data row is sent once the field is left, and a refused one goes back to the row in use', async () => {
    read({});
    store.actions.setFirstRow.mockRejectedValueOnce(new Error('No.'));
    const field = screen.getByLabelText<HTMLInputElement>('First data row');
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, '4{Enter}');
    expect(store.actions.setFirstRow.mock.calls).toEqual([[hash, 4]]);
    await waitFor(() => { expect(field.value).toBe('2'); });
    expect(store.actions.fail).toHaveBeenCalledOnce();
    for (const typed of ['1', 'two', '2.5']) {
      await user.clear(field);
      await user.type(field, `${typed}{Enter}`);
      expect(field.value).toBe('2');
    }
    expect(store.actions.fail).toHaveBeenCalledTimes(4);
    await user.click(field);
    await user.tab();
    expect(store.actions.setFirstRow).toHaveBeenCalledOnce();
  });

  test('the row is fixed once something is built on the data, with what it is', () => {
    open([rename]);
    show(<Data dataset={hash} />);
    expect(screen.queryByLabelText('First data row')).toBeNull();
    expect(screen.getByText(/can’t change now, since Clean has a step/)).toBeTruthy();
  });

  test('a file whose names aren’t in a row has no first data row, nor has a sample', () => {
    read({ firstRow: null });
    expect(screen.queryByText('First data row')).toBeNull();
    cleanup();
    said.reading = READING;
    open([]);
    const [dataset] = store.session?.project.datasets ?? [];
    if (!dataset) throw new Error('No dataset.');
    dataset.meta.format = 'sample';
    show(<Data dataset={hash} />);
    expect(screen.queryByText('First data row')).toBeNull();
  });

  test('text that looks like numbers opens Clean’s Read as number with those columns, under their names there, until a block names them', async () => {
    said.text = ['wage', 'educ'];
    said.reading = { ...READING, suggested: ['wage', 'educ'] };
    open([rename]);
    const data = show(<Data dataset={hash} />);
    fireEvent.click(screen.getByRole('button', { name: 'Read as number' }));
    expect(store.actions.reach).toHaveBeenCalledWith({ screen: 'dataset', dataset: hash, step: 'clean' });
    data.unmount();
    const clean = render(<PlaceContext.Provider value={placeKey(true, stepScreen(hash, 'clean'))}><Clean dataset={hash} /></PlaceContext.Provider>);
    const editor = await screen.findByRole('button', { name: 'Remove hourly_wage' });
    expect(editor).toBeTruthy();
    // The decimal mark is the user's to say: 1.234 is one number or another.
    await expectOff(screen.getByRole('button', { name: 'Add block' }), 'Say which mark is the decimal');
    clean.unmount();
    open([rename, { id: 'n', enabled: true, kind: 'readNumber', params: { columns: ['hourly_wage'], decimal: '.', thousands: null, currency: false, percent: false } }]);
    show(<Data dataset={hash} />);
    expect(notes()).toEqual(['educ looks like numbers but holds text, such as a decimal comma or a % sign.Read as number']);
  });
});

describe('Read as number', () => {
  const block: CleanBlock = { id: 'n', enabled: true, kind: 'readNumber', params: { columns: ['wage'], decimal: ',', thousands: '.', currency: true, percent: false } };

  test('its line says how the numbers are written and how many it read', async () => {
    open([block]);
    show(<Clean dataset={hash} />);
    expect(await screen.findByText(/0 values read/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Read as number: wage, decimal comma, points for thousands, currency sign stripped' })).toBeTruthy();
  });

  test('reopens with its settings, and picking the separator’s mark for decimals clears the separator', async () => {
    open([block]);
    show(<Clean dataset={hash} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Read as number/ }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'a currency sign' }).checked).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'a percent sign' }));
    await user.click(screen.getByRole('combobox', { name: 'Decimal mark' }));
    await user.click(await screen.findByRole('option', { name: 'Point, 1.5' }));
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(changed()).toEqual([{ ...block, params: { columns: ['wage'], decimal: '.', thousands: null, currency: true, percent: true } }]);
  });
});

describe('Clean', () => {
  test('a change turns a block off at once while no estimand on the dataset has been looked at', async () => {
    const user = userEvent.setup();
    open([rename, filter]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('switch', { name: 'Filter: hourly_wage < 20' }));
    expect(changed()).toEqual([rename, { ...filter, enabled: false }]);
  });

  test('a pipeline line cut short by its width keeps its whole text in a tooltip', async () => {
    open([filter]);
    show(<Clean dataset={hash} />);
    const original = await screen.findByText('wage1.csv, never changed');
    expect(original.getAttribute('title')).toBe('wage1.csv, never changed');
    const block = await screen.findByTitle(/^hourly_wage < 20 · /);
    expect(block.getAttribute('title')).toBe(block.textContent);
  });

  test('two blocks of one kind get distinct names from their detail, and each icon-only control has a tooltip in its words', async () => {
    const second: CleanBlock = { id: 'f2', enabled: false, kind: 'filter', params: { column: 'educ', op: '>=', value: 12 } };
    open([filter, second]);
    show(<Clean dataset={hash} />);
    const pipeline = (await screen.findByText('Pipeline')).closest('section') ?? document.body;
    expect(await expectIconButtonsTipped(pipeline)).toEqual(
      expect.arrayContaining([
        'Move Filter: hourly_wage < 20', 'Filter: hourly_wage < 20', 'Delete Filter: hourly_wage < 20',
        'Move Filter: educ ≥ 12', 'Filter: educ ≥ 12', 'Delete Filter: educ ≥ 12',
      ]),
    );
  });

  test('a right-to-left column name sits isolated in a finding’s sentence and a block’s line, so the words around it keep their order', async () => {
    columns = ['الدخل', 'lwage', 'educ'];
    said.health = { ...healthy, missing: [{ column: 'الدخل', count: 37, rows: [2], handled: false }] };
    open([{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'الدخل', op: '<', value: 20 } }]);
    show(<Clean dataset={hash} />);
    const finding = await screen.findByText(/37 missing values/);
    expect(finding.querySelector('bdi')?.textContent).toBe('الدخل');
    const line = await screen.findByTitle(/^\u2068الدخل\u2069 < 20 · /);
    expect(line.querySelector('bdi')?.textContent).toBe('الدخل');
    expect(line.getAttribute('title')?.replace(/[\u2068\u2069]/g, '')).toBe(line.textContent);
    const label = 'Filter: \u2068الدخل\u2069 < 20';
    expect(await expectIconButtonsTipped(screen.getByText('Pipeline').closest('section') ?? document.body)).toEqual(expect.arrayContaining([`Move ${label}`, label, `Delete ${label}`]));
  });

  test('two quick switches both land: each change is built from the pipeline the one before it left', async () => {
    const user = userEvent.setup();
    open([rename, filter]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('switch', { name: 'Filter: hourly_wage < 20' }));
    await user.click(screen.getByRole('switch', { name: 'Rename: wage → hourly_wage' }));
    expect(changed()).toEqual([{ ...rename, enabled: false }, { ...filter, enabled: false }]);
  });

  test('after a look, a change says first that the report lists it as a sample change (rule 3)', async () => {
    const user = userEvent.setup();
    const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };
    open([rename, filter], [thread('wage', 'educ')], [look]);
    show(<Clean dataset={hash} />);
    // The filter cuts the sample on the outcome, under its renamed name.
    expect(await screen.findByText(/On the outcome: selection risk/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete Filter: hourly_wage < 20' }));
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')?.textContent ?? '').toContain('sample change');
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(changed()).toEqual([rename]);
  });
});

describe('Clean after a look', () => {
  const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };

  test('a finding’s one-click block asks first, and Cancel commits nothing (rule 3)', async () => {
    const user = userEvent.setup();
    said.health = { ...healthy, missing: [{ column: 'educ', count: 1, rows: [2], handled: false }] };
    open([], [thread('wage', 'educ')], [look]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Drop missing' }));
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')?.textContent ?? '').toContain('sample change');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store.actions.changeClean).not.toHaveBeenCalled();
  });
});

describe('a Rename after a look', () => {
  const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };

  test.each([
    ['switched off', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(await screen.findByRole('switch', { name: 'Rename: wage → hourly_wage' })); }],
    ['deleted', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(await screen.findByRole('button', { name: 'Delete Rename: wage → hourly_wage' })); }],
    [
      'edited',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(await screen.findByRole('button', { name: /^Rename/ }));
        const to = await screen.findByRole('textbox', { name: 'New name' });
        await user.clear(to);
        await user.type(to, 'pay');
        await user.click(screen.getByRole('button', { name: 'Apply change' }));
      },
    ],
  ])('is applied at once when %s: a Rename changes no rows, so it is never a sample change', async (_, act) => {
    const user = userEvent.setup();
    open([rename], [thread('educ', 'lwage')], [look]);
    show(<Clean dataset={hash} />);
    await act(user);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(store.actions.changeClean).toHaveBeenCalledOnce();
  });

  test('added from the editor, is applied at once; a Filter added the same way still asks first', async () => {
    const user = userEvent.setup();
    open([], [thread('educ', 'lwage')], [look]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Rename/ }));
    await user.click(await screen.findByRole('combobox', { name: 'Column to rename' }));
    await user.click(await screen.findByRole('option', { name: 'wage' }));
    await user.type(screen.getByRole('textbox', { name: 'New name' }), 'pay');
    await user.click(screen.getByRole('button', { name: 'Add block' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(changed()).toEqual([{ id: expect.any(String) as unknown, enabled: true, kind: 'rename', params: { from: 'wage', to: 'pay' } }]);
    await user.click(screen.getByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Filter/ }));
    await user.click(await screen.findByRole('combobox', { name: 'Column' }));
    await user.click(await screen.findByRole('option', { name: 'educ' }));
    await user.type(screen.getByRole('textbox', { name: 'Value' }), '12');
    await user.click(screen.getByRole('button', { name: 'Add block' }));
    expect(screen.queryByRole('alertdialog')?.textContent ?? '').toContain('sample change');
    expect(store.actions.changeClean).toHaveBeenCalledOnce();
  });
});

describe('a health finding', () => {
  test('the first is selected when Clean opens with no block open, its rows beside the list from the engine by row number', async () => {
    const user = userEvent.setup();
    said.health = { ...healthy, codes: [{ column: 'wage', value: -99, nearest: 3, count: 212, rows: [0, 2], handled: false }], constant: ['educ'] };
    open([]);
    show(<Clean dataset={hash} />);
    const card = await screen.findByRole('region', { name: 'The selected finding’s rows' });
    expect(card.textContent).toContain('wage = −99');
    expect(card.textContent).toContain('212 rows · nearest other value 3');
    expect(card.textContent).toContain('210 more rows');
    await waitFor(() => {
      expect(store.requests).toContainEqual({ type: 'rows', payload: expect.objectContaining({ positions: [0, 2] }) as unknown });
    });
    expect(await within(card).findByText('3.1')).toBeTruthy();
    expect(within(card).queryByText('3.24')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Filter/ }));
    expect(screen.queryByRole('region', { name: 'The selected finding’s rows' })).toBeNull();
    expect(await screen.findByRole('textbox', { name: 'Value' })).toBeTruthy();
  });

  test('a block switched off un-ticks the finding it handled: the engine says what is handled', async () => {
    said.health = { ...healthy, missing: [{ column: 'educ', count: 1, rows: [2], handled: true }] };
    open([]);
    show(<Clean dataset={hash} />);
    expect(await screen.findByText(/Drop missing added/)).toBeTruthy();
  });
});

describe('moving a block from the keyboard after a look', () => {
  test('Cancel on rule 3’s question leaves nothing to take focus at the next change', async () => {
    const user = userEvent.setup();
    const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };
    open([rename, filter], [thread('educ', 'lwage')], [look]);
    const { rerender } = show(<Clean dataset={hash} />);
    const grip = await screen.findByRole('button', { name: /^Move Rename/ });
    grip.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.queryByRole('alertdialog')?.textContent ?? '').toContain('sample change');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    await user.click(screen.getByRole('switch', { name: 'Filter: hourly_wage < 20' }));
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    open([rename, { ...filter, enabled: false }], [thread('educ', 'lwage')], [look]);
    rerender(<Clean dataset={hash} />);
    await act(() => Promise.resolve());
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: /^Move Rename/ }));
  });
});

describe('the block editor', () => {
  const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };
  const pipelines = () => store.requests.filter((r) => r.type === 'applyPipeline').map((r) => r.payload.clean);

  test('an unsaved edit comes back after leaving the step, and Close forgets it (section 10)', async () => {
    const user = userEvent.setup();
    open([rename, filter]);
    const first = show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: /^Filter/ }));
    const value = await screen.findByRole('textbox', { name: 'Value' });
    await user.clear(value);
    await user.type(value, '15');
    first.unmount();

    show(<Clean dataset={hash} />);
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Value' })).value).toBe('15');
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: /^Filter/ }));
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Value' })).value).toBe('20');
  });

  /** The store applies each Clean change to the session, as the real one does, so a rerender shows the new pipeline. */
  const applying = () => {
    store.actions.changeClean.mockImplementation((_, update) => {
      const dataset = store.session?.project.datasets[0];
      if (dataset) dataset.clean = update(dataset.clean);
      return Promise.resolve();
    });
  };
  const pipeline = () => store.session?.project.datasets[0]?.clean;

  test('an unsaved edit, then a block added from a finding: the new editor shows the new block, and Apply can’t overwrite the old one', async () => {
    const user = userEvent.setup();
    applying();
    said.health = { ...healthy, missing: [{ column: 'educ', count: 1, rows: [2], handled: false }] };
    open([rename, filter]);
    const { rerender } = show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: /^Filter/ }));
    const value = await screen.findByRole('textbox', { name: 'Value' });
    await user.clear(value);
    await user.type(value, '15');
    await user.click(screen.getByRole('button', { name: 'Drop missing' }));
    rerender(<Clean dataset={hash} />);
    await act(() => Promise.resolve());
    expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply change' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove educ' })).not.toBeNull();
    expect(pipeline()).toEqual([rename, filter, { id: expect.any(String) as unknown, enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } }]);
  });

  test('an unsaved edit, then the block’s switch: after leaving and coming back, Apply keeps the switch’s state', async () => {
    const user = userEvent.setup();
    applying();
    open([rename, filter]);
    const first = show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: /^Filter/ }));
    const value = await screen.findByRole('textbox', { name: 'Value' });
    await user.clear(value);
    await user.type(value, '15');
    await user.click(screen.getByRole('switch', { name: 'Filter: hourly_wage < 20' }));
    first.unmount();

    show(<Clean dataset={hash} />);
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Value' })).value).toBe('15');
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(pipeline()).toEqual([rename, { ...filter, enabled: false, params: { ...filter.params, value: 15 } }]);
  });

  test('Add block is off until its settings are filled, and says what each kind still needs (section 10)', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Clean dataset={hash} />);
    const start = async (kind: RegExp) => {
      await user.click(await screen.findByRole('button', { name: 'Add a block' }));
      await user.click(await screen.findByRole('menuitem', { name: kind }));
    };
    const pick = async (label: string, option: string) => {
      await user.click(screen.getByRole('combobox', { name: label }));
      await user.click(await screen.findByRole('option', { name: option }));
    };
    const button = () => screen.getByRole('button', { name: 'Add block' });
    await start(/^Filter/);
    await expectOff(button(), 'Choose a column');
    await pick('Column', 'educ');
    await expectOff(button(), 'Give a value');
    await user.type(screen.getByRole('textbox', { name: 'Value' }), '8');
    expect(button().getAttribute('aria-disabled')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await start(/^Rename/);
    await expectOff(button(), 'Choose a column');
    await pick('Column to rename', 'educ');
    await expectOff(button(), 'Give a new name');
    await user.type(screen.getByRole('textbox', { name: 'New name' }), 'educ');
    await expectOff(button(), 'educ is its name already');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await start(/^Mark as missing/);
    await expectOff(button(), 'Choose a column');
    await pick('Add a column to columns', 'educ');
    await expectOff(button(), 'Give a code');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await start(/^Drop missing/);
    await expectOff(button(), 'Choose a column');
  });

  test('Enter in an input method’s composition adds no code that stands for missing, nor empties the field', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Mark as missing/ }));
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Add a code that stands for missing' });
    fireEvent.change(field, { target: { value: 'なし' } });
    expect(fireEvent.keyDown(field, { key: 'Enter', isComposing: true })).toBe(true);
    expect(field.value).toBe('なし');
    expect(screen.queryByRole('button', { name: 'Remove なし' })).toBeNull();
  });

  test.each([
    ['a column of text', ['educ'], ['99', '−1']],
    ['a column of numbers', [], [99, -1]],
  ])('missing codes typed before the column is picked are read by that column’s kind: %s', async (_, text, values) => {
    const user = userEvent.setup();
    said.text = text;
    open([]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Mark as missing/ }));
    await user.type(await screen.findByRole('textbox', { name: 'Add a code that stands for missing' }), '99{Enter}−1{Enter}');
    await user.click(screen.getByRole('combobox', { name: 'Add a column to columns' }));
    await user.click(await screen.findByRole('option', { name: 'educ' }));
    await waitFor(() => {
      expect(pipelines()).toContainEqual([{ id: expect.any(String) as unknown, enabled: true, kind: 'markMissing', params: { columns: ['educ'], values } }]);
    });
  });

  test('a missing code over a column of numbers and a column of text is sent in both forms, so each column matches it by its own type', async () => {
    const user = userEvent.setup();
    said.text = ['educ'];
    open([]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Mark as missing/ }));
    await user.type(await screen.findByRole('textbox', { name: 'Add a code that stands for missing' }), '99{Enter}NA{Enter}');
    for (const column of ['wage', 'educ']) {
      await user.click(screen.getByRole('combobox', { name: 'Add a column to columns' }));
      await user.click(await screen.findByRole('option', { name: column }));
    }
    await waitFor(() => {
      expect(pipelines()).toContainEqual([{ id: expect.any(String) as unknown, enabled: true, kind: 'markMissing', params: { columns: ['wage', 'educ'], values: [99, '99', 'NA'] } }]);
    });
    expect(screen.getByRole('button', { name: 'Remove 99' }).parentElement?.textContent).toBe('99 or “99”');
  });

  const codeChips = () => [...(screen.getByRole('textbox', { name: 'Add a code that stands for missing' }).parentElement?.querySelectorAll('.chip') ?? [])].map((chip) => chip.textContent);
  const NUMBER = { columns: ['wage'], text: [] };
  const TEXT = { columns: ['educ'], text: ['educ'] };
  const MIX = { columns: ['wage', 'educ'], text: ['educ'] };
  test.each([
    ['numbers', ['99'], NUMBER, [99], ['99']],
    ['numbers', ['-1'], NUMBER, [-1], ['−1']],
    ['numbers', ['−1'], NUMBER, [-1], ['−1']],
    ['numbers', ['099'], NUMBER, [99], ['99']],
    ['numbers', ['9.0'], NUMBER, [9], ['9']],
    ['numbers', ['NA'], NUMBER, ['NA'], ['“NA”']],
    ['numbers', ['99'], { columns: ['wage', 'lwage'], text: [] }, [99], ['99']],
    ['text', ['99'], TEXT, ['99'], ['“99”']],
    ['text', ['-1'], TEXT, ['-1'], ['“-1”']],
    ['text', ['−1'], TEXT, ['−1'], ['“−1”']],
    ['text', ['099'], TEXT, ['099'], ['“099”']],
    ['text', ['9.0'], TEXT, ['9.0'], ['“9.0”']],
    ['text', ['NA'], TEXT, ['NA'], ['“NA”']],
    ['a mix', ['99'], MIX, [99, '99'], ['99 or “99”']],
    ['a mix', ['-1'], MIX, [-1, '-1'], ['−1 or “-1”']],
    ['a mix', ['−1'], MIX, [-1, '−1'], ['−1 or “−1”']],
    ['a mix', ['099'], MIX, [99, '099'], ['99 or “099”']],
    ['a mix', ['9.0'], MIX, [9, '9.0'], ['9 or “9.0”']],
    ['a mix', ['NA'], MIX, ['NA'], ['“NA”']],
    ['a mix', ['99', '-1', '−1', '099', '9.0', 'NA'], MIX, [99, '99', -1, '-1', '−1', '099', 9, '9.0', 'NA'], ['99 or “99”', '−1 or “-1”', '−1 or “−1”', '99 or “099”', '9 or “9.0”', '“NA”'], '99 or “99” or −1 or “-1” or “−1” or “099” or 9 or “9.0” or “NA”'],
  ])('a saved missing-codes block over %s, typed %j, reopens with the codes as typed, once each, and changes nothing until one really changes', async (_, typed, { columns: picked, text }, values, chips, line = chips.join(' or ')) => {
    const user = userEvent.setup();
    applying();
    said.text = text;
    open([]);
    const first = show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Mark as missing/ }));
    await user.type(await screen.findByRole('textbox', { name: 'Add a code that stands for missing' }), typed.map((code) => `${code}{Enter}`).join(''));
    for (const column of picked) {
      await user.click(screen.getByRole('combobox', { name: 'Add a column to columns' }));
      await user.click(await screen.findByRole('option', { name: column }));
    }
    await waitFor(() => { expect(codeChips()).toEqual(chips); });
    await user.click(screen.getByRole('button', { name: 'Add block' }));
    const saved = pipeline()?.[0];
    expect(saved).toEqual({ id: expect.any(String) as unknown, enabled: true, kind: 'markMissing', params: { columns: picked, values } });
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([`Mark as missing: ${picked.join(', ')} = ${line}`]);
    first.unmount();

    places++;
    store.requests = [];
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: /^Mark as missing/ }));
    await waitFor(() => { expect(codeChips()).toEqual(chips); });
    expect(screen.queryByRole('button', { name: 'Apply change' })).toBeNull();
    expect(pipelines().filter((clean) => JSON.stringify(clean) !== '[]' && JSON.stringify(clean) !== JSON.stringify([saved]))).toEqual([]);
    const codes = screen.getByRole('textbox', { name: 'Add a code that stands for missing' }).parentElement;
    for (const chip of [...(codes?.querySelectorAll('.chip button') ?? [])]) await user.click(chip);
    await user.type(screen.getByRole('textbox', { name: 'Add a code that stands for missing' }), typed.map((code) => `${code}{Enter}`).join(''));
    expect(codeChips()).toEqual(chips);
    expect(screen.queryByRole('button', { name: 'Apply change' })).toBeNull();
  });

  test('previews the draft in the block’s place before anything is applied or logged', async () => {
    const user = userEvent.setup();
    open([rename, filter], [thread('educ', 'lwage')], [look]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: /^Filter/ }));
    const value = await screen.findByRole('textbox', { name: 'Value' });
    await user.clear(value);
    await user.type(value, '15');
    await waitFor(() => {
      expect(pipelines()).toContainEqual([rename, { ...filter, params: { ...filter.params, value: 15 } }]);
    });
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('after a look, Apply asks rule 3’s question first, and Cancel commits nothing', async () => {
    const user = userEvent.setup();
    open([rename, filter], [thread('educ', 'lwage')], [look]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: /^Filter/ }));
    const value = await screen.findByRole('textbox', { name: 'Value' });
    await user.clear(value);
    await user.type(value, '15');
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(screen.queryByRole('alertdialog')?.textContent ?? '').toContain('sample change');
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store.actions.changeClean).not.toHaveBeenCalled();
  });

  test('a new filter on the outcome shows the selection warning before it is added', async () => {
    const user = userEvent.setup();
    open([rename], [thread('wage', 'educ')]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Filter/ }));
    await user.click(await screen.findByRole('combobox', { name: 'Column' }));
    await user.click(await screen.findByRole('option', { name: 'hourly_wage' }));
    await user.type(screen.getByRole('textbox', { name: 'Value' }), '20');
    expect(screen.queryByText(/This filter is on an estimand’s outcome/)).not.toBeNull();
  });

  test('a filter value stays text on a column of text', async () => {
    const user = userEvent.setup();
    said.text = ['educ'];
    open([]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Filter/ }));
    await user.click(await screen.findByRole('combobox', { name: 'Column' }));
    await user.click(await screen.findByRole('option', { name: 'educ' }));
    await user.type(screen.getByRole('textbox', { name: 'Value' }), '01');
    await waitFor(() => {
      expect(pipelines()).toContainEqual([{ id: expect.any(String) as unknown, enabled: true, kind: 'filter', params: { column: 'educ', op: '==', value: '01' } }]);
    });
  });
});

describe('a refused pipeline change', () => {
  test('says why in the Pipeline card with no editor open, also after rule 3’s question, and the pipeline stays', async () => {
    const user = userEvent.setup();
    store.actions.changeClean.mockImplementation(() => Promise.reject(new Error('The data has no column called hourly_wage.')));
    const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };
    open([rename, filter], [thread('educ', 'lwage')], [look]);
    show(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('switch', { name: 'Filter: hourly_wage < 20' }));
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    const pipeline = screen.getByText('Pipeline').closest('section') ?? document.body;
    await waitFor(() => {
      expect(pipeline.textContent).toContain('no column called hourly_wage');
    });
    expect(screen.getByRole('switch', { name: 'Filter: hourly_wage < 20' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('Summary', () => {
  test.each([
    [50, false],
    [51, true],
  ])('a column with %i categories asks first: %s', async (categories, asks) => {
    said.categories = categories;
    open([]);
    show(<Summary dataset={hash} />);
    await screen.findAllByText('c0').catch(() => null);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: `Show all ${String(categories)}` }) !== null).toBe(asks);
      expect(screen.queryAllByText('c49').length > 0).toBe(!asks);
    });
  });

  test('long names are cut to a cap in the statistics, the correlations and the distribution picker, each keeping its whole name in a tooltip', async () => {
    const long = 'household_income_reported_by_the_main_respondent_in_euros';
    columns = [long, 'lwage', 'educ'];
    open([]);
    show(<Summary dataset={hash} />);
    const table = await waitFor(() => {
      const found = document.querySelector('.su-corr table');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    for (const name of [...table.querySelectorAll('.su-name')]) expect(name.getAttribute('title')).toBe(name.textContent);
    expect(table.querySelectorAll('.su-name')).toHaveLength(6);
    const stats = await waitFor(() => {
      const cells = [...document.querySelectorAll('.su-stats tbody td:first-child')];
      expect(cells).toHaveLength(3);
      return cells;
    });
    expect(stats.map((cell) => [cell.querySelector('.su-name')?.getAttribute('title'), cell.textContent])).toEqual(columns.map((c) => [c, c]));
    expect((await screen.findByRole('combobox', { name: 'Column to show' })).getAttribute('title')).toBe(long);
  });

  test('leads with the outcome against the variable of interest and their raw correlation, with no look', async () => {
    open([], [thread('lwage', 'educ')]);
    show(<Summary dataset={hash} />);
    await waitFor(() => {
      expect(screen.getByText(/Raw correlation/).textContent).toContain('0.406');
    });
    expect(screen.getByRole('combobox', { name: 'Vertical axis' }).textContent).toContain('lwage');
    expect(screen.getByRole('combobox', { name: 'Horizontal axis' }).textContent).toContain('educ');
    expect(store.requests.some((r) => r.type === 'summarize' && JSON.stringify(r.payload.scatter) === JSON.stringify([['educ', 'lwage']]))).toBe(true);
    await act(() => Promise.resolve());
  });

  /** The columns the last correlation table asked of the engine; a step that comes back first asks with its kept frame. */
  const table = () => store.requests.filter((r) => r.type === 'summarize' && (r.payload.scatter as unknown[]).length === 0 && (r.payload.correlate as string[]).length > 0).at(-1)?.payload.correlate;

  test('with no estimand naming both, no pair leads and the correlation table starts with the first six number columns the chooser offers', async () => {
    columns = ['a', 'name', 'b', 'c', 'd', 'e', 'f', 'g'];
    said.text = ['name'];
    open([]);
    show(<Summary dataset={hash} />);
    expect(await screen.findByText('Summary statistics')).toBeTruthy();
    expect(screen.queryByText(/Raw correlation/)).toBeNull();
    await waitFor(() => {
      expect(table()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });
    expect(screen.getByRole('button', { name: 'Columns to correlate' }).textContent).toContain('6 columns');
  });

  test('with fewer than six number columns it takes them all, with none it asks for a choice', async () => {
    open([]);
    const { unmount } = show(<Summary dataset={hash} />);
    await waitFor(() => {
      expect(table()).toEqual(WAGE);
    });
    unmount();
    said.text = [...WAGE];
    open([]);
    places++;
    store.requests = [];
    show(<Summary dataset={hash} />);
    expect(await screen.findByText('Choose columns to correlate.')).toBeTruthy();
  });

  test('while the dataset’s columns load, the card shows its skeleton, not the request to choose', async () => {
    open([]);
    const fresh = 'd'.repeat(64);
    const [dataset] = store.session?.project.datasets ?? [];
    if (dataset) dataset.meta = { ...dataset.meta, hash: fresh };
    show(<Summary dataset={fresh} />);
    expect(screen.queryByText('Choose columns to correlate.')).toBeNull();
    await waitFor(() => {
      expect(table()).toEqual(WAGE);
    });
  });

  test('the user’s own choice holds, an empty one too, also on coming back', async () => {
    const user = userEvent.setup();
    columns = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    open([]);
    const first = show(<Summary dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Columns to correlate' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'b' }));
    await waitFor(() => {
      expect(table()).toEqual(['a', 'c', 'd', 'e', 'f']);
    });
    first.unmount();
    store.requests = [];
    const again = show(<Summary dataset={hash} />);
    await waitFor(() => {
      expect(table()).toEqual(['a', 'c', 'd', 'e', 'f']);
    });
    await user.click(await screen.findByRole('button', { name: 'Columns to correlate' }));
    for (const name of ['a', 'c', 'd', 'e', 'f']) await user.click(await screen.findByRole('menuitemcheckbox', { name }));
    await user.keyboard('{Escape}');
    again.unmount();
    store.requests = [];
    show(<Summary dataset={hash} />);
    expect(await screen.findByText('Choose columns to correlate.')).toBeTruthy();
    expect(table()).toBeUndefined();
  });

  test.each([
    ['has no values', { count: 0, missing: 3, min: null, max: null }, 'educ has no values to plot.'],
    ['holds an infinite value', { mean: null, sd: null, max: null }, 'educ holds an infinite value. Mark it as missing in Clean to plot it.'],
  ])('a pair with a column that %s says so in place of its plot', async (_, stats, reason) => {
    said.stats = { educ: stats };
    open([], [thread('lwage', 'educ')]);
    show(<Summary dataset={hash} />);
    await waitFor(() => { expect(screen.getByRole('region', { name: 'The outcome against the variable of interest' }).textContent).toContain(reason); });
    expect(screen.queryByText(/Raw correlation/)).toBeNull();
  });

  test('a column of whole numbers shows its quantiles without decimals, a column of years without a separator, in the table and its expanded view', async () => {
    const user = userEvent.setup();
    const quantiles = { min: 1976, q1: 1977.5, median: 1979, q3: 1981, max: 1983, histogram: { edges: [1976, 1979.5, 1983], counts: [1, 2], shares: [1 / 3, 2 / 3] } };
    said.stats = { wage: { ...quantiles, mean: 1980, sd: 2, whole: true }, lwage: { ...quantiles, mean: 1980, sd: 2 }, educ: { mean: 1500, sd: 9, min: 0, q1: 2, median: 2.5, q3: 4000, max: 123456, whole: true } };
    open([]);
    show(<Summary dataset={hash} />);
    const table = within(await screen.findByRole('group', { name: 'Summary statistics' }));
    const row = (name: string, inside = table) => [...(inside.getByRole('cell', { name }).closest('tr')?.cells ?? [])].slice(3).map((cell) => cell.textContent);
    await waitFor(() => { expect(row('wage')).toEqual(['1980.000', '2.000', '1976', '1977.500', '1979', '1981', '1983']); });
    expect(row('lwage')).toEqual(['1,980.000', '2.000', '1,976.000', '1,977.500', '1,979.000', '1,981.000', '1,983.000']);
    expect(row('educ')).toEqual(['1,500.000', '9.000', '0', '2', '2.500', '4,000', '123,456']);
    await user.click(screen.getByRole('button', { name: 'Expand Summary statistics' }));
    const expanded = within(await screen.findByRole('dialog'));
    expect(row('wage', expanded)).toEqual(['1980.0000', '2.0000000', '1976', '1977.5000', '1979', '1981', '1983']);
  });

  test('the charts write a column’s values as the table does, the ends of an axis short and beside the plot', async () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly drawn: (entries: object[]) => void) {}
      observe() { this.drawn([{ contentRect: { width: 600, height: 300 } }]); }
      disconnect() { /* nothing is observed after it */ }
    });
    try {
      const user = userEvent.setup();
      const histogram = { edges: [1976, 1979.5, 1983], counts: [1, 2], shares: [1 / 3, 2 / 3] };
      said.stats = { wage: { min: 1976, max: 1983, whole: true, histogram }, lwage: { min: 123456789012, max: 123456989012, whole: true, histogram: { ...histogram, edges: [123456789012, 123456889012, 123456989012] } } };
      open([], [thread('lwage', 'wage')]);
      const { container } = show(<Summary dataset={hash} />);
      await screen.findByRole('img', { name: /^Scatter plot of lwage against wage/ });
      const ticks = [...container.querySelectorAll<HTMLElement>('.su-pair .tick')];
      expect(ticks.map((tick) => tick.textContent)).toEqual(['1976', '1983', '1.234568 × 10¹¹', '1.234570 × 10¹¹']);
      expect(parseFloat(ticks[2]?.style.width ?? '')).toBeGreaterThan(90);
      await user.click(screen.getByRole('combobox', { name: 'Column to show' }));
      await user.click(await screen.findByRole('option', { name: 'wage' }));
      const bars = await screen.findByRole('img', { name: 'Histogram of wage: 2 bins from 1976 to 1983' });
      expect([...bars.querySelectorAll('.tick')].map((tick) => tick.textContent)).toEqual(expect.arrayContaining(['1976', '1983']));
      await user.click(screen.getByRole('combobox', { name: 'Column to show' }));
      await user.click(await screen.findByRole('option', { name: 'lwage' }));
      const long = await screen.findByRole('img', { name: /^Histogram of lwage/ });
      expect([...long.querySelectorAll('.tick')].map((tick) => tick.textContent)).toEqual(expect.arrayContaining(['1.234568 × 10¹¹', '1.234570 × 10¹¹']));
      await user.click(screen.getByRole('combobox', { name: 'Column to show' }));
      await user.click(await screen.findByRole('option', { name: 'wage' }));
      await user.click(screen.getByRole('button', { name: /^Expand Distribution/ }));
      expect(within(await screen.findByRole('dialog')).getByText('1976 to 1979.5000')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a pair picked before the estimand named its own gives way to the estimand’s pair', async () => {
    const user = userEvent.setup();
    open([]);
    const { rerender } = show(<Summary dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Scatter plot of any pair' }));
    expect(await screen.findByRole('region', { name: 'Scatter plot' })).toBeTruthy();
    open([], [thread('lwage', 'educ')]);
    rerender(<Summary dataset={hash} />);
    const lead = await screen.findByRole('region', { name: 'The outcome against the variable of interest' });
    expect(within(lead).getByRole('combobox', { name: 'Vertical axis' }).textContent).toContain('lwage');
  });

  test.each([
    ['outside the first six, both lead and six in all', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'y', 'x'], [], thread('y', 'x'), ['y', 'x', 'a', 'b', 'c', 'd']],
    ['inside the first six, each comes once', ['a', 'x', 'b', 'c', 'y', 'd', 'e', 'f'], [], thread('y', 'x'), ['y', 'x', 'a', 'b', 'c', 'd']],
    ['with only the outcome named, the first six', ['a', 'b', 'c', 'd', 'e', 'f', 'y'], [], { ...thread('y', 'x'), estimand: { ...thread('y', 'x').estimand, focus: null } }, ['a', 'b', 'c', 'd', 'e', 'f']],
    ['a member the chooser does not offer is not chosen', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'y', 'x'], ['y'], thread('y', 'x'), ['x', 'a', 'b', 'c', 'd', 'e']],
  ])('the estimand’s pair %s in the correlation table’s start', async (_, names, text, named, expected) => {
    columns = names;
    said.text = text;
    open([], [named]);
    show(<Summary dataset={hash} />);
    await waitFor(() => {
      expect(table()).toEqual(expected);
    });
    expect(screen.getByRole('button', { name: 'Columns to correlate' }).textContent).toContain('6 columns');
  });

  test('does not show a stuck scatter card when an estimand’s outcome is no longer a number', async () => {
    said.text = ['lwage'];
    open([], [thread('lwage', 'educ')]);
    show(<Summary dataset={hash} />);
    await screen.findByRole('group', { name: 'Summary statistics' });
    expect(screen.queryByRole('region', { name: 'The outcome against the variable of interest' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Scatter plot of any pair' })).toBeTruthy();
  });

  test('every scrolling table, the correlation table’s corner and every expand button has a name that says what it is', async () => {
    open([], [thread('lwage', 'educ')]);
    show(<Summary dataset={hash} />);
    const correlations = await screen.findByRole('group', { name: 'Correlations' });
    expect((await within(correlations).findAllByRole('columnheader'))[0]?.getAttribute('aria-label')).toBe('Column');
    expect(within(screen.getByRole('group', { name: 'Summary statistics' })).getByRole('table')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Expand/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Expand lwage against educ', 'Expand Summary statistics', 'Expand Distribution of lwage', 'Expand Correlations']);
  });

  test('the distribution expands to every bar’s bounds, rows and share at 8 significant digits', async () => {
    const user = userEvent.setup();
    open([]);
    show(<Summary dataset={hash} />);
    const card = (await screen.findByText('Distribution')).closest('section') ?? document.body;
    await user.click(await within(card).findByRole('button', { name: /^Expand Distribution of / }));
    const view = await screen.findByRole('dialog');
    expect(view.textContent).toContain('1.0000000 to 2.0000000');
    expect(view.textContent).toContain('0.66666667');
  });
});

describe('Rows are: the panel line on Data (P2.2)', () => {
  const none = { count: 0, rows: [] };
  const balanced = { units: 545, rowsPerUnit: [8, 8, 8], noUnit: none, periods: { count: 8, balanced: true, repeats: none, noTime: none } };
  /** WAGEPAN's columns, declared as a panel or not. */
  const wagepan = (panel: { unit: string; time: string | null } | null, clean: CleanBlock[] = []) => {
    columns = ['nr', 'year', 'educ'];
    open(clean);
    const [dataset] = store.session?.project.datasets ?? [];
    if (dataset) dataset.panel = panel;
  };
  const line = () => screen.getByText('Rows are').parentElement?.textContent ?? '';
  const pick = async (user: ReturnType<typeof userEvent.setup>, picker: string, choice: string) => {
    await user.click(screen.getByRole('combobox', { name: picker }));
    await user.click(await screen.findByRole('option', { name: choice }));
  };
  const UNIT = 'Unit: the person, firm or country each row belongs to';
  const TIME = 'Time: the period of each row';
  /** The declaration once every change asked for so far has landed in turn on the one before it. */
  const landed = (start: Panel | null) =>
    store.actions.setPanel.mock.calls.reduce<Panel | null>((panel, [, change]) => (typeof change === 'function' ? change(panel) : change), start);

  test('names the pair the engine suggests, sets nothing by itself, and declares it on a press', async () => {
    const user = userEvent.setup();
    said.pair = { unit: 'nr', time: 'year' };
    wagepan(null);
    show(<Data dataset={hash} />);
    expect(await screen.findByRole('button', { name: 'Set as panel' })).toBeTruthy();
    expect(line()).toContain('nr and year together identify every row');
    expect(store.actions.setPanel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Set as panel' }));
    expect(store.actions.setPanel).toHaveBeenCalledExactlyOnceWith(hash, expect.anything());
    expect(landed(null)).toEqual({ unit: 'nr', time: 'year' });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Rows are' }));
    });
  });

  test('the pair is suggested again once the first data row changes (5.1)', async () => {
    said.pair = { unit: 'nr', time: 'year' };
    wagepan(null);
    const { rerender } = show(<Data dataset={hash} />);
    expect(await screen.findByRole('button', { name: 'Set as panel' })).toBeTruthy();
    const [dataset] = store.session?.project.datasets ?? [];
    if (dataset) dataset.meta = { ...dataset.meta, reading: { ...READING, firstRow: 3 } };
    rerender(<Data dataset={hash} />);
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Set as panel' })).toBeNull(); });
  });

  test('Set as panel leaves focus where the user has moved it meanwhile', async () => {
    const user = userEvent.setup();
    said.pair = { unit: 'nr', time: 'year' };
    const { promise, resolve } = Promise.withResolvers<undefined>();
    store.actions.setPanel.mockReturnValueOnce(promise);
    wagepan(null);
    show(<Data dataset={hash} />);
    await user.click(await screen.findByRole('button', { name: 'Set as panel' }));
    const source = screen.getByRole('textbox', { name: /Where is this data from/ });
    source.focus();
    await act(async () => {
      resolve(undefined);
      await promise;
    });
    expect(document.activeElement).toBe(source);
  });

  test('declares nothing before a unit is chosen, and keeps a time chosen first', async () => {
    const user = userEvent.setup();
    wagepan(null);
    show(<Data dataset={hash} />);
    await pick(user, 'Rows are', 'the same units over time');
    await pick(user, TIME, 'year');
    expect(store.actions.setPanel).not.toHaveBeenCalled();
    // Leaving the step and coming back keeps both choices (section 10).
    cleanup();
    show(<Data dataset={hash} />);
    expect(screen.getByRole('combobox', { name: 'Rows are' }).textContent).toBe('the same units over time');
    expect(screen.getByRole('combobox', { name: TIME }).textContent).toBe('year');
    await pick(user, UNIT, 'nr');
    expect(store.actions.setPanel).toHaveBeenCalledExactlyOnceWith(hash, expect.anything());
    expect(landed(null)).toEqual({ unit: 'nr', time: 'year' });
  });

  /** Each save waits for its turn to be settled; what lands is the line's panel from then on. */
  const savingInTurn = () => {
    const settles: ((error?: Error) => Promise<void>)[] = [];
    store.actions.setPanel.mockImplementation((_dataset, change) => {
      const { promise, resolve, reject } = Promise.withResolvers<undefined>();
      settles.push(async (error) => {
        const [dataset] = store.session?.project.datasets ?? [];
        if (!error && dataset) dataset.panel = typeof change === 'function' ? change(dataset.panel) : change;
        await act(async () => {
          if (error) reject(error);
          else resolve(undefined);
          await promise.catch(() => undefined);
        });
      });
      return promise;
    });
    return settles;
  };

  test.each([
    ['unit then time', [[UNIT, 'educ'], [TIME, 'none']]],
    ['time then unit', [[TIME, 'none'], [UNIT, 'educ']]],
  ] as const)('a unit and a time chosen while the first is still being saved both stand (%s)', async (_order, picks) => {
    const user = userEvent.setup();
    const settles = savingInTurn();
    wagepan({ unit: 'nr', time: 'year' });
    show(<Data dataset={hash} />);
    for (const [picker, choice] of picks) await pick(user, picker, choice);
    expect(landed({ unit: 'nr', time: 'year' })).toEqual({ unit: 'educ', time: null });
    for (const settle of settles) await settle();
  });

  test('a time chosen while the first unit is still being saved joins it, and one per unit chosen then removes both', async () => {
    const user = userEvent.setup();
    const settles = savingInTurn();
    wagepan(null);
    show(<Data dataset={hash} />);
    await pick(user, 'Rows are', 'the same units over time');
    await pick(user, UNIT, 'nr');
    await pick(user, TIME, 'year');
    expect(landed(null)).toEqual({ unit: 'nr', time: 'year' });
    await pick(user, 'Rows are', 'one per unit');
    expect(landed(null)).toBeNull();
    for (const settle of settles) await settle();
  });

  const panelIs = () => store.session?.project.datasets[0]?.panel;

  test('a time chosen while one per unit is being saved brings no panel back', async () => {
    const user = userEvent.setup();
    const settles = savingInTurn();
    wagepan({ unit: 'nr', time: 'year' });
    show(<Data dataset={hash} />);
    await pick(user, UNIT, 'educ');
    await pick(user, 'Rows are', 'one per unit');
    await pick(user, TIME, 'none');
    expect(landed({ unit: 'nr', time: 'year' })).toBeNull();
    for (const settle of settles) await settle();
  });

  test.each([['time', TIME, 'year', { unit: 'nr', time: 'year' }], ['one per unit', 'Rows are', 'one per unit', null]] as const)('%s chosen after leaving Data and coming back while the first unit is saved stands', async (_what, picker, choice, wanted) => {
    const user = userEvent.setup();
    const settles = savingInTurn();
    wagepan(null);
    show(<Data dataset={hash} />);
    await pick(user, 'Rows are', 'the same units over time');
    await pick(user, UNIT, 'nr');
    cleanup();
    show(<Data dataset={hash} />);
    await pick(user, picker, choice);
    expect(settles).toHaveLength(2);
    for (const settle of settles) await settle();
    expect(panelIs()).toEqual(wanted);
  });

  test('a first save landing keeps the time chosen since on the line, and once all have landed a time alone changes the panel saved', async () => {
    const user = userEvent.setup();
    const settles = savingInTurn();
    wagepan(null);
    const { rerender } = show(<Data dataset={hash} />);
    await pick(user, 'Rows are', 'the same units over time');
    await pick(user, UNIT, 'nr');
    await pick(user, TIME, 'year');
    await settles[0]?.();
    expect(screen.getByRole('combobox', { name: TIME }).textContent).toBe('year');
    await settles[1]?.();
    expect(panelIs()).toEqual({ unit: 'nr', time: 'year' });
    // Declared elsewhere since, so the unit of the last save says nothing any more.
    const [dataset] = store.session?.project.datasets ?? [];
    if (dataset) dataset.panel = null;
    rerender(<Data dataset={hash} />);
    await pick(user, 'Rows are', 'the same units over time');
    await pick(user, TIME, 'year');
    expect(settles).toHaveLength(2);
  });

  test('a refused time’s reason goes once another time is saved, and stays when only the unit is', async () => {
    const user = userEvent.setup();
    const settles = savingInTurn();
    wagepan(null);
    show(<Data dataset={hash} />);
    await pick(user, 'Rows are', 'the same units over time');
    await pick(user, TIME, 'educ');
    await pick(user, UNIT, 'nr');
    await pick(user, TIME, 'year');
    await settles[0]?.(new Error('educ can’t be the time column.'));
    expect(screen.getByRole('alert').textContent).toBe('educ can’t be the time column.');
    await settles[1]?.();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(panelIs()).toEqual({ unit: 'nr', time: 'year' });
    cleanup();
    settles.length = 0;
    wagepan({ unit: 'nr', time: 'year' });
    show(<Data dataset={hash} />);
    await pick(user, TIME, 'none');
    await pick(user, UNIT, 'educ');
    await settles[0]?.(new Error('The disk is full.'));
    await settles[1]?.();
    expect(screen.getByRole('alert').textContent).toBe('The disk is full.');
  });

  test('changes and removes a declaration, and says why the engine refused a time', async () => {
    const user = userEvent.setup();
    said.shape = balanced;
    wagepan({ unit: 'nr', time: 'year' });
    show(<Data dataset={hash} />);
    expect(await screen.findByText('545 units · 8 periods · balanced')).toBeTruthy();
    await pick(user, TIME, 'none');
    expect(landed({ unit: 'nr', time: 'year' })).toEqual({ unit: 'nr', time: null });
    store.actions.setPanel.mockRejectedValueOnce(new Error('educ can’t be the time column.'));
    await pick(user, TIME, 'educ');
    expect((await screen.findByRole('alert')).textContent).toBe('educ can’t be the time column.');
    await pick(user, 'Rows are', 'one per unit');
    expect(landed({ unit: 'nr', time: 'year' })).toBeNull();
  });

  test('an unbalanced panel shows its fewest, average and most rows per unit', async () => {
    said.shape = { ...balanced, rowsPerUnit: [3, 7.4403, 8], periods: { ...balanced.periods, balanced: false } };
    wagepan({ unit: 'nr', time: 'year' });
    show(<Data dataset={hash} />);
    expect(await screen.findByText('545 units · 8 periods · unbalanced')).toBeTruthy();
    const table = screen.getByRole('columnheader', { name: 'Rows per unit' }).closest('table') ?? document.body;
    expect([...table.querySelectorAll('tbody tr > *')].map((cell) => cell.textContent)).toEqual(['nr', '3', '7.4', '8']);
  });

  test('counts the rows that repeat a unit and period under their names now, says nothing of balance, and opens them in Clean', async () => {
    const user = userEvent.setup();
    said.shape = { ...balanced, noUnit: { count: 1, rows: [4] }, periods: { ...balanced.periods, balanced: false, repeats: { count: 12, rows: [0] }, noTime: { count: 3, rows: [1] } } };
    said.health = { ...healthy, missing: [{ column: 'educ', count: 1, rows: [0], handled: false }], repeats: { count: 12, rows: [0, 3738], handled: false } };
    wagepan({ unit: 'nr', time: 'year' }, [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'nr', to: 'person' } }]);
    show(<Data dataset={hash} />);
    expect(await screen.findByText('545 units · 8 periods')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Rows per unit' })).toBeNull();
    const text = document.body.textContent;
    expect(text).toContain('12 rows repeat a person and year. Fixed and random effects wait until no two rows share a person and year.');
    expect(text).toContain('3 rows have no year, so they can’t be checked for repeats.');
    expect(text).toContain('1 row has no person. Fixed and random effects leave it out.');
    await user.click(screen.getByRole('button', { name: 'See them in Clean' }));
    expect(store.actions.reach).toHaveBeenLastCalledWith({ screen: 'dataset', dataset: hash, step: 'clean' });
    const opened = () => {
      cleanup();
      render(
        <PlaceContext.Provider value={`project/dataset/${hash}/clean`}>
          <Clean dataset={hash} />
        </PlaceContext.Provider>,
      );
      return screen.findByRole('button', { name: /^12 rows repeat/ });
    };
    const finding = await opened();
    // The keyboard lands on it, this once.
    expect(document.activeElement).toBe(finding);
    expect(finding.textContent).toContain('12 rows repeat an nr and year · one row expected for each');
    expect(finding.getAttribute('aria-current')).toBe('true');
    expect(finding.closest('li')?.querySelectorAll('button')).toHaveLength(1);
    // Rows from as far down as row 3,739 leave the row numbers room for that one.
    expect(document.querySelector<HTMLElement>('.grid col')?.style.width).toBe('77px');
    await opened();
    expect(document.activeElement).toBe(document.body);
    // It leaves the keyboard where the user puts it while a pipeline not seen before is still being checked.
    wagepan({ unit: 'nr', time: 'year' }, [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'nr', to: 'worker' } }]);
    showRepeats(hash);
    const arriving = opened();
    const add = screen.getByRole('button', { name: 'Add a block' });
    add.focus();
    await arriving;
    expect(document.activeElement).toBe(add);
  });

  test('See them in Clean has the keyboard on the finding on a first visit too, when the step had it while the rows were checked', async () => {
    said.health = { ...healthy, repeats: { count: 12, rows: [0], handled: false } };
    wagepan({ unit: 'nr', time: 'year' }, [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'nr', to: 'someone' } }]);
    showRepeats(hash);
    render(
      <PlaceContext.Provider value={`project/dataset/${hash}/clean`}>
        <div className="work" tabIndex={-1} data-testid="step">
          <Clean dataset={hash} />
        </div>
      </PlaceContext.Provider>,
    );
    screen.getByTestId('step').focus();
    const finding = await screen.findByRole('button', { name: /^12 rows repeat/ });
    expect(document.activeElement).toBe(finding);
  });

  test('Summary says which columns never change within the unit, never of the unit itself', async () => {
    said.stats = { nr: { unitConstant: true }, educ: { unitConstant: true }, year: { unitConstant: false } };
    wagepan({ unit: 'nr', time: 'year' });
    show(<Summary dataset={hash} />);
    expect(await screen.findByText('never changes within nr')).toBeTruthy();
    expect(screen.getAllByText(/never changes within/)).toHaveLength(1);
    expect(screen.getByText('never changes within nr').closest('td')?.textContent).toBe('educnever changes within nr');
    expect(store.requests.find((r) => r.type === 'summarize' && 'unit' in r.payload)?.payload.unit).toBe('nr');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Expand Summary statistics' }));
    expect(within(await screen.findByRole('dialog')).getAllByText(/never changes within/).map((note) => note.textContent)).toEqual(['never changes within nr']);
  });
});
