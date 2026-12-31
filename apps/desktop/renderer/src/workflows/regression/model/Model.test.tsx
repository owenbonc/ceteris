// @vitest-environment jsdom
// Model over the real store and bridge, with the engine's far side faked: rule 5 in the page (criterion 7), building by
// keyboard (criterion 4), the HC3 column (criterion 6) and the specification test builder's terms.
import { READING } from '@ceteris/contracts/reading.test-util';
import { channels, type Channel, type CleanBlock, type FixedEffectsTerms, type FrameKey, type ModelSpec, type Project, type TermRecipe, type TestRequest } from '@ceteris/contracts';
import { confirmCard, draftOf } from '@ceteris/project';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { expectOff } from '../../../ui/tips.testing';
import type { Draft } from './draft';

const hash = 'a'.repeat(64);
const WAGE1 = [
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'tenure', kind: 'numeric' },
  { name: 'female', kind: 'binary' },
  { name: 'leduc', kind: 'log', recipe: { kind: 'log', inputs: ['educ'], params: {} } },
  { name: 'educ2', kind: 'numeric', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } } },
];
const yearDummy = (name: string, value: number) => ({ name, kind: 'binary', recipe: { kind: 'dummies', inputs: ['year'], params: { values: [value] } } });
/** WAGEPAN's shape: a unit, a time with its dummies in the file, and regressors that do and don't change within a unit. */
const PANEL = [
  { name: 'nr', kind: 'numeric' },
  { name: 'year', kind: 'numeric' },
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'union', kind: 'binary' },
  yearDummy('d81', 1981),
  yearDummy('d82', 1982),
];
let columns: { name: string; kind: string; recipe?: unknown }[] = WAGE1;
// Numbers rule 5 hides, each chosen so the form it shows in (section 10) can be searched for in the page.
const SECRET = {
  educ: 0.4321,
  educT: 43.21,
  educP: 0.03217,
  educCi: [0.3123, 0.5123],
  sq: -0.0004321,
  r2: 0.6543,
  adjR2: 0.6432,
  f: 65.43,
  turning: 12.34,
  reduced: 0.7171,
  reducedF: 81.81,
};
// 2SLS's reduced form, which rule 5 hides whole.
const reduced = ['0.717', '81.81', '0.0777', '0.078'];
const secrets = ['0.432', '43.21', '0.032', '0.312', '0.512', '0.00043', '0.6543', '0.6432', '65.43', '12.34'];

let n = 526;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// The pipelines with a Clean filter on, whose frames hold 100 rows fewer.
const filtered = new Set<string>();
// The pipelines with a Clean filter on female, whose estimates the engine refuses.
const refused = new Set<string>();
let explanations: 'concise' | 'detailed' = 'concise';
let written: Project | undefined;
let writes = 0;
/** Whether every project:write fails, as on a full disk. */
let unwritable = false;
let asked: { type: string; payload: Record<string, unknown> }[] = [];
// A request of this type held until the test lets it finish, to see the step while it runs.
let heldRequest: { type: string; until: Promise<unknown> } | null = null;
// The term whose numbers are the hidden SECRET ones: the variable of interest.
let focus = 'educ';
// The regressors the engine finds are exactly 0 and 1.
let zeroOne = ['female'];
let neverChanges = false;
// Whether the instruments' first-stage F is under 10.
let weak = false;
// What the engine says of an instrument as it is dropped, when it isn't null; estimate refuses wage whatever this says.
let verdict: ((instrument: string) => object | null) | null = null;
// Whether the instruments add up to the constant.
let withConstant = false;
// On a panel: the rows repeating a unit and period, the variables that never change within a unit, and what fixed effects can't hold.
let repeats = 0;
let constantWithin = ['educ'];
let unheld: FixedEffectsTerms = { neverChange: [], collinear: [] };
// The columns the engine finds are built from the variable of interest row by row, with no recipe recorded (5.1).
let inferred: string[] = [];
// While set, why the data can't give any test asked for.
let noTest: string | null = null;
// The units or clusters the engine counts under clustered SEs, and how many identify a test's 0/1 terms.
let clusters = 545;
let identifyingUnits: number | null = null;
const FAILS = { kind: 'bad-request' as const, message: 'Cluster-robust SEs need more clusters than slopes.' };
const NEVER = { kind: 'never-changes' as const, message: 'educ and female never change within a unit.', terms: ['educ', 'female'] };
const BAD_INSTRUMENT = { kind: 'bad-instrument' as const, message: "wage can't be an instrument. lwage is the log of wage, so the first stage would show the result that waits for the lock.", terms: ['wage'] };
const WITH_CONSTANT = { kind: 'collinear' as const, message: 'the intercept, female and tenure move together exactly.', terms: ['const', 'female', 'tenure'] };
const COLLINEAR_ONE = { kind: 'collinear' as const, message: 'tenure and exper move together exactly.', terms: ['tenure', 'exper'] };
const BAD_TERM = { kind: 'bad-instrument' as const, message: 'educ2 is built from educ, so it is endogenous too and needs its own instrument. Take it out, or estimate without instruments.', terms: ['educ2'] };
const REFUSED = { kind: 'bad-request' as const, message: 'female is the same for every row left.' };
function engine(type: string, payload: Record<string, unknown>): unknown {
  asked.push({ type, payload });
  switch (type) {
    case 'init':
      return {
        versions: {
          python: '3.14.2',
          pyodide: '314.0.8',
          numpy: '2',
          scipy: '1',
          pandas: '3',
          statsmodels: '0.14.6',
          patsy: '1',
        },
        loadMs: 1,
      };
    case 'loadDataset':
      return { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns };
    case 'applyPipeline': {
      if ((payload.clean as CleanBlock[]).some((b) => b.kind === 'filter' && b.enabled)) filtered.add(digest(payload.clean));
      if ((payload.clean as CleanBlock[]).some((b) => b.kind === 'filter' && b.enabled && b.params.column === 'female')) refused.add(digest(payload.clean));
      const terms = (payload.terms as { name: string }[]).map((t) => ({
        name: t.name,
        kind: 'numeric',
      }));
      return {
        meta: {
          name: 'wage1.csv',
          format: 'csv',
          rows: 526,
          hash,
          reading: READING,
          columns: [...columns, ...terms],
        },
        pipelineHash: digest(payload.clean),
        recipeHash: digest(payload.terms),
        effects: [],
        warnings: [],
      };
    }
    case 'estimate': {
      const spec = payload.spec as ModelSpec;
      if (spec.se === 'cluster' && spec.clusterBy === 'wage') return { failure: FAILS };
      if (refused.has((payload.key as FrameKey).pipeline)) return { failure: REFUSED };
      if (neverChanges) return { failure: NEVER };
      const kind = spec.estimator.kind;
      if (spec.estimator.kind === '2sls') {
        if (spec.estimator.instruments.includes('wage')) return { failure: BAD_INSTRUMENT };
        if (spec.regressors.includes('educ2')) return { failure: BAD_TERM };
        if (withConstant) return { failure: WITH_CONSTANT };
      }
      if (kind === 'fe' && unheld.neverChange.some((t) => spec.regressors.includes(t))) return { failure: { kind: 'never-changes', message: 'The first reason only.', terms: unheld.neverChange } };
      if (kind === 'fe' && unheld.collinear.some((set) => set.terms.every((t) => spec.regressors.includes(t)))) return { failure: { kind: 'collinear', message: 'The first reason only.', terms: unheld.collinear[0]?.terms } };
      const hc3 = (se: number) =>
        payload.smallSample && spec.se !== 'cluster'
          ? {
              hc3: {
                se: se * 1.1,
                t: 2.2,
                p: 0.04,
                ci: [0.01, 0.02] as [number, number],
              },
            }
          : {};
      const coef = (term: string) =>
        term === focus
          ? {
              term,
              estimate: SECRET.educ,
              se: 0.0074,
              classicalSe: 0.0072,
              t: SECRET.educT,
              p: SECRET.educP,
              ci: SECRET.educCi,
              ownSignificant: true,
              conclusion: { significant: true, borderline: false },
              ...hc3(0.0074),
            }
          : term === 'educsq' || term === 'educ2'
            ? {
                term,
                estimate: SECRET.sq,
                se: 0.00041,
                classicalSe: 0.0004,
                t: -5.719,
                p: 0.0002,
                ci: [-0.0031, -0.0015],
                ownSignificant: true,
                conclusion: { significant: true, borderline: false },
                ...hc3(0.00041),
              }
            : {
                term,
                estimate: 0.0268,
                se: 0.0052,
                classicalSe: 0.0051,
                t: 5.154,
                p: 0.0001,
                ci: [0.0166, 0.037],
                ownSignificant: true,
                conclusion: { significant: true, borderline: false },
                ...hc3(0.0052),
              };
      const onInstruments = (estimate: number) => (term: string) => ({ term, estimate, se: 0.0444, classicalSe: 0.0455, t: 7.111, p: 0.0001, ci: [0.111, 0.222], ownSignificant: true, conclusion: { significant: true, borderline: false } });
      const coefs = [...spec.regressors, ...(kind === 'fe' ? [] : ['const'])].map(coef);
      const rows = filtered.has((payload.key as FrameKey).pipeline) ? n - 100 : n;
      return {
        estimator: kind,
        ...(spec.estimator.kind === '2sls' && {
          firstStage: { coefs: ['const', ...spec.regressors.filter((t) => t !== 'educ'), ...spec.estimator.instruments].map(onInstruments(0.2681)), f: { stat: weak ? 4.95 : 49.53, p: 0.00001, df: [spec.estimator.instruments.length, 423], classical: { statistic: 55.4, df: [spec.estimator.instruments.length, 1423], p: 0.00001 } }, partialR2: 0.2076, weak },
          reducedForm: { coefs: ['const', ...spec.regressors.filter((t) => t !== 'educ'), ...spec.estimator.instruments].map(onInstruments(SECRET.reduced)), f: { stat: SECRET.reducedF, p: 0.0777, df: [spec.estimator.instruments.length, 423], classical: { statistic: SECRET.reducedF, df: [spec.estimator.instruments.length, 1423], p: 0.0777 } } },
        }),
        ...((kind === 'fe' || kind === 're') && { panel: { units: 545, rowsPerUnit: [8, 8, 8], belowMost: 0, singletons: 0, ...(kind === 'fe' ? { absorbed: 545 } : { r2: { within: 0.1, between: 0.2, overall: SECRET.r2 } }), unitShare: 0.5547 } }),
        n: rows,
        df: rows - coefs.length,
        rowsLost: {},
        coefs,
        binary: spec.regressors.filter((r) => zeroOne.includes(r)),
        ...(kind !== '2sls' && { r2: SECRET.r2 }),
        ...(kind === 'ols' && { adjR2: SECRET.adjR2 }),
        f: { stat: SECRET.f, p: 0.00001, df: [coefs.length - 1, rows - coefs.length], robust: true },
        seType: spec.se,
        ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy, clusters }),
        mde: { value: 0.0207, se: 0.0074, unit: 'level' },
      };
    }
    case 'panelShape': {
      const none = { count: 0, rows: [] };
      return { units: 545, rowsPerUnit: [8, 8, 8], noUnit: none, periods: { count: 3, balanced: repeats === 0, repeats: { count: repeats, rows: repeats > 0 ? [0] : [] }, noTime: none } };
    }
    case 'judgeInstrument': {
      const failure = verdict ? verdict(payload.instrument as string) : payload.instrument === 'wage' ? BAD_INSTRUMENT : null;
      return failure && { failure };
    }
    case 'fixedEffectsTerms':
      return unheld;
    case 'summarize':
      return {
        columns: (payload.columns as { name: string }[]).map(({ name }) =>
          name === 'year'
            ? { kind: 'categorical', name, count: 9, missing: 0, frequencies: [1982, 1980, 1981].map((value) => ({ value, count: 3, share: 1 / 3 })), unitConstant: false }
            : { kind: 'other', name, count: 9, missing: 0, unitConstant: constantWithin.includes(name) },
        ),
        correlations: { columns: [], matrix: [] },
        scatter: [],
      };
    case 'builtFromFocus':
      return { built: inferred.filter((name) => !(payload.released as string[]).includes(name)), releasable: [] };
    case 'runTest': {
      if (noTest) return { failure: { kind: 'no-test', message: noTest } };
      const test = payload.test as TestRequest;
      return {
        test: test.kind,
        statistic: 17.94,
        df: [2, 522],
        p: 0.00001,
        reading: 'tenure and tenursq matter together at the 5 percent level.',
        classical: { statistic: 19.32, df: [2, 522], p: 0.00001 },
        ...((payload.spec as ModelSpec).se === 'cluster' && { ...(test.kind === 'joint' && { terms: test.terms }), identifyingUnits }),
        conclusion: { significant: true, borderline: false },
      };
    }
    case 'helper':
      if ((payload.helper as { kind: string }).kind === 'interaction')
        // exact: the percent reading a logged outcome adds (5.7), as hidden as the effect it is built from.
        return {
          kind: 'interaction',
          form: focus === 'female' ? 'log-level' : 'level',
          effects: [0, 1].map((at) => ({
            at,
            estimate: 0.0123 + at,
            se: 0.001,
            ci: [0.0103 + at, 0.0143 + at],
            ...(focus === 'female' && { exact: { estimate: 77.77 + at, se: 0.1, ci: [77.5, 78.1] } }),
          })),
        };
      if ((payload.helper as { term: string }).term === 'lexper') return { kind: 'logs', form: 'level-log', effect: { estimate: 0.0055, se: 0.001, ci: [0.0035, 0.0075] } };
      return {
        kind: 'quadratic',
        form: 'level',
        at: 12.56,
        marginal: { estimate: 0.31, se: 0.01, ci: [0.29, 0.33] },
        turningPoint: { estimate: SECRET.turning, se: 1.1, ci: [10.1, 14.5] },
        sharePast: 0.4,
      };
    default:
      throw new Error(`not implemented: ${type}`);
  }
}

function fakeMain() {
  const answer = (channel: Channel): unknown => {
    switch (channel) {
      case 'settings:get':
        return { explanations, tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} };
      case 'sidebar:get':
        return { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };
      case 'project:recent':
      case 'project:archived':
      case 'groups:list':
      case 'project:recoverable':
        return [];
      default:
        return undefined;
    }
  };
  return {
    invoke(channel: Channel, input?: unknown) {
      const parsed = channels[channel].input.parse(input);
      if (channel === 'project:open') return Promise.resolve({ project: written, path: null, log: [], warnings: [], place: null });
      // The project as the store last wrote it, read here because the store's hooks need a component.
      if (channel === 'project:write' && unwritable) return Promise.reject(new Error('the disk is full'));
      if (channel === 'project:create' || channel === 'project:write') {
        written = (parsed as { project: Project }).project;
        writes += 1;
      }
      return Promise.resolve(channels[channel].output.parse(answer(channel)));
    },
    on: () => () => undefined,
  };
}

vi.mock('@ceteris/engine-bridge', async (original) => {
  const bridge = await original<typeof import('@ceteris/engine-bridge')>();
  return {
    ...bridge,
    createBridge: (options: Parameters<typeof bridge.createBridge>[0]) =>
      new bridge.Bridge({
        ...options,
        engine: {
          async request(type: string, payload: Record<string, unknown>) {
            const answer = engine(type, payload);
            if (type === heldRequest?.type) await heldRequest.until;
            if (answer && typeof answer === 'object' && 'failure' in answer) throw new bridge.EngineError(answer.failure as typeof FAILS);
            return answer;
          },
          cancel: () => undefined,
        } as never,
      }),
  };
});

let store: typeof import('../../../state');
let Model: typeof import('./Model').Model;
let ui: {
  TipProvider: typeof import('../../../ui/buttons').TipProvider;
  PlaceContext: typeof import('../../../ui/place').PlaceContext;
};

beforeEach(async () => {
  n = 526;
  focus = 'educ';
  neverChanges = false;
  weak = false;
  withConstant = false;
  verdict = null;
  columns = WAGE1;
  repeats = 0;
  constantWithin = ['educ'];
  unheld = { neverChange: [], collinear: [] };
  zeroOne = ['female'];
  inferred = [];
  explanations = 'concise';
  writes = 0;
  unwritable = false;
  asked = [];
  heldRequest = null;
  noTest = null;
  clusters = 545;
  identifyingUnits = null;
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no layout to scroll.
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.resetModules();
  store = await import('../../../state');
  ({ Model } = await import('./Model'));
  ui = {
    TipProvider: (await import('../../../ui/buttons')).TipProvider,
    PlaceContext: (await import('../../../ui/place')).PlaceContext,
  };
});

afterEach(() => {
  cleanup();
});

async function ready(): Promise<string> {
  await store.actions.start({
    question: 'Does schooling raise wages?',
    dataset: {
      file: { name: 'wage1.csv', format: 'csv', bytes: new Uint8Array([1]) },
    },
    groupId: null,
  });
  const threadId = written?.threads[0]?.id ?? '';
  await store.actions.changeTerms(hash, () => [
    {
      id: 'sq',
      name: 'educsq',
      kind: 'power',
      inputs: ['educ'],
      params: { power: 2 },
    },
  ]);
  await store.actions.editEstimand(threadId, {
    text: 'Does schooling raise wages?',
    outcome: { column: 'lwage' },
    focus: { column: focus },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  const [thread] = written?.threads ?? [];
  if (thread) await store.actions.setCard(threadId, () => confirmCard(thread));
  store.actions.navigate({ screen: 'estimand', threadId, step: 'model' });
  return threadId;
}

function show(threadId: string) {
  store.actions.navigate({ screen: 'estimand', threadId, step: 'model' });
  return render(
    <ui.TipProvider>
      <ui.PlaceContext value={`project/estimand/${threadId}/model`}>
        <Model threadId={threadId} />
      </ui.PlaceContext>
    </ui.TipProvider>,
  );
}

/** Everything the page holds: its text, every attribute value and so every accessible name. */
function page(): string {
  const parts = [document.body.textContent];
  for (const el of document.body.querySelectorAll('*')) for (const attr of el.attributes) parts.push(attr.value);
  return parts.join('\n');
}

const tray = () => screen.getByRole('group', { name: 'Variables not in the equation' });
const equation = () =>
  screen.getByRole('list', {
    name: 'Equation. Drop a variable here to add it',
  });
const said = () => document.querySelector('.model-said')?.textContent.trim();
const line = () =>
  within(equation())
    .getAllByRole('button')
    .map((b) => b.textContent);
const seChip = () => screen.getByRole('button', { name: /^Standard error type/ });
async function pickSe(...path: string[]) {
  const user = userEvent.setup();
  // A run's heading comes before its table, which carries the chip.
  await user.click(await screen.findByRole('button', { name: /^Standard error type/ }));
  for (const name of path.slice(0, -1)) await user.click(await screen.findByRole('menuitem', { name }));
  fireEvent.click(await screen.findByRole(path.length > 1 ? 'menuitem' : 'menuitemradio', { name: new RegExp(`^${path.at(-1) ?? ''}`) }));
}

async function add(name: string) {
  const user = userEvent.setup();
  within(tray())
    .getByRole('button', { name: `${name}. Enter adds it to the equation` })
    .focus();
  await user.keyboard('{Enter}');
}

async function estimate() {
  await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
  await screen.findByRole('table');
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const lost = async (kind: 'stopped' | 'cancelled' | 'internal' = 'stopped') => {
  const { EngineError } = await import('@ceteris/engine-bridge');
  return new EngineError({ kind, message: 'No answer came.' });
};
/** A rejection the engine's caller handles only once it asks. */
const failing = (error: Error) => {
  const { promise, reject } = Promise.withResolvers<never>();
  promise.catch(() => undefined);
  reject(error);
  return promise;
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const onScreen = (run: string) => waitFor(() => { expect(document.querySelector('.res-run')?.textContent).toMatch(run); });
/** Drags a chip onto another part of the step. jsdom lays nothing out: the equation's terms stand in a row, over the instruments row, over the tray. */
function drag(chip: HTMLElement, onto: HTMLElement) {
  const terms = within(equation()).getAllByRole('button');
  const at = (el: Element): [number, number] =>
    el.closest('.var-overlay') ?? el.querySelector(':scope > .var-overlay') ? at(chip) : el.closest('.tray') ? [0, 500] : el.closest('.iv-row') ? [0, 250] : terms.includes(el as HTMLElement) ? [200 * terms.indexOf(el as HTMLElement), 0] : [5000, 0];
  const boxes = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [x, y] = at(this);
    return { x, y, left: x, top: y, right: x + 100, bottom: y + 40, width: 100, height: 40, toJSON: () => ({}) };
  });
  const point = (el: Element, down = 10) => ({ clientX: at(el)[0] + 10, clientY: at(el)[1] + down });
  fireEvent.pointerDown(chip, { ...point(chip), isPrimary: true, button: 0 });
  fireEvent.pointerMove(document, point(chip, 30));
  fireEvent.pointerMove(document, point(onto));
  fireEvent.pointerUp(document, point(onto));
  boxes.mockRestore();
}
/** Longer than a drop takes to land. */
const landed = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));
const Said = () => <p data-testid="said">{store.useFailure()}</p>;

const row = () => screen.getByRole('group', { name: `Instruments for ${focus}` });
const chip = (name: string) => within(equation()).getByRole('button', { name: new RegExp(`^${name}[,.]`) });
/** From a regressor's details card, by keyboard. */
async function use(name: string) {
  chip(name).focus();
  await userEvent.keyboard('{Enter}');
  const button = await screen.findByRole('button', { name: `Use instruments for ${name}` });
  button.focus();
  await userEvent.keyboard('{Enter}');
  // The open row takes focus, on its slot.
  await waitFor(() => { expect(document.activeElement?.getAttribute('aria-label')).toMatch(new RegExp(`^Add an instrument for ${name}`)); });
}
/** Enter on a tray variable, which adds to the instruments once focus has been in their row. */
async function instrument(name: string) {
  within(tray()).getByRole('button', { name: `${name}. Enter adds it to the instruments for ${focus}` }).focus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => { expect(row().querySelector('.iv-judging')).toBeNull(); });
}

describe('Model', () => {
  test('rule 5: before the lock no hidden number is in the page; the lock fills them in; a changed model hides them again', async () => {
    const threadId = await ready();
    const shown = show(threadId);
    await add('educsq');
    await add('exper');
    await estimate();
    expect(page()).toContain('0.027');
    for (const secret of secrets) expect(page()).not.toContain(secret);
    const cells = (term: string) =>
      within(screen.getByRole('row', { name: new RegExp(`^${term} `) }))
        .getAllByRole('cell')
        .map((c) => c.textContent);
    expect(cells('educ')).toEqual(['shows at the lock', '0.007', '', '', '', '']);
    expect(cells('educsq')).toEqual(['shows at the lock', '0.00041', '', '', '', '']);

    const runId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, runId, []));
    shown.unmount();
    show(threadId);
    await waitFor(() => {
      expect(page()).toContain('12.34');
    });
    for (const secret of secrets) expect(page()).toContain(secret);

    await add('tenure');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(screen.getByText(/New model: its result for educ waits for the lock/)).toBeTruthy();
    });
    for (const secret of secrets) expect(page()).not.toContain(secret);
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBeNull();
    });
  });

  test('rule 5: a loaded square of the variable of interest shows no hidden number before the lock, in text, attributes or names', async () => {
    const threadId = await ready();
    show(threadId);
    await add('educ2');
    await add('exper');
    await estimate();
    expect(page()).toContain('0.027');
    for (const secret of secrets) expect(page()).not.toContain(secret);
    const cells = within(screen.getByRole('row', { name: /^educ2 / }))
      .getAllByRole('cell')
      .map((c) => c.textContent);
    expect(cells).toEqual(['shows at the lock', '0.00041', '', '', '', '']);
    expect(asked.filter((a) => a.type === 'helper').map((a) => a.payload.helper)).toContainEqual({ kind: 'quadratic', term: 'educ', square: 'educ2' });
  });

  test('builds by keyboard, each move announced, and the variable of interest stays put', async () => {
    show(await ready());
    await add('exper');
    expect(said()).toBe('Added exper to the equation.');
    await add('tenure');
    const user = userEvent.setup();
    within(equation())
      .getByRole('button', { name: /^tenure\./ })
      .focus();
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(said()).toBe('Moved tenure to place 2 of 3.');
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(
      within(equation())
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['educ', 'tenure', 'exper']);
    within(equation())
      .getByRole('button', { name: /^tenure\./ })
      .focus();
    await user.keyboard('{Delete}');
    expect(said()).toBe('Removed tenure from the equation.');
    expect(document.activeElement?.textContent).toBe('exper');
    within(equation()).getByRole('button', { name: 'educ, the variable of interest' }).focus();
    await user.keyboard('{Delete}');
    expect(
      within(equation()).getByRole('button', {
        name: 'educ, the variable of interest',
      }),
    ).toBeTruthy();
    await user.keyboard('/');
    await user.keyboard('ten{Enter}');
    expect(said()).toBe('Added tenure to the equation.');
  });

  test('the unsaved equation keeps its terms through a rename in a details card, and a deleted variable takes only its own chip', async () => {
    show(await ready());
    await add('educsq');
    await add('exper');
    await add('tenure');
    const user = userEvent.setup();
    await user.click(within(equation()).getByRole('button', { name: /^exper\./ }));
    const name = await screen.findByRole('textbox', { name: /^Name of exper/ });
    await user.clear(name);
    await user.type(name, 'experience{Enter}');
    await waitFor(() => {
      expect(line()).toEqual(['educ', 'educsq', 'experience', 'tenure']);
    });
    await user.keyboard('{Escape}');
    await user.click(within(equation()).getByRole('button', { name: /^educsq\./ }));
    expect(await screen.findByText('It leaves the equation too.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(line()).toEqual(['educ', 'experience', 'tenure']);
    });
  });

  test('a variable deleted in its details card leaves the focus to the tray’s next one, and any other close to the variable itself', async () => {
    show(await ready());
    const chip = (name: string) => within(tray()).getByRole('button', { name: new RegExp(`^${name}\\.`) });
    chip('exper').focus();
    await userEvent.keyboard(' ');
    await screen.findByRole('textbox', { name: /^Name of exper/ });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => { expect(document.activeElement).toBe(chip('exper')); });
    chip('educsq').focus();
    await userEvent.keyboard(' ');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => { expect(within(tray()).queryByRole('button', { name: /^educsq/ })).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(tray().querySelector('.var[tabindex="0"]')); });
  });

  test.each(['once it has opened again', 'while it is closing'])('a variable being checked as its project closes, let in %s, goes into nothing and says so (5.11)', async (when) => {
    const user = userEvent.setup();
    const view = show(await ready());
    render(<Said />);
    await user.click(screen.getByRole('button', { name: 'Build a new variable' }));
    await user.click(await screen.findByRole('tab', { name: 'Power' }));
    const form = within(screen.getByRole('tabpanel', { name: 'Power' }));
    await user.click(form.getByRole('combobox', { name: 'Variable to raise to the power' }));
    await user.click(await screen.findByRole('option', { name: /^exper/ }));
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'applyPipeline', until: gate.promise };
    const before = asked.length;
    await user.click(form.getByRole('button', { name: 'Add to tray' }));
    await waitFor(() => { expect(asked.slice(before).map((a) => a.type)).toContain('applyPipeline'); });
    heldRequest = null;
    const main = window.ceteris;
    const closing = Promise.withResolvers<undefined>();
    vi.stubGlobal('ceteris', { ...main, invoke: async (...call: Parameters<typeof main.invoke>) => {
      if (call[0] === 'project:close') await closing.promise;
      return main.invoke(...call);
    } });
    const closed = store.actions.closeProject();
    const answered = () => act(async () => { gate.resolve(undefined); await settle(); });
    if (when === 'while it is closing') await answered();
    closing.resolve(undefined);
    await act(() => closed);
    view.unmount();
    await act(() => store.actions.openProject('/projects/wages.ctrs'));
    await answered();
    expect(written?.datasets[0]?.terms.map((t) => t.name)).toEqual(['educsq']);
    expect(screen.getByTestId('said').textContent).toBe('The project was closed before this finished, so nothing was changed.');
  });

  test('the specification test builder never offers the variable of interest or a term built from it', async () => {
    show(await ready());
    await add('educsq');
    await add('exper');
    await add('tenure');
    await estimate();
    await userEvent.setup().click(
      screen.getByRole('button', {
        name: /Do several terms matter together/,
      }),
    );
    const builder = screen.getByRole('dialog', { name: 'New test' });
    const offered = within(within(builder).getByRole('group', { name: 'Terms' }))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(offered).toEqual(['exper', 'tenure']);
  });

  test('the specification test builder offers no term built from the variable of interest while the engine has yet to say which are (rule 5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'educsq', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }));
    vi.spyOn(store.actions, 'runView').mockReturnValue(new Promise(() => undefined));
    vi.spyOn(store.actions, 'hidden').mockReturnValue(new Promise(() => undefined));
    show(threadId);
    await userEvent.setup().click(await screen.findByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    expect(within(within(builder).getByRole('group', { name: 'Terms' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['exper', 'tenure']);
  });

  test('the specification test builder never offers a column the data show is built from the variable of interest, with no recipe recorded (rule 5, 5.1)', async () => {
    inferred = ['tenure'];
    show(await ready());
    await add('exper');
    await add('tenure');
    await estimate();
    await userEvent.setup().click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    const offered = within(within(builder).getByRole('group', { name: 'Terms' }))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(offered).toEqual(['exper']);
  });

  test('the HC3 column shows from the first model under 250 rows, never beside a clustered one', async () => {
    n = 187;
    show(await ready());
    await add('exper');
    await estimate();
    await waitFor(() => {
      expect(screen.getByRole('columnheader', { name: 'SE (HC3)' })).toBeTruthy();
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Standard error type: HC1/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Cluster by' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'female' }));
    await waitFor(() => {
      expect(screen.getByRole('columnheader', { name: 'SE (clustered)' })).toBeTruthy();
    });
    expect(screen.queryByRole('columnheader', { name: 'SE (HC3)' })).toBeNull();
  });

  test('terms built from the variable of interest stay at the front, so a keyboard move says what the line shows', async () => {
    show(await ready());
    await add('exper');
    await add('educsq');
    expect(line()).toEqual(['educ', 'educsq', 'exper']);
    within(equation())
      .getByRole('button', { name: /^educsq\./ })
      .focus();
    await userEvent.setup().keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(said()).toBe('Added educsq to the equation.');
    expect(line()).toEqual(['educ', 'educsq', 'exper']);
  });

  test('an unestimated draft starts again once the estimand changes its outcome or variable of interest', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await add('tenure');
    first.unmount();
    await store.actions.editEstimand(threadId, {
      text: 'Does experience raise wages?',
      outcome: { column: 'wage' },
      focus: { column: 'exper' },
      unit: 'person',
      reading: 'causal',
      expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
    });
    show(threadId);
    expect(line()).toEqual(['exper']);
    expect(within(equation()).getByText('wage')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('table');
    expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ outcome: 'wage', regressors: ['exper'] });
  });

  test('a Rename added after the starting run shows its new name in the line, and the next estimate sends it', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    first.unmount();
    await store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } }]);
    show(threadId);
    expect(line()).toEqual(['schooling', 'exper']);
    await add('tenure');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ regressors: ['schooling', 'exper', 'tenure'] });
    });
  });

  test('why the variable of interest has no estimate yet is taught only while the run on screen is not revealed', async () => {
    explanations = 'detailed';
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    expect(screen.getByText(/Why educ’s estimate isn’t in the table yet/)).toBeTruthy();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    await act(() => store.actions.unlock(threadId));
    first.unmount();
    show(threadId);
    await waitFor(() => {
      expect(page()).toContain('0.432');
    });
    expect(screen.queryByText(/Why educ’s estimate isn’t in the table yet/)).toBeNull();
  });

  test('5.1: a run’s readings keep the recipes its columns had when it was asked for, whatever they are named since', async () => {
    columns = [
      ...WAGE1,
      { name: 'lexper', kind: 'log', recipe: { kind: 'log', inputs: ['exper'], params: {} } },
      { name: 'tensq', kind: 'numeric', recipe: { kind: 'power', inputs: ['tenure'], params: { power: 2 } } },
    ];
    const threadId = await ready();
    const read = async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^Readings · 3/ }));
      expect(await screen.findByText(/^1% more exper: change in the outcome/)).toBeTruthy();
      expect(screen.getByText(/^Turning point of tenure/)).toBeTruthy();
    };
    const shown = show(threadId);
    for (const name of ['lexper', 'tenure', 'tensq']) await add(name);
    await estimate();
    await read();
    for (const name of ['lexper', 'tensq']) await act(() => store.actions.setColumnRecipe(hash, name, null));
    shown.unmount();
    show(threadId);
    await read();
  });

  test('a column once typed log of the variable of interest is pinned and never offered to a test, and gets no log reading as a level', async () => {
    const threadId = await ready();
    await store.actions.setColumnType(hash, 'leduc', { kind: 'numeric' });
    await store.actions.editEstimand(threadId, {
      text: 'Does schooling raise wages?',
      outcome: { column: 'wage' },
      focus: { column: 'educ' },
      unit: 'person',
      reading: 'causal',
      expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
    });
    show(threadId);
    await add('exper');
    await add('leduc');
    expect(line()).toEqual(['educ', 'leduc', 'exper']);
    await estimate();
    expect(asked.filter((a) => a.type === 'helper').map((a) => a.payload.helper)).not.toContainEqual({ kind: 'logs', term: 'leduc' });
    await userEvent.setup().click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    const offered = within(within(builder).getByRole('group', { name: 'Terms' }))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(offered).toEqual(['exper']);
  });

  test('the tooltip of the run on screen keeps a rename’s right-to-left name beside its arrow in order (section 10)', async () => {
    const threadId = await ready();
    show(threadId);
    await estimate();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'خبرة' } }]));
    await add('\u2068خبرة\u2069');
    await estimate();
    expect(document.querySelector('.res-run')?.getAttribute('title')).toMatch(/^Run 2: .*\u2068خبرة\u2069/);
  });

  test('a Clean change since the run on screen says so and offers Estimate; the old data reopens its run', async () => {
    const threadId = await ready();
    const setFilter = (enabled: boolean) =>
      act(() => store.actions.changeClean(hash, () => [{ id: 'f1', enabled, kind: 'filter', params: { column: 'wage', op: '>', value: 0 } }]));
    const rows = () => document.querySelector('.res-pairs dd')?.textContent;
    await setFilter(true);
    show(threadId);
    await add('exper');
    await estimate();
    expect(rows()).toBe('426');
    expect(screen.queryByText(/changed since Run/)).toBeNull();

    await setFilter(false);
    expect(screen.getByText(/Data changed since Run 1\. Showing Run 1\./)).toBeTruthy();
    for (const secret of secrets) expect(page()).not.toContain(secret);
    await estimate();
    await waitFor(() => {
      expect(rows()).toBe('526');
    });
    expect(written?.runs).toHaveLength(2);
    expect(screen.queryByText(/changed since Run/)).toBeNull();

    await setFilter(true);
    expect(screen.getByText(/Data changed since Run 2\./)).toBeTruthy();
    await estimate();
    await waitFor(() => {
      expect(rows()).toBe('426');
    });
    expect(written?.runs).toHaveLength(2);
    expect(document.querySelector('.res-run')?.textContent).toMatch(/^Run 1:/);
    expect(screen.queryByText(/changed since Run/)).toBeNull();
    expect(screen.getByRole('button', { name: /Next: Check/ })).toBeTruthy();
  });

  test('a changed equation on changed data is one notice; estimating a locked model on changed data unlocks it and keeps the locked run', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    const runId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, runId, []));
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'wage', op: '>', value: 0 } }]));
    show(threadId);
    await waitFor(() => {
      expect(screen.getByText(/Data changed since Run 1\./)).toBeTruthy();
    });
    expect(written?.threads[0]?.lockedRunId).toBe(runId);
    await add('tenure');
    expect(screen.getAllByText(/changed since Run 1/)).toHaveLength(1);
    expect(screen.getByText(/Equation and data changed since Run 1 \(\+ tenure\)\./)).toBeTruthy();
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.lock(threadId, runId, []));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBeNull();
    });
    expect(written?.runs.map((r) => r.id)).toContain(runId);
    await waitFor(() => {
      expect(document.querySelector('.res-run')?.textContent).toMatch(/^Run 2:/);
    });
    for (const secret of secrets) expect(page()).not.toContain(secret);
  });

  test('regressors that never change within a unit can each be left out of the equation, except the variable of interest (P2.2)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await add('female');
    neverChanges = true;
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Estimate' }));
    await screen.findByText(NEVER.message);
    expect(screen.getAllByRole('button', { name: /^Leave .* out$/ }).map((b) => b.textContent)).toEqual(['Leave female out']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Leave female out' }));
    await waitFor(() => {
      expect(line()).toEqual(['educ', 'exper']);
    });
    expect(screen.queryByText(NEVER.message)).toBeNull();
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Estimate' })); });
  });

  test('an estimate on changed data that fails leaves the lock as it was, from Estimate and from the SE chip (5.5)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    const runId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, runId, []));
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]));
    show(threadId);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Estimate' }));
    await screen.findByText(REFUSED.message);
    expect(written?.threads[0]?.lockedRunId).toBe(runId);
    const tries = asked.filter((a) => a.type === 'estimate').length;
    await pickSe('HC0');
    await waitFor(() => {
      expect(asked.filter((a) => a.type === 'estimate').length).toBeGreaterThan(tries);
    });
    await waitFor(() => {
      expect(seChip()).toHaveProperty('disabled', false);
    });
    expect(written?.threads[0]?.lockedRunId).toBe(runId);
    expect(written?.runs).toHaveLength(1);
  });

  test('an edit that leaves the locked equation as it was keeps the lock on changed data, until it is estimated (4.3, 5.5)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    await add('tenure');
    const runId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, runId, []));
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'wage', op: '>', value: 0 } }]));
    show(threadId);
    within(equation())
      .getByRole('button', { name: /^tenure\./ })
      .focus();
    await userEvent.setup().keyboard('{Delete}');
    expect(line()).toEqual(['educ', 'exper']);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(written?.threads[0]?.lockedRunId).toBe(runId);
  });

  test('a column the run doesn’t read renamed in Clean says nothing; one it reads says Data changed, the line under its new name (5.5)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'tenure_years' } }]));
    const quiet = show(threadId);
    expect(screen.queryByText(/changed since Run/)).toBeNull();
    expect(screen.getByRole('button', { name: /Next: Check/ })).toBeTruthy();
    quiet.unmount();
    await act(() => store.actions.changeClean(hash, (clean) => [...clean, { id: 'r2', enabled: true, kind: 'rename', params: { from: 'exper', to: 'experience' } }]));
    show(threadId);
    expect(line()).toEqual(['educ', 'experience']);
    expect(screen.getByText(/^Data changed since Run 1\. Showing Run 1\./)).toBeTruthy();
  });

  test('estimating the locked model after a Rename of a column it doesn’t read reopens the locked run and keeps the lock (5.5, 5.10)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    await add('tenure');
    await estimate();
    const [lockedId, otherId] = written?.runs.map((r) => r.id) ?? [];
    await act(() => store.actions.lock(threadId, lockedId ?? '', []));
    act(() => {
      store.actions.showRun(threadId, otherId ?? '');
    });
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'tenure_years' } }]));
    show(threadId);
    expect(line()).toEqual(['educ', 'exper', 'tenure_years']);
    within(equation())
      .getByRole('button', { name: /^tenure_years\./ })
      .focus();
    await userEvent.setup().keyboard('{Delete}');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(document.querySelector('.res-run')?.textContent).toMatch(/^Run 1:/);
    });
    expect(written?.threads[0]?.lockedRunId).toBe(lockedId);
    expect(written?.runs).toHaveLength(2);
    expect(screen.queryByText(/changed since Run/)).toBeNull();
  });

  test('a run shown after its variable of interest is renamed, or swapped with a control, keeps the focus row on its own focus (rule 5)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    first.unmount();
    const focusRow = async () => {
      await screen.findByRole('table');
      return [...(document.querySelector('tr.res-focus')?.querySelectorAll('td') ?? [])].map((c) => c.textContent);
    };
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } }]));
    const renamed = show(threadId);
    expect(await focusRow()).toEqual(['shows at the lock', '0.007', '', '', '', '']);
    renamed.unmount();
    await act(() =>
      store.actions.changeClean(hash, () => [
        { id: 'r1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'tmp' } },
        { id: 'r2', enabled: true, kind: 'rename', params: { from: 'exper', to: 'educ' } },
        { id: 'r3', enabled: true, kind: 'rename', params: { from: 'tmp', to: 'exper' } },
      ]),
    );
    show(threadId);
    expect(line()).toEqual(['exper', 'educ']);
    expect(await focusRow()).toEqual(['shows at the lock', '0.007', '', '', '', '']);
    expect(screen.getByText(/^Data changed since Run 1\./)).toBeTruthy();
    // The test builder offers the run's control, under its name in the run, never its variable of interest.
    await userEvent.setup().click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    const terms = within(within(builder).getByRole('group', { name: 'Terms' })).getAllByRole('button');
    expect(terms.map((b) => b.textContent)).toEqual(['exper']);
    await userEvent.setup().click(terms[0] as HTMLElement);
    await userEvent.setup().click(within(builder).getByRole('button', { name: /Run test/ }));
    await waitFor(() => {
      expect(asked.findLast((a) => a.type === 'runTest')?.payload.test).toEqual({ kind: 'joint', terms: ['exper'] });
    });
    for (const secret of secrets) expect(page()).not.toContain(secret);
  });

  test('after a Rename of a term, the SE chip estimates the model on screen under today’s names and offers no regressor to cluster by', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'exper', to: 'experience' } }]));
    show(threadId);
    await screen.findByRole('table');
    const user = userEvent.setup();
    await user.click(seChip());
    await user.click(await screen.findByRole('menuitem', { name: 'Cluster by' }));
    const menu = await screen.findByRole('menu', { name: 'Cluster by' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['female', 'wage', 'tenure', 'educ2']);
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    await pickSe('HC0');
    await waitFor(() => {
      expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ regressors: ['educ', 'experience'], estimator: { kind: 'ols' }, se: 'HC0' });
    });
  });

  test('a run clustered by a column renamed since says Data changed, not Equation, and the chip names its new name', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    await pickSe('Cluster by', 'female');
    await waitFor(() => {
      expect(seChip().getAttribute('aria-label')).toMatch(/female/);
    });
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'female', to: 'woman' } }]));
    show(threadId);
    await screen.findByRole('table');
    expect(seChip().getAttribute('aria-label')).toMatch(/woman/);
    expect(document.querySelector('.res-card .card-note-text')?.textContent).toMatch(/^Data changed since Run 2\./);
  });

  test('estimating the locked model after a Rename of a term it reads makes a new run and unlocks it (5.5)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    const lockedId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, lockedId, []));
    first.unmount();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'exper', to: 'experience' } }]));
    show(threadId);
    expect(screen.getByText(/^Data changed since Run 1\./)).toBeTruthy();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBeNull();
    });
    expect(written?.runs).toHaveLength(2);
    expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ regressors: ['educ', 'experience'] });
  });

  test('an estimate that unlocks a locked model shows its run though neither can be saved, and says so (5.11)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    first.unmount();
    show(threadId);
    await waitFor(() => {
      expect(page()).toContain('43.21');
    });
    unwritable = true;
    const { result } = renderHook(() => ({ session: store.useSession(), failure: store.useFailure() }));
    await pickSe('HC3');
    await waitFor(() => {
      expect(result.current.session?.project.threads[0]?.lockedRunId).toBeNull();
      expect(seChip().textContent).toContain('HC3');
    });
    expect(screen.getByText(/^Run \d:/).textContent).toMatch(/^Run 2:/);
    expect(result.current.failure).toContain('Ceteris couldn’t save the project');
  });

  test('estimating on the same data never unlocks: a locked estimand stays locked when another model is estimated', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    await add('tenure');
    const runId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, runId, []));
    first.unmount();
    show(threadId);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(written?.runs).toHaveLength(2);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(written?.threads[0]?.lockedRunId).toBe(runId);
  });

  test.each([
    ['the first Estimate', () => Promise.resolve()],
    ['Estimate on a changed equation', async () => {
      await estimate();
      await add('tenure');
    }],
  ])('%s keeps focus while it runs, says it is busy, and estimates once however often it is pressed', async (_, before) => {
    show(await ready());
    await add('exper');
    await before();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const from = asked.length;
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Estimate' });
    await user.click(button);
    expect(button.textContent).toBe('Estimating…');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button);
    await user.click(button);
    await user.keyboard('{Enter}');
    gate.resolve(undefined);
    await waitFor(() => {
      expect(document.querySelector('.res-run')?.textContent).toMatch(/^Run \d:/);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(asked.slice(from).filter((a) => a.type === 'estimate')).toHaveLength(1);
  });

  test('Run test keeps focus while the test runs and runs it once; Escape still closes the builder, and focus returns to what opened it', async () => {
    show(await ready());
    await add('exper');
    await add('tenure');
    await estimate();
    const opener = screen.getByRole('button', { name: /Do several terms matter together/ });
    const user = userEvent.setup();
    await user.click(opener);
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'runTest', until: gate.promise };
    const from = asked.length;
    const run = within(builder).getByRole('button', { name: /Run test/ });
    await user.click(run);
    expect(run.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(run);
    await user.click(run);
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'New test' })).toBeNull();
    expect(document.activeElement).toBe(opener);
    gate.resolve(undefined);
    await screen.findByText(/tenure and tenursq matter together/);
    expect(asked.slice(from).filter((a) => a.type === 'runTest')).toHaveLength(1);
  });

  test('5.5: a specification test the data can’t give is listed with its reason in place of its numbers, and the builder closes', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await add('tenure');
    await estimate();
    noTest = 'These terms vary too little to test them together.';
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    for (const term of ['exper', 'tenure']) await user.click(within(builder).getByRole('button', { name: term }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    const item = (await screen.findByText(noTest)).closest('li');
    expect(item?.querySelector('b')?.textContent).toBe('Do exper and tenure matter together?');
    expect(item?.querySelector('table')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'New test' })).toBeNull();
  });

  test('the SE type chip waits while a change is estimated; a failed change leaves the chip and the card on the run shown', async () => {
    show(await ready());
    await add('exper');
    await add('tenure');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const from = asked.length;
    await pickSe('HC0');
    const chip = seChip();
    await waitFor(() => {
      expect(chip.getAttribute('aria-disabled')).toBe('true');
    });
    expect(document.activeElement).toBe(chip);
    expect(chip.getAttribute('aria-description')).toBe('Estimating…');
    const user = userEvent.setup();
    await user.click(chip);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    gate.resolve(undefined);
    heldRequest = null;
    await waitFor(() => {
      expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    });
    expect(seChip().getAttribute('aria-disabled')).toBe('false');
    expect(asked.slice(from).filter((a) => a.type === 'estimate')).toHaveLength(1);

    await pickSe('Cluster by', 'wage');
    await screen.findByText(FAILS.message);
    expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    expect(screen.queryByText(/Equation changed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Next: Check' })).toBeTruthy();
  });

  test('why a model couldn’t be estimated goes once a term is added or left out', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    await pickSe('Cluster by', 'wage');
    await screen.findByText(FAILS.message);
    await add('tenure');
    expect(screen.queryByText(FAILS.message)).toBeNull();
  });

  test('why a model couldn’t be estimated never shows on an equation changed while it was estimated', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    await add('tenure');
    gate.resolve(undefined);
    heldRequest = null;
    await waitFor(() => {
      expect(seChip().getAttribute('aria-disabled')).toBe('false');
    });
    expect(screen.queryByText(FAILS.message)).toBeNull();
  });

  const estimates = () => asked.filter((a) => a.type === 'estimate').map((a) => a.payload.spec as ModelSpec);

  test('starting from another run while a model is estimated keeps that run’s terms and SE type for the next estimate (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'classical' } });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 3:');
    expect(line()).toEqual(['educ', 'exper']);
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    expect(document.querySelector('.res-run')?.textContent).toMatch('Run 1:');
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'HC1']);
  });

  test('an SE type picked just before starting from another run is the picked model’s alone (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'classical' } });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    show(threadId);
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC3');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 3:');
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    expect(document.querySelector('.res-run')?.textContent).toMatch('Run 1:');
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'HC3']);
  });

  test('a term added while an SE type is estimated is next estimated under that type (5.5)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await add('tenure');
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 2:');
    await estimate();
    await onScreen('Run 3:');
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['HC1', 'HC0', 'HC0']);
  });

  test.each(['stopped', 'cancelled', 'internal'] as const)('an estimate that ends with no answer (%s) once the equation was changed says so, naming its model, and Retry asks for that one (5.5, section 8)', async (kind) => {
    show(await ready());
    await add('exper');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await add('tenure');
    await act(async () => { gate.reject(await lost(kind)); });
    heldRequest = null;
    await settle();
    expect(document.querySelector('.card-note-warn')?.textContent).toContain('lwage on educ, exper (HC1 SEs): No answer came.');
    asked = [];
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 1:');
    expect(estimates()).toEqual([{ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' }]);
    expect(line()).toEqual(['educ', 'exper', 'tenure']);
    expect(document.querySelector('.card-note-warn')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Results' }));
  });

  test('a Retry refused for terms that move together puts focus on the line that says why (5.5)', async () => {
    show(await ready());
    await add('exper');
    await add('tenure');
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const { EngineError } = await import('@ceteris/engine-bridge');
    heldRequest = { type: 'estimate', until: failing(new EngineError(COLLINEAR_ONE)) };
    await user.click(retry);
    const line = (await screen.findByText(/move together exactly/)).closest('.card-note');
    await waitFor(() => { expect(document.activeElement).toBe(line); });
  });

  test('a Retry that gets its model puts focus on the results, and leaves it where the user has moved to (section 10)', async () => {
    show(await ready());
    const user = userEvent.setup();
    const retried = async () => {
      heldRequest = { type: 'estimate', until: failing(await lost()) };
      await user.click(screen.getByRole('button', { name: 'Estimate' }));
      const retry = await screen.findByRole('button', { name: 'Retry' });
      const gate = Promise.withResolvers<undefined>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await user.click(retry);
      heldRequest = null;
      return () => { gate.resolve(undefined); };
    };
    (await retried())();
    await onScreen('Run 1:');
    await waitFor(() => { expect(document.activeElement).toBe(document.querySelector('.res-card')); });
    await add('exper');
    const answer = await retried();
    await user.click(screen.getByRole('searchbox'));
    answer();
    await onScreen('Run 2:');
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  test('History’s start from a run, which takes its own button away, puts focus on the equation (section 10)', async () => {
    show(await ready());
    await estimate();
    await add('exper');
    await estimate();
    const start = await screen.findByRole('button', { name: 'Start the next change from Run 1' });
    start.focus();
    await userEvent.keyboard('{Enter}');
    expect(start.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Equation' }));
  });

  test.each([
    ['another run is locked', 1, 0],
    ['the first is locked, and the later run is the one started from', 0, 1],
  ])('a changed equation comes from the run it was started from while %s, which stays on screen as the change unlocks it (4.3, 5.10)', async (_, locked, from) => {
    const threadId = await ready();
    show(threadId);
    await estimate();
    await add('exper');
    await estimate();
    const ids = written?.runs.map((r) => r.id) ?? [];
    await act(() => store.actions.lock(threadId, ids[locked] ?? '', []));
    act(() => { store.actions.showRun(threadId, ids[locked] ?? ''); });
    await userEvent.click(await screen.findByRole('button', { name: `Start the next change from Run ${String(from + 1)}` }));
    await onScreen(`Run ${String(from + 1)}:`);
    await add('tenure');
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBeNull(); });
    await onScreen(`Run ${String(from + 1)}:`);
    await estimate();
    await onScreen('Run 3:');
    expect(written?.runs[2]?.parentId).toBe(ids[from]);
  });

  describe('a model comes from the run its equation was started from, whatever is on screen (4.3, 5.10)', () => {
    const user = userEvent.setup();
    const ids = () => written?.runs.map((r) => r.id) ?? [];
    const parents = () => written?.runs.map((r) => (r.parentId === undefined ? null : ids().indexOf(r.parentId) + 1));
    const startFrom = async (run: number) => { await user.click(await screen.findByRole('button', { name: `Start the next change from Run ${String(run)}` })); };
    const lock = (threadId: string, run: number) => act(() => store.actions.lock(threadId, ids()[run - 1] ?? '', []));
    const unlock = async () => {
      await user.click(screen.getByRole('button', { name: 'Unlock' }));
      await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBeNull(); });
    };
    /** Holds the next estimate until the returned answer. */
    const hold = () => {
      const gate = Promise.withResolvers<undefined>();
      heldRequest = { type: 'estimate', until: gate.promise };
      return async () => {
        heldRequest = null;
        gate.resolve(undefined);
        await settle();
      };
    };
    const twoRuns = async () => {
      const threadId = await ready();
      const step = show(threadId);
      await estimate();
      await add('exper');
      await estimate();
      await onScreen('Run 2:');
      return { threadId, step };
    };

    test('after Unlock has put the locked run back on screen', async () => {
      const { threadId } = await twoRuns();
      await lock(threadId, 2);
      await startFrom(1);
      await onScreen('Run 1:');
      await unlock();
      await onScreen('Run 2:');
      await add('tenure');
      await estimate();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 1]);
    });

    test('after a model being estimated then lands', async () => {
      await twoRuns();
      await add('tenure');
      const answer = hold();
      await user.click(screen.getByRole('button', { name: 'Estimate' }));
      await startFrom(1);
      await answer();
      await onScreen('Run 3:');
      await add('female');
      await estimate();
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 1]);
    });

    test('the one just estimated, though another was locked meanwhile and Unlock puts that one on screen', async () => {
      const { threadId } = await twoRuns();
      await add('tenure');
      const answer = hold();
      await user.click(screen.getByRole('button', { name: 'Estimate' }));
      await lock(threadId, 2);
      await answer();
      await onScreen('Run 3:');
      await unlock();
      await onScreen('Run 2:');
      await add('female');
      await estimate();
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 3]);
    });

    test('an SE type is a change of the run on screen, and leaves an equation started from another as it was', async () => {
      const { threadId } = await twoRuns();
      await lock(threadId, 2);
      await startFrom(1);
      await unlock();
      await onScreen('Run 2:');
      await pickSe('HC0');
      await onScreen('Run 3:');
      await add('tenure');
      await estimate();
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 1]);
      expect(written?.runs.map((r) => r.spec.se)).toEqual(['HC1', 'HC1', 'HC0', 'HC1']);
    });

    test('an equation only put in another order is its own too', async () => {
      const { threadId, step } = await twoRuns();
      await add('tenure');
      await estimate();
      await onScreen('Run 3:');
      step.unmount();
      await store.actions.openProject('wages.ctrs');
      await store.actions.lock(threadId, ids()[0] ?? '', []);
      store.actions.showRun(threadId, ids()[2] ?? '');
      show(threadId);
      await onScreen('Run 3:');
      within(equation()).getByRole('button', { name: /^tenure\./ }).focus();
      await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
      await unlock();
      await onScreen('Run 1:');
      await add('female');
      await estimate();
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 3]);
    });

    test('a robustness row’s equation comes from the locked model it was made under', async () => {
      const { threadId } = await twoRuns();
      await lock(threadId, 2);
      await act(() => store.actions.estimateAlternative(threadId, ids()[1] ?? '', { outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }, true));
      await startFrom(3);
      await onScreen('Run 2:');
      await add('female');
      await estimate();
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 2]);
    });

    test('Retry asks for its model as from the run it was first asked from', async () => {
      await twoRuns();
      const gate = Promise.withResolvers<never>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await pickSe('HC0');
      await startFrom(1);
      await act(async () => { gate.reject(await lost('cancelled')); });
      heldRequest = null;
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    const press = () => user.click(screen.getByRole('button', { name: 'Estimate' }));
    /** Use an instrument on Check, which shows the run. */
    const link = async (threadId: string, run: number) => {
      const { useInstrumentsLink } = await import('./instruments');
      act(() => { store.actions.navigate({ screen: 'estimand', threadId, step: 'check' }); });
      const held = renderHook(() => {
        const { project } = store.useSession() as { project: Project };
        return useInstrumentsLink(project, project.threads[0] as never, project.runs[run - 1] as never);
      });
      return () => { act(() => { held.result.current.open(focus); }); held.unmount(); };
    };
    const choose = async (name: string) => {
      await user.click(screen.getByRole('button', { name: /^(Estimator: |Choose estimator)/ }));
      fireEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(`^${name}`) }));
    };
    const onPanel = async () => {
      columns = PANEL;
      focus = 'union';
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
      show(threadId);
      await choose('Pooled OLS');
      await press();
      await onScreen('Run 1:');
      return threadId;
    };

    test('after Unlock, for an equation with nothing changed but its instruments', async () => {
      verdict = () => null;
      const threadId = await ready();
      show(threadId);
      await press();
      await onScreen('Run 1:');
      await use('educ');
      await instrument('tenure');
      const answer = hold();
      await press();
      await lock(threadId, 1);
      await answer();
      await onScreen('Run 2:');
      await unlock();
      await onScreen('Run 1:');
      await add('exper');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    test.each([['landed since', false], ['still being estimated', true]])('Use an instrument on Check keeps the equation’s own model, %s', async (_what, early) => {
      verdict = () => null;
      const threadId = await ready();
      const step = show(threadId);
      await press();
      await onScreen('Run 1:');
      await use('educ');
      await instrument('tenure');
      const answer = hold();
      await press();
      step.unmount();
      const open = await link(threadId, 1);
      if (early) {
        open();
        show(threadId);
        await answer();
        await onScreen('Run 2:');
      } else {
        await answer();
        open();
        show(threadId);
        await onScreen('Run 1:');
      }
      await instrument('female');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    test('Use an instrument on Check while a model of another estimator is estimated keeps the instruments and their estimator', async () => {
      verdict = () => null;
      const threadId = await onPanel();
      await add('exper');
      await choose('Fixed effects');
      const answer = hold();
      await press();
      cleanup();
      (await link(threadId, 1))();
      show(threadId);
      await instrument('educ');
      await answer();
      await onScreen('Run 2:');
      await press();
      await onScreen('Run 3:');
      expect(written?.runs.map((r) => r.spec.estimator.kind)).toEqual(['ols', 'fe', '2sls']);
      expect(parents()).toEqual([null, 1, 2]);
    });

    test('Retry’s model, with a term added while the first answer was awaited, and its SE type', async () => {
      const threadId = await ready();
      show(threadId);
      await press();
      await onScreen('Run 1:');
      const gate = Promise.withResolvers<never>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await pickSe('HC3');
      await add('exper');
      await act(async () => { gate.reject(await lost()); });
      heldRequest = null;
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await onScreen('Run 2:');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
      expect(written?.runs.map((r) => r.spec.se)).toEqual(['HC1', 'HC3', 'HC3']);
    });

    test('Retry’s fixed effects model, with a term added while the first answer was awaited', async () => {
      await onPanel();
      const gate = Promise.withResolvers<never>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await choose('Fixed effects');
      await add('exper');
      await act(async () => { gate.reject(await lost()); });
      heldRequest = null;
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await onScreen('Run 2:');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    /** Asks as ask does, and answers how to give it no answer. */
    const losing = async (ask: () => Promise<unknown>) => {
      const gate = Promise.withResolvers<never>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await ask();
      return async () => {
        await act(async () => { gate.reject(await lost()); });
        heldRequest = null;
      };
    };

    test('the one being estimated as Check opened Model for instruments, though the estimate before it got no answer', async () => {
      verdict = () => null;
      const threadId = await ready();
      const step = show(threadId);
      await press();
      await onScreen('Run 1:');
      await add('exper');
      const lose = await losing(press);
      await use('educ');
      await instrument('tenure');
      await lose();
      const answer = hold();
      await press();
      step.unmount();
      (await link(threadId, 1))();
      show(threadId);
      await answer();
      await onScreen('Run 2:');
      await instrument('female');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    test('Retry’s model for an equation only reordered since', async () => {
      const threadId = await ready();
      await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
      show(threadId);
      await onScreen('Run 1:');
      await (await losing(() => pickSe('HC3')))();
      chip('tenure').focus();
      await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      await onScreen('Run 2:');
      await add('female');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
      expect(written?.runs.map((r) => r.spec.se)).toEqual(['HC1', 'HC3', 'HC3']);
    });

    test('the SE type’s model that landed after Check opened Model for instruments on an equation left as it was', async () => {
      verdict = () => null;
      const threadId = await ready();
      const step = show(threadId);
      await press();
      await onScreen('Run 1:');
      const answer = hold();
      await pickSe('HC3');
      step.unmount();
      (await link(threadId, 1))();
      show(threadId);
      await instrument('tenure');
      await answer();
      await onScreen('Run 2:');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    test.each([['no model', true], ['its model', false]])('though Unlock puts another run on screen while another estimator is asked for, which gives %s', async (_what, none) => {
      verdict = () => null;
      const threadId = await onPanel();
      await add('exper');
      await press();
      await onScreen('Run 2:');
      await lock(threadId, 2);
      await startFrom(1);
      await onScreen('Run 1:');
      const answer = none ? await losing(() => choose('Fixed effects')) : hold();
      if (!none) await choose('Fixed effects');
      await unlock();
      await use(focus);
      await instrument('educ');
      await answer();
      if (!none) await onScreen('Run 3:');
      await press();
      await onScreen(none ? 'Run 3:' : 'Run 4:');
      expect(parents()).toEqual(none ? [null, 1, 1] : [null, 1, 1, 3]);
    });

    test.each([
      ['gives no model', 'and its instruments stay', 'none'],
      ['gives its model', 'with the SEs it was opened with', 'model'],
      ['gives its model on Retry', 'with the SEs it was opened with', 'retry'],
    ])('an instruments row that Check opened keeps its own estimator, though fixed effects asked for before %s, %s (P2.3)', async (_what, _too, gives) => {
      verdict = () => null;
      const threadId = await onPanel();
      await pickSe('HC3');
      await onScreen('Run 2:');
      const answer = gives === 'model' ? hold() : await losing(() => choose('Fixed effects'));
      if (gives === 'model') await choose('Fixed effects');
      cleanup();
      (await link(threadId, 2))();
      show(threadId);
      await answer();
      if (gives === 'retry') await user.click(await screen.findByRole('button', { name: 'Retry' }));
      if (gives !== 'none') await onScreen('Run 3:');
      await settle();
      chip(focus).focus();
      expect(row()).toBeTruthy();
      await user.keyboard('{Enter}');
      await user.click(await screen.findByRole('button', { name: 'Stop using instruments' }));
      await add('exper');
      await press();
      await onScreen(gives === 'none' ? 'Run 3:' : 'Run 4:');
      expect(written?.runs.at(-1)?.spec).toMatchObject({ estimator: { kind: 'ols' }, se: 'HC3' });
      expect(parents()?.at(-1)).toBe(gives === 'none' ? 2 : 3);
    });

    test('an estimator changed on the run on screen is a change of that run, though the equation was made the same from another', async () => {
      const threadId = await onPanel();
      await add('exper');
      await press();
      await onScreen('Run 2:');
      await lock(threadId, 2);
      await startFrom(1);
      await unlock();
      await onScreen('Run 2:');
      await add('exper');
      await choose('Fixed effects');
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    /** Leaves Model, which shows the run when the user is back on it. */
    const back = (threadId: string, run: number) => {
      cleanup();
      act(() => { store.actions.showRun(threadId, ids()[run - 1] ?? ''); });
      show(threadId);
    };

    test.each([
      ['a term was moved', async () => { chip('exper').focus(); await user.keyboard('{Alt>}{ArrowRight}{/Alt}'); }, ['educ', 'tenure', 'exper', 'female']],
      ['it was unlocked as it was', async (threadId: string) => { await lock(threadId, 2); await unlock(); }, ['educ', 'female']],
    ])('on a later visit that shows Run 1, after %s on Run 2', async (_what, change, regressors) => {
      const threadId = await ready();
      for (const terms of [['educ'], ['educ', 'exper', 'tenure']]) await store.actions.estimate(threadId, { outcome: 'lwage', regressors: terms, estimator: { kind: 'ols' }, se: { se: 'HC1' } });
      show(threadId);
      await onScreen('Run 2:');
      await change(threadId);
      back(threadId, 1);
      await onScreen('Run 1:');
      await add('female');
      await press();
      await onScreen('Run 3:');
      expect(written?.runs[2]?.spec.regressors).toEqual(regressors);
      expect(parents()?.[2]).toBe(regressors.includes('exper') ? 2 : 1);
    });

    test('the run on screen as another estimator was asked for, on a later visit that shows another', async () => {
      const threadId = await onPanel();
      await add('exper');
      await press();
      await onScreen('Run 2:');
      await lock(threadId, 2);
      await startFrom(1);
      await unlock();
      await add('exper');
      await (await losing(() => choose('Fixed effects')))();
      back(threadId, 1);
      await add('educ');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    test.each<[string, () => Promise<void>, string]>([
      ['started from another run', async () => { await startFrom(1); await add('educ'); }, 'ols'],
      ['given an instrument', async () => { await use(focus); await instrument('educ'); }, '2sls'],
    ])('fixed effects with no answer changes nothing of an equation %s meanwhile (5.5)', async (_what, change, kind) => {
      verdict = () => null;
      await onPanel();
      await add('exper');
      await press();
      await onScreen('Run 2:');
      const lose = await losing(() => choose('Fixed effects'));
      await change();
      await lose();
      await press();
      await onScreen('Run 3:');
      expect(written?.runs[2]?.spec.estimator.kind).toBe(kind);
    });

    test('Retry’s model takes with it the estimator that waited, and the lock it was chosen under (4.3)', async () => {
      const threadId = await onPanel();
      await add('exper');
      await press();
      await onScreen('Run 2:');
      await (await losing(() => choose('Fixed effects')))();
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      await onScreen('Run 3:');
      const { heldDraft } = await import('./useModelDraft');
      expect(heldDraft(`project/estimand/${threadId}/model`).grows).toEqual({ of: 0, from: ids()[2], chosen: null });
    });

    test('the run Check showed at the last Use an instrument, for an equation left as it was', async () => {
      verdict = () => null;
      const { threadId } = await twoRuns();
      cleanup();
      await store.actions.openProject('wages.ctrs');
      (await link(threadId, 1))();
      (await link(threadId, 2))();
      show(threadId);
      await instrument('tenure');
      await press();
      await onScreen('Run 3:');
      expect(written?.runs[2]?.spec.regressors).toEqual(['educ', 'exper']);
      expect(parents()).toEqual([null, 1, 2]);
    });

    test('its last model’s SE type, once a model with the instruments from Check is estimated', async () => {
      verdict = () => null;
      const threadId = await ready();
      show(threadId);
      await press();
      await onScreen('Run 1:');
      cleanup();
      (await link(threadId, 1))();
      show(threadId);
      await instrument('tenure');
      await press();
      await onScreen('Run 2:');
      await pickSe('Classical');
      await onScreen('Run 3:');
      await add('exper');
      await press();
      await onScreen('Run 4:');
      expect(written?.runs.map((r) => r.spec.se)).toEqual(['HC1', 'HC1', 'classical', 'classical']);
      expect(parents()).toEqual([null, 1, 2, 3]);
    });

    test('the run Model opened on, though Unlock brings the locked one back before anything is changed', async () => {
      const { threadId } = await twoRuns();
      cleanup();
      await store.actions.openProject('wages.ctrs');
      await lock(threadId, 2);
      act(() => { store.actions.showRun(threadId, ids()[0] ?? ''); });
      show(threadId);
      await onScreen('Run 1:');
      await unlock();
      await onScreen('Run 2:');
      await add('tenure');
      await press();
      await onScreen('Run 3:');
      expect(written?.runs[2]?.spec.regressors).toEqual(['educ', 'tenure']);
      expect(parents()).toEqual([null, 1, 1]);
    });

    test('an equation edited on a run shown beside the locked one, though Unlock brings that one back', async () => {
      const { threadId } = await twoRuns();
      await add('tenure');
      cleanup();
      await store.actions.openProject('wages.ctrs');
      await lock(threadId, 1);
      act(() => { store.actions.showRun(threadId, ids()[1] ?? ''); });
      show(threadId);
      await onScreen('Run 2:');
      chip('exper').focus();
      await user.keyboard('{Delete}');
      await unlock();
      await onScreen('Run 1:');
      await add('female');
      await press();
      await onScreen('Run 3:');
      expect(parents()).toEqual([null, 1, 2]);
    });

    test('an estimator chosen for an equation started from another run waits with that start', async () => {
      await onPanel();
      await add('exper');
      await press();
      await onScreen('Run 2:');
      await add('educ');
      const answer = hold();
      await press();
      await startFrom(1);
      await answer();
      await onScreen('Run 3:');
      await add('educ');
      await choose('Fixed effects');
      await press();
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 1]);
    });

    test('the model just estimated, though its own answer was lost once it was kept', async () => {
      await twoRuns();
      await add('tenure');
      n = 240;
      heldRequest = null;
      const estimates = () => asked.filter((a) => a.type === 'estimate').length;
      const before = estimates();
      // The small-sample rule switches on, and the first refit it asks for gets no answer.
      const main = fakeMain();
      vi.stubGlobal('ceteris', {
        ...main,
        invoke: (channel: Channel, input?: unknown) => {
          if (channel === 'project:write' && estimates() > before) heldRequest = { type: 'estimate', until: failing(new Error('gone')) };
          return main.invoke(channel, input);
        },
      });
      await user.click(screen.getByRole('button', { name: 'Estimate' }));
      await settle();
      heldRequest = null;
      await onScreen('Run 3:');
      await add('female');
      await user.click(screen.getByRole('button', { name: 'Estimate' }));
      await onScreen('Run 4:');
      expect(parents()).toEqual([null, 1, 2, 3]);
    });
  });

  test('an answer leaves focus on the equation the user has started from another run since (5.5, section 10)', async () => {
    show(await ready());
    await estimate();
    await add('exper');
    await estimate();
    await add('tenure');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    heldRequest = null;
    gate.resolve(undefined);
    await onScreen('Run 3:');
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Equation' }));
  });

  test('why the engine refused the terms leaves focus on Estimate, and its line hands focus back there with the term it leaves out (5.5, section 10)', async () => {
    show(await ready());
    await add('exper');
    await add('tenure');
    const { EngineError } = await import('@ceteris/engine-bridge');
    heldRequest = { type: 'estimate', until: failing(new EngineError(COLLINEAR_ONE)) };
    await userEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByText(/move together exactly/);
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Estimate' }));
    await userEvent.click(screen.getByRole('button', { name: 'Leave tenure out' }));
    expect(screen.queryByText(/move together exactly/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Estimate' }));
  });

  test('a refusal that comes once Model was left and opened again takes focus only from where the app left it (5.5, section 10)', async () => {
    const { EngineError } = await import('@ceteris/engine-bridge');
    const threadId = await ready();
    const step = show(threadId);
    await add('exper');
    await add('tenure');
    const comesBack = async (left: ReturnType<typeof show>) => {
      const gate = Promise.withResolvers<never>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await userEvent.click(screen.getByRole('button', { name: 'Estimate' }));
      heldRequest = null;
      left.unmount();
      let back = left;
      act(() => { back = show(threadId); });
      return { back, refuse: async () => { await act(async () => { gate.reject(new EngineError(COLLINEAR_ONE)); await settle(); }); } };
    };
    const { back, refuse } = await comesBack(step);
    await refuse();
    expect(document.activeElement).toBe(screen.getByText(/move together exactly/).closest('.card-note'));
    const second = await comesBack(back);
    await userEvent.click(screen.getByRole('searchbox'));
    await second.refuse();
    expect(screen.getByText(/move together exactly/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  test('a model that lands once its question was changed and put back takes focus to its results (section 10)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    heldRequest = null;
    for (const column of ['tenure', 'educ']) await act(() => store.actions.editEstimand(threadId, { focus: { column } }));
    expect(line()).toEqual(['educ']);
    gate.resolve(undefined);
    await onScreen('Run 1:');
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Results' }));
  });

  test('an SE type whose model lands after a start from another run leaves the next Estimate its results to focus (section 10)', async () => {
    show(await ready());
    await estimate();
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await userEvent.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    heldRequest = null;
    gate.resolve(undefined);
    await onScreen('Run 3:');
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Equation' }));
    await add('tenure');
    await estimate();
    await onScreen('Run 4:');
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Results' }));
  });

  test('an SE type that got no answer is tried again by Retry, and the next change to the equation takes the notice away (5.5)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC0');
    await screen.findByText(/No answer came/);
    expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC1/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/No answer came/);
    heldRequest = null;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 2:');
    expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC2');
    await screen.findByText(/No answer came/);
    heldRequest = null;
    await add('tenure');
    expect(screen.queryByText(/No answer came/)).toBeNull();
  });

  test('a user who left Model reads there that the engine gave the estimate no answer, and finds Retry back on Model (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const over = () => screen.getByTestId('said').textContent;
    const first = show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    first.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });

    let back = first;
    act(() => { back = show(threadId); });
    expect(screen.getByRole('button', { name: 'Estimating…' }).getAttribute('aria-disabled')).toBe('true');
    back.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(over()).toBe('lwage on educ, exper (HC1 SEs): No answer came.');

    act(() => { show(threadId); });
    expect(over()).toBe('');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 1:');
  });

  test('a refusal that comes once the user has left Model is said over the step they are on, and never on Model later (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const over = () => screen.getByTestId('said').textContent;
    const step = show(threadId);
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(over()).toBe(`lwage on educ, exper (clustered by wage): ${FAILS.message}`);
    act(() => { show(threadId); });
    await onScreen('Run 1:');
    expect(document.querySelector('.card-note-warn')).toBeNull();

    await pickSe('Cluster by', 'wage');
    await waitFor(() => { expect(document.querySelector('.card-note-warn')?.textContent).toContain(FAILS.message); });
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    act(() => { store.actions.navigate({ screen: 'estimand', threadId, step: 'model' }); });
    expect(document.querySelector('.card-note-warn')).toBeNull();
  });

  test('a refusal of a model changed before the user left Model is said over the step too (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const step = show(threadId);
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    await add('tenure');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(screen.getByTestId('said').textContent).toBe(`lwage on educ, exper (clustered by wage): ${FAILS.message}`);
  });

  test('Retry of a model with another equation unlocks the locked estimand once it is estimated, and goes with a variable renamed since (4.3, 5.5)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimate();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC0');
    await screen.findByRole('button', { name: 'Retry' });
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    await act(() => store.actions.renameColumn(hash, 'exper', 'experience'));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await act(() => store.actions.changeClean(hash, () => []));
    heldRequest = null;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 2:');
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBeNull(); });
  });

  test('Retry of an Estimate beside the locked model leaves it locked, as that Estimate would have (5.5)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimate();
    await add('tenure');
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    const user = userEvent.setup();
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    await user.click(retry);
    await onScreen('Run 2:');
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
  });

  test.each([['not locked', false], ['locked', true]])('Retry of an SE type picked on a model %s leaves one locked since locked (5.5)', async (_what, before) => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimate();
    const lockOne = () => act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    if (before) await lockOne();
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC0');
    const retry = await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    if (before) await act(() => store.actions.unlock(threadId));
    await lockOne();
    await userEvent.setup().click(retry);
    await onScreen('Run 2:');
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
  });

  test('Retry of a model asked for on an equation left as it was comes from the run it was first asked from, though the user has moved on (5.5, 5.10)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await act(async () => { gate.reject(await lost('cancelled')); });
    heldRequest = null;
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Retry' }));
    await onScreen('Run 3:');
    expect(written?.runs[2]).toMatchObject({ parentId: written?.runs[1]?.id, spec: { regressors: ['educ', 'tenure'], se: 'HC0' } });
  });

  test('an SE type picked after starting from another run is the next estimate’s too (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'classical' } });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    show(threadId);
    await onScreen('Run 2:');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await pickSe('HC0');
    await onScreen('Run 3:');
    const { se } = written?.runs[2]?.spec ?? {};
    await add('female');
    await estimate();
    await onScreen('Run 4:');
    expect([se, written?.runs[3]?.spec.se]).toEqual(['HC0', 'HC0']);
  });

  test('why an estimate gave no model goes when the user starts from another run or closes the project (5.5)', async () => {
    const threadId = await ready();
    const run = (regressors: string[]) => store.actions.estimate(threadId, { outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await run(['educ', 'exper']);
    await run(['educ', 'tenure']);
    const step = show(threadId);
    await onScreen('Run 2:');
    const retry = () => screen.queryByRole('button', { name: 'Retry' });
    const lose = async () => {
      heldRequest = { type: 'estimate', until: failing(await lost()) };
      await act(() => run(['educ', 'exper', 'tenure']).catch(() => undefined));
      heldRequest = null;
      expect(retry()).not.toBeNull();
    };
    await lose();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    expect(retry()).toBeNull();
    await lose();
    step.unmount();
    await act(() => store.actions.openProject('wages.ctrs'));
    show(threadId);
    await onScreen('Run ');
    expect(retry()).toBeNull();
  });

  test.each([{ outcome: { column: 'wage' } }, { focus: { column: 'tenure' } }])('a first estimate with no answer has no Retry under another question (%j) (5.5)', async (question) => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    await act(() => store.actions.editEstimand(threadId, question));
    const thread = written?.threads[0];
    if (thread) await act(() => store.actions.setCard(threadId, () => confirmCard(thread)));
    expect(screen.getByRole('button', { name: 'Estimate' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.querySelector('.card-note-warn')?.textContent).toMatch(/No answer came\. It has no Retry, since the question has changed\.$/);
  });

  test('an estimate the log could not take can be asked for again (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    show(threadId);
    await add('exper');
    const main = fakeMain();
    vi.stubGlobal('ceteris', { ...main, invoke: (channel: Channel, input?: unknown) => (channel === 'project:appendLog' ? Promise.reject(new Error('the disk is full')) : main.invoke(channel, input)) });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await settle();
    expect(written?.runs).toEqual([]);
    expect(over()).toContain('the disk is full');
    expect(screen.getByRole('button', { name: 'Estimate' }).getAttribute('aria-disabled')).not.toBe('true');
  });

  const two = async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'classical' } });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    return threadId;
  };
  const over = () => screen.getByTestId('said').textContent;

  test('Retry of a model the user has moved on from leaves the SE type of the run they started from (5.5)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await act(async () => { gate.reject(await lost('cancelled')); });
    heldRequest = null;
    await settle();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 3:');
    await settle();
    expect(line()).toEqual(['educ', 'exper']);
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    // Run 1 (classical) should be reopened; instead a fourth run under HC1 is made.
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'HC1']);
  });

  test('an answer to a Model that was left keeps the SE type started from since on Model (5.5)', async () => {
    const threadId = await two();
    const first = show(threadId);
    await onScreen('Run 2:');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await onScreen('Run 1:');
    await add('female');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    first.unmount();
    const back = show(threadId);
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 2' }));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await onScreen('Run 3:');
    await settle();
    back.unmount();
    show(threadId);
    expect(line()).toEqual(['educ', 'tenure']);
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'classical']);
  });

  test('an estimate with no answer on Model leaves another notice over the step (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    show(threadId);
    await add('exper');
    act(() => { store.actions.fail(new Error('Ceteris couldn’t save the project: the disk is full.')); });
    expect(over()).toContain('disk is full');
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    expect(over()).toContain('disk is full');
    await add('tenure');
    expect(over()).toContain('disk is full');
  });

  test('one Stop that ends the shown run’s results and an estimate says so of the results too (section 8)', async () => {
    const threadId = await two();
    render(<Said />);
    const error = await lost('cancelled');
    const gate = Promise.withResolvers<never>();
    vi.spyOn(store.actions, 'runView').mockReturnValue(gate.promise);
    heldRequest = { type: 'estimate', until: gate.promise };
    show(threadId);
    await add('female');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(async () => { gate.reject(error); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(document.querySelector('.res-card')?.textContent).toContain('No answer came');
    expect(document.querySelector('.eq-line .card-note-warn')?.textContent).toContain('No answer came');
    expect(over()).toBe('');
  });

  /** Every estimate after the first gets no answer: the refits under the small-sample rule. */
  const refitsLost = async () => {
    let calls = 0;
    const gone = failing(await lost());
    heldRequest = { type: 'estimate', get until() { calls += 1; return calls === 1 ? Promise.resolve() : gone; } };
  };
  /** Run 1 of 300 rows, locked and on screen. */
  const lockedOne = async () => {
    n = 300;
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimate();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    return threadId;
  };

  test('Estimate on changed data unlocks the locked model though a refit under the small-sample rule gets no answer (5.5, rule 10)', async () => {
    await lockedOne();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'f', kind: 'filter', enabled: true, params: { column: 'exper', op: '>', value: 1 } }]));
    await refitsLost();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 2:');
    await settle();
    heldRequest = null;
    expect(written?.threads[0]?.lockedRunId).toBeNull();
  });

  test('an SE type picked on a locked model unlocks it though a refit under the small-sample rule gets no answer (4.3, rule 10)', async () => {
    await lockedOne();
    n = 200;
    await refitsLost();
    await pickSe('HC3');
    await onScreen('Run 2:');
    await settle();
    heldRequest = null;
    expect(written?.threads[0]?.lockedRunId).toBeNull();
    expect(written?.runs[1]?.parentId).toBe(written?.runs[0]?.id);
  });

  test('results that get no answer say so in their place, and Retry reads them again and keeps focus in the card (5.5, section 8)', async () => {
    const threadId = await two();
    render(<Said />);
    const error = await lost();
    const again = Promise.withResolvers<undefined>();
    const { runView } = store.actions;
    vi.spyOn(store.actions, 'runView').mockRejectedValueOnce(error).mockImplementation((id) => again.promise.then(() => runView(id)));
    // The hidden set asked for beside the results ends with them, and is said once.
    vi.spyOn(store.actions, 'hidden').mockRejectedValueOnce(error);
    show(threadId);
    const card = () => document.querySelector('.res-card') as HTMLElement;
    await settle();
    expect(card().textContent).toContain('No answer came.');
    expect(screen.queryByRole('button', { name: /classical SEs/ })).toBeNull();
    expect(screen.queryByLabelText('Loading results')).toBeNull();
    expect(over()).toBe('');
    await userEvent.setup().click(within(card()).getByRole('button', { name: 'Retry' }));
    expect(screen.getByLabelText('Loading results')).toBeTruthy();
    again.resolve(undefined);
    await within(card()).findByRole('table');
    expect(within(card()).getByRole('button', { name: 'Show classical SEs for comparison' })).toBeTruthy();
    expect(card().textContent).not.toContain('No answer came.');
    expect(document.activeElement).not.toBe(document.body);
  });

  test('an estimated model shows with its own answer, though reading its results again then gets none (section 8)', async () => {
    const threadId = await two();
    show(threadId);
    await screen.findByRole('table');
    await add('female');
    const again = Promise.withResolvers<never>();
    vi.spyOn(store.actions, 'runView').mockReturnValue(again.promise);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 3:');
    await screen.findByRole('table');
    await act(async () => { again.reject(await lost()); });
    await settle();
    expect(document.querySelector('.res-card table')).not.toBeNull();
    expect(document.querySelector('.res-card')?.textContent).not.toContain('No answer came');
  });

  test('the results on screen are the shown run’s alone: another’s are never under its name, nor a failure to read it (section 8)', async () => {
    const threadId = await two();
    const [one, second] = written?.runs ?? [];
    const { runView } = store.actions;
    const reads: { id: string; gate: PromiseWithResolvers<undefined> }[] = [];
    vi.spyOn(store.actions, 'runView').mockImplementation((id) => {
      const gate = Promise.withResolvers<undefined>();
      reads.push({ id, gate });
      return gate.promise.then(() => runView(id));
    });
    const error = await lost();
    const card = () => document.querySelector('.res-card') as HTMLElement;
    const start = (run: string | undefined) => act(async () => { store.actions.showRun(threadId, run ?? ''); await Promise.resolve(); });
    show(threadId);
    expect(reads.map((r) => r.id)).toEqual([second?.id]);
    await start(one?.id);
    act(() => { reads[1]?.gate.resolve(undefined); });
    await settle();
    expect(card().querySelector('table')?.textContent).toContain('exper');
    // Run 2's read, asked for before Run 1 was shown, fails late.
    act(() => { reads[0]?.gate.reject(error); });
    await settle();
    expect(card().querySelector('table')?.textContent).toContain('exper');
    // Run 2 again: until it is read, nothing of Run 1's stands under its name; then it fails with Run 1's view held.
    await start(second?.id);
    expect(card().querySelector('table')).toBeNull();
    act(() => { reads[2]?.gate.reject(error); });
    await settle();
    expect(within(card()).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('a look logged for the model on screen shows its result there (rule 5)', async () => {
    const threadId = await two();
    const [one, second] = written?.runs ?? [];
    await store.actions.lock(threadId, one?.id ?? '', []);
    store.actions.showRun(threadId, second?.id ?? '');
    show(threadId);
    await onScreen('Run 2:');
    await screen.findByRole('table');
    expect(page()).not.toContain('43.21');
    await act(() => store.actions.promote(threadId, one?.id ?? '', second?.id ?? ''));
    await waitFor(() => { expect(page()).toContain('43.21'); });
  });

  test('a view asked for before the look that answers after it takes nothing off the screen (rule 5)', async () => {
    const threadId = await two();
    const [one, second] = written?.runs ?? [];
    await store.actions.lock(threadId, one?.id ?? '', []);
    store.actions.showRun(threadId, second?.id ?? '');
    const masked = await store.actions.runView(second?.id ?? '');
    const late = Promise.withResolvers<typeof masked>();
    vi.spyOn(store.actions, 'runView').mockReturnValueOnce(late.promise);
    show(threadId);
    await act(() => store.actions.promote(threadId, one?.id ?? '', second?.id ?? ''));
    await waitFor(() => { expect(page()).toContain('43.21'); });
    await act(async () => { late.resolve(masked); await Promise.resolve(); });
    await settle();
    expect(page()).toContain('43.21');
  });

  test('beside another model on screen, the decision bar names the locked one (5.5)', async () => {
    const threadId = await two();
    const [one, second] = written?.runs ?? [];
    await store.actions.lock(threadId, one?.id ?? '', []);
    show(threadId);
    const note = () => document.querySelector('.decision-note')?.textContent;
    await waitFor(() => { expect(note()).toMatch(/^ ?Locked /); });
    act(() => { store.actions.showRun(threadId, second?.id ?? ''); });
    expect(note()).toMatch(/^ ?Run 1 locked /);
  });

  test('the builder closes with the run it asks on, so its failure and its next test are never another run’s (5.5)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'runTest', until: gate.promise };
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New test' }));
    const builder = () => screen.queryByRole('dialog', { name: 'New test' });
    await user.click(within(builder() as HTMLElement).getByRole('button', { name: 'tenure' }));
    await user.click(within(builder() as HTMLElement).getByRole('button', { name: /Run test/ }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await onScreen('Run 1:');
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(builder()?.textContent ?? '').not.toContain('No answer came');
  });

  test('an estimate with no answer says so though a variable it names was renamed meanwhile (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    show(threadId);
    await add('educsq');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.changeTerms(hash, (terms) => terms.map((t) => ({ ...t, name: 'educ_sq' }))));
    await act(async () => { gate.reject(await lost('cancelled')); });
    heldRequest = null;
    await settle();
    expect(`${over()}${document.querySelector('.card-note-warn')?.textContent ?? ''}`).toContain('No answer came');
  });

  test('a refusal said over another step goes with a term added back on Model (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const step = show(threadId);
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    gate.resolve(undefined);
    heldRequest = null;
    await settle();
    expect(over()).toContain(FAILS.message);
    act(() => { show(threadId); });
    await onScreen('Run 1:');
    await add('tenure');
    expect(over()).toBe('');
  });

  test('an SE type estimated for a model unlocked since leaves the model locked meanwhile (4.3, 5.5)', async () => {
    const threadId = await two();
    const [one, second] = written?.runs ?? [];
    await store.actions.lock(threadId, second?.id ?? '', []);
    show(threadId);
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.lock(threadId, one?.id ?? '', []));
    expect(written?.threads[0]?.lockedRunId).toBe(one?.id);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await waitFor(() => { expect(written?.runs).toHaveLength(3); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(one?.id);
  });

  test('a refusal of a model asked for on data changed since is not said on the new data (5.5)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]);
    const first = show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    first.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'clean' }); });
    await act(() => store.actions.changeClean(hash, () => []));
    show(threadId);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(document.querySelector('.card-note-warn')?.textContent ?? '').not.toContain(REFUSED.message);
  });

  test('a refusal goes with a loaded column’s recipe its model reads, and stays with one it doesn’t (5.1, 5.5)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimate();
    await pickSe('Cluster by', 'wage');
    const said = () => document.querySelector('.card-note-warn')?.textContent ?? '';
    await waitFor(() => { expect(said()).toContain(FAILS.message); });
    await act(() => store.actions.setColumnRecipe(hash, 'educ2', null));
    expect(said()).toContain(FAILS.message);
    await act(() => store.actions.setColumnRecipe(hash, 'lwage', null));
    expect(said()).not.toContain(FAILS.message);
  });

  test('the user’s Stop on one run’s kept test asks for none of the next run’s that wait behind it (5.5, section 8)', async () => {
    const threadId = await two();
    const [one, second] = written?.runs ?? [];
    await store.actions.runTest(one?.id ?? '', { kind: 'joint', terms: ['exper'] });
    await store.actions.runTest(second?.id ?? '', { kind: 'joint', terms: ['tenure'] });
    store.actions.showRun(threadId, one?.id ?? '');
    const sent: string[] = [];
    const gate = Promise.withResolvers<never>();
    vi.spyOn(store.actions, 'runTest').mockImplementation((id) => { sent.push(id === one?.id ? 'Run 1' : 'Run 2'); return gate.promise; });
    show(threadId);
    await waitFor(() => { expect(sent).toEqual(['Run 1']); });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    await onScreen('Run 2:');
    expect(document.querySelector('.spec-card')?.textContent).toContain('Waiting for the engine');
    await act(async () => { gate.reject(await lost('cancelled')); });
    await settle();
    expect(sent).toEqual(['Run 1']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await waitFor(() => { expect(sent).toEqual(['Run 1', 'Run 1']); });
  });

  test('on Check the user reads that the estimate got no answer, and a notice raised on Model beside its Retry stays (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const step = show(threadId);
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'estimand', threadId, step: 'check' }); });
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(over()).toBe('lwage on educ, exper (HC0 SEs): No answer came.');
    show(threadId);
    await screen.findByRole('button', { name: 'Retry' });
    act(() => { store.actions.fail(new Error('Ceteris couldn’t save the project: the disk is full.')); });
    expect(over()).toContain('disk is full');
  });

  test('an SE type that got no answer after a start from another run is, once Retry has it, the next estimate’s too (5.5)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await waitFor(() => { expect(seChip()).toBeTruthy(); });
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await add('female');
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Retry' }));
    await onScreen('Run 3:');
    await estimate();
    await onScreen('Run 4:');
    expect(written?.runs.slice(2).map((r) => r.spec.se)).toEqual(['HC0', 'HC0']);
  });

  test('the user’s Stop during the small-sample refits is said over Model too, and a Rename leaves why a model couldn’t be estimated (5.5, 5.11)', async () => {
    const threadId = await two();
    render(<Said />);
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    n = 187;
    const gone = failing(await lost('cancelled'));
    let sent = 0;
    heldRequest = { type: 'estimate', get until() { return ++sent === 2 ? gone : Promise.resolve(); } };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 3:');
    await waitFor(() => { expect(over()).toContain('The model is estimated, but not every model of this estimand is fitted again'); });

    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    await act(() => store.actions.renameColumn(hash, 'tenure', 'years'));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    expect(await screen.findByText(FAILS.message)).toBeTruthy();
  });

  test('an estimate with no answer has no Retry once a name it had is another variable’s, so none is estimated in its place (5.5)', async () => {
    show(await ready());
    await add('exper');
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    const rename = (id: string, from: string, to: string) => ({ id, enabled: true, kind: 'rename' as const, params: { from, to } });
    await act(() => store.actions.changeClean(hash, () => [rename('a', 'exper', 'held'), rename('b', 'tenure', 'exper'), rename('c', 'held', 'tenure')]));
    expect(line()).toEqual(['educ', 'tenure']);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.querySelector('.card-note-warn')?.textContent).toMatch(/No answer came\. It has no Retry, since exper is another variable’s name now\.$/);
  });

  test('an estimate with no answer has no Retry once the column it is clustered by was renamed (5.5)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('Cluster by', 'tenure');
    await screen.findByRole('button', { name: 'Retry' });
    await act(() => store.actions.renameColumn(hash, 'tenure', 'years'));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.querySelector('.card-note-warn')?.textContent).toMatch(/No answer came\. It has no Retry, since tenure is no longer a variable’s name\.$/);
  });

  const refusal = () => document.querySelector('.card-note-warn')?.textContent ?? '';
  test.each([{ focus: { column: 'tenure' } }, { outcome: { column: 'wage' } }])('a refusal that comes once the estimand asks another question (%j) is not said under the new one (5.5)', async (question) => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]);
    const step = show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'estimand', threadId, step: 'estimand' }); });
    await act(() => store.actions.editEstimand(threadId, question));
    const thread = written?.threads[0];
    if (thread) await act(() => store.actions.setCard(threadId, () => confirmCard(thread)));
    show(threadId);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(refusal()).toBe('');
  });

  test('a refusal goes when a built term of the equation is deleted (5.5)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]);
    show(threadId);
    await add('educsq');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(refusal()).toContain(REFUSED.message); });
    await act(() => store.actions.changeTerms(hash, (terms) => terms.filter((t) => t.id !== 'sq')));
    expect(line()).toEqual(['educ']);
    expect(refusal()).toBe('');
  });

  test('a refusal of a model whose recipe was changed while it was estimated is not said (5.5)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]);
    show(threadId);
    await add('educsq');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.changeRecipe(hash, 'sq', { id: 'cu', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 3 } }));
    expect(line()).toEqual(['educ']);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(refusal()).toBe('');
  });

  test('a refusal that comes once one of its terms was renamed is said (5.5)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]);
    show(threadId);
    await add('exper');
    await add('educsq');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.renameColumn(hash, 'exper', 'years'));
    await act(() => store.actions.changeTerms(hash, (terms) => terms.map((t) => ({ ...t, name: 'educ_sq' }))));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(refusal()).toContain(REFUSED.message);
  });

  test('the notice that not every model is fitted again stays when a term is added (5.11)', async () => {
    const threadId = await two();
    render(<Said />);
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    n = 187;
    const gone = failing(await lost('cancelled'));
    let sent = 0;
    heldRequest = { type: 'estimate', get until() { return ++sent === 2 ? gone : Promise.resolve(); } };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 3:');
    await waitFor(() => { expect(over()).toContain('The model is estimated, but not every model'); });
    heldRequest = null;
    await add('exper');
    expect(over()).toContain('The model is estimated, but not every model');
  });

  test('a model unlocked and locked again while an SE type is estimated for it stays locked (4.3, 5.5)', async () => {
    const threadId = await two();
    const second = written?.runs[1]?.id ?? '';
    await store.actions.lock(threadId, second, []);
    show(threadId);
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.lock(threadId, second, []));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await waitFor(() => { expect(written?.runs).toHaveLength(3); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(second);
  });

  test('an estimate with no answer is said over the Model of another estimand (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const step = show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.newEstimand('Again?', hash));
    const again = written?.threads.at(-1)?.id ?? '';
    await act(() => store.actions.editEstimand(again, { ...written?.threads[0]?.estimand, text: 'Again?' }));
    const thread = written?.threads.at(-1);
    if (thread) await act(() => store.actions.setCard(again, () => confirmCard(thread)));
    step.unmount();
    show(again);
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(over()).toBe('lwage on educ, exper (HC1 SEs): No answer came.');
  });

  test('a Retry that gets no answer either leaves the SE type of a run started from since (5.5)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await act(async () => { gate.reject(await lost()); });
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await settle();
    heldRequest = null;
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await onScreen('Run 3:');
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'HC1']);
  });

  test('a clustered SE type started from keeps its column through a Rename (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'cluster', clusterBy: 'tenure' } });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    show(threadId);
    await onScreen('Run 2:');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await act(() => store.actions.renameColumn(hash, 'tenure', 'years'));
    await add('female');
    await estimate();
    await onScreen('Run 3:');
    expect(written?.runs[2]?.spec).toMatchObject({ se: 'cluster', clusterBy: 'years' });
  });

  test('an answer from before the project was closed and opened again leaves the estimate asked for since under way (5.11)', async () => {
    const threadId = await ready();
    const spec = (regressors: string[]) => draftOf({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1' });
    const [old, since] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    heldRequest = { type: 'estimate', until: old.promise };
    const first = store.actions.estimate(threadId, spec(['educ', 'exper'])).catch(() => undefined);
    await settle();
    await act(() => store.actions.openProject('wages.ctrs'));
    show(threadId);
    heldRequest = { type: 'estimate', until: since.promise };
    const second = store.actions.estimate(threadId, spec(['educ', 'tenure']));
    await screen.findByRole('button', { name: 'Estimating…' });
    await act(async () => { old.resolve(undefined); await first; });
    expect(screen.getByRole('button', { name: 'Estimating…' })).toBeTruthy();
    heldRequest = null;
    await act(async () => { since.resolve(undefined); await second; });
  });

  test('the note on squares names a helper only where the equation has one', async () => {
    explanations = 'detailed';
    const threadId = await ready();
    const power = (power: 2 | 3) => ({ id: `p${String(power)}`, name: `exper${String(power)}`, kind: 'power' as const, inputs: ['exper'] as [string], params: { power } });
    await act(() => store.actions.changeTerms(hash, () => [power(2), power(3)]));
    show(threadId);
    await add('exper');
    await add('exper2');
    const note = () => screen.getByText('Squares').parentElement?.textContent;
    expect(note()).toContain('The helper under the table');
    await add('exper3');
    expect(note()).not.toContain('The helper under the table');
  });

  test('an SE type picked by keyboard gives the chip its focus back once the new run is shown', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    act(() => {
      seChip().focus();
    });
    await user.keyboard('{Enter}');
    act(() => {
      screen.getByRole('menuitemradio', { name: /^HC0/ }).focus();
    });
    await user.keyboard('{Enter}');
    gate.resolve(undefined);
    heldRequest = null;
    await waitFor(() => {
      expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(seChip());
    });
  });

  test('Estimate takes focus to its results and says its run once; estimating with Compare open closes it, and History alone says a run reopened', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const results = () => screen.getByRole('region', { name: 'Results' });
    expect(document.activeElement).toBe(results());
    expect(said()).toBe('Estimated Run 1.');
    await add('tenure');
    await estimate();
    expect(said()).toBe('Estimated Run 2.');
    const user = userEvent.setup();
    for (const n of ['1', '2']) await user.click(screen.getByRole('checkbox', { name: `Compare Run ${n}` }));
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    expect(screen.queryByRole('region', { name: 'Results' })).toBeNull();
    act(() => {
      within(equation()).getByRole('button', { name: /^tenure/ }).focus();
    });
    await user.keyboard('{Delete}');
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(results());
    });
    expect(screen.getByText(/^Reopened Run 1/)).toBeTruthy();
    expect(said()).toBe('');
  });

  test('estimating the estimand’s only run again says it was reopened, though there is no History to say so (5.10)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    expect(said()).toBe('Estimated Run 1.');
    await pickSe('HC1');
    await waitFor(() => { expect(said()).toBe('Reopened Run 1: the same model, so nothing was run again.'); });
    expect(written?.runs).toHaveLength(1);
  });

  test('the focus return never takes focus from a control the user moved to while the SE change was estimated', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    const next = screen.getByRole('button', { name: 'Next: Check' });
    act(() => {
      next.focus();
    });
    gate.resolve(undefined);
    heldRequest = null;
    await waitFor(() => {
      expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    });
    expect(document.activeElement).toBe(next);
  });

  test('changing the SE type of a locked model unlocks it and shows the new run: its estimate and R², no t, p, CI or F (rule 10)', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await estimate();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    first.unmount();
    show(threadId);
    await waitFor(() => {
      expect(page()).toContain('43.21');
    });
    await pickSe('HC3');
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText(/^Run \d:/).textContent).toMatch(/^Run 2:/);
    });
    await screen.findByText(/Only the SE type differs from a model you have seen/);
    expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC3/);
    expect(page()).toContain('0.432');
    for (const secret of ['43.21', '0.032', '0.312', '0.512', '65.43']) expect(page()).not.toContain(secret);
  });

  test('changing the SE type estimates the model on screen, not the unsaved equation', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    await add('tenure');
    await pickSe('HC0');
    await waitFor(() => {
      expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    });
    expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC0' });
    expect(screen.getByText(/Equation changed since Run 2 \(\+ tenure\)/)).toBeTruthy();
  });

  test('a small-sample model under HC3 shows its HC3 columns once, and its note promises no HC3 column beside it', async () => {
    n = 187;
    explanations = 'detailed';
    show(await ready());
    await add('exper');
    await estimate();
    await pickSe('HC3');
    await waitFor(() => {
      expect(screen.getAllByRole('columnheader', { name: 'SE (HC3)' })).toHaveLength(1);
    });
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(new Set(heads).size).toBe(heads.length);
    expect(page()).toContain('HC3 standard errors stay valid');
    expect(page()).not.toContain('an HC3 column joins');
  });

  test('declaring a panel leaves an earlier OLS run’s equation unchanged and its lock on; another term still changes it (P2.2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' }));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.setPanel(hash, { unit: 'tenure', time: null });
    show(threadId);
    expect(await screen.findByRole('button', { name: 'Next: Check' })).toBeTruthy();
    expect(screen.queryByText(/changed since/)).toBeNull();
    expect(written?.threads[0]?.lockedRunId).toBe(run.id);
    await add('educsq');
    expect(await screen.findByText(/Equation changed since Run 1/)).toBeTruthy();
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId ?? null).toBeNull();
    });
  });

  test('Model shows the run on screen the store holds: after relocking an earlier run and unlocking, that run', async () => {
    const threadId = await ready();
    const spec = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1' });
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper', 'tenure'])));
    await store.actions.lock(threadId, a, []);
    await store.actions.unlock(threadId);
    show(threadId);
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 1:/);
  });

  test('History’s start from a row the app made brings back its equation beside the locked model, never the row itself (5.6, rule 3)', async () => {
    const threadId = await ready();
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' };
    const a = (await store.actions.estimate(threadId, draftOf(spec))).run.id;
    await store.actions.lock(threadId, a, []);
    for (const row of [{ ...spec, excludeRows: [7, 9] }, { ...spec, se: 'HC0' as const }]) {
      const run = await store.actions.estimateAlternative(threadId, a, row, true);
      if (!run) throw new Error('no row');
      await store.actions.promote(threadId, a, run.id, true);
    }
    show(threadId);
    const user = userEvent.setup();
    // Run 2 leaves out the influential rows: its equation is the locked model's, which stays on screen, ready for Check.
    await user.click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    expect(store.shownRun(threadId)?.id).toBe(a);
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 1:/);
    expect(line()).toEqual(['educ', 'exper']);
    expect(screen.getByRole('button', { name: /Next: Check/ })).toBeTruthy();
    expect(screen.getByText('Rows left out stay in Robustness. The equation starts from Run 1.')).toBeTruthy();
    // Its button stays, and so does focus.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start the next change from Run 2' }));
    // Run 3 is the locked model under HC0: its SE type comes into the draft, and estimating it makes it the user's own.
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 3' }));
    expect(screen.queryByText(/Rows left out/)).toBeNull();
    expect(store.shownRun(threadId)?.id).toBe(a);
    expect(await screen.findByText('SE type changed since Run 1 (HC0). Showing Run 1.')).toBeTruthy();
    await estimate();
    await waitFor(() => {
      expect(seChip().textContent).toMatch(/HC0/);
    });
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 3:/);
    // With nothing locked and a later model on screen, the row still comes back beside the model it was made under.
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.estimate(threadId, draftOf({ ...spec, regressors: ['educ', 'exper', 'tenure'] })));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 2' }));
    expect(store.shownRun(threadId)?.id).toBe(a);
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 1:/);
    expect(screen.getByText('Rows left out stay in Robustness. The equation starts from Run 1.')).toBeTruthy();
  });

  test('a start from a run that differs only in its SE type says the SE type changed, the data too when it has (5.5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.lock(threadId, run.id, []);
    for (const se of [{ se: 'classical' }, { se: 'cluster', clusterBy: 'female' }] as const) {
      const row = await store.actions.estimateAlternative(threadId, run.id, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, ...se }, true);
      await store.actions.promote(threadId, run.id, row?.id ?? '', true);
    }
    show(threadId);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    expect(screen.getByText('SE type changed since Run 1 (classical). Showing Run 1.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 3' }));
    expect(document.querySelector('.res-card .card-note')?.textContent).toBe('SE type changed since Run 1 (clustered by female). Showing Run 1.');
    await act(() => store.actions.changeClean(hash, () => [{ id: 'f', enabled: true, kind: 'filter', params: { column: 'wage', op: '<', value: 20 } }]));
    expect(document.querySelector('.res-card .card-note')?.textContent).toBe('SE type and data changed since Run 1 (clustered by female). Showing Run 1.');
    await add('tenure');
    expect(document.querySelector('.res-card .card-note')?.textContent).toBe('Equation and data changed since Run 1 (+ tenure; SE: clustered by female). Showing Run 1.');
  });

  test('switching back to a run reads its stored tests without writing the project', async () => {
    const threadId = await ready();
    const first = show(threadId);
    await add('exper');
    await add('tenure');
    await estimate();
    await userEvent.setup().click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await userEvent.setup().click(within(builder).getByRole('button', { name: 'exper' }));
    await userEvent.setup().click(within(builder).getByRole('button', { name: /Run test/ }));
    await screen.findByText(/tenure and tenursq matter together/);
    first.unmount();
    writes = 0;
    show(threadId);
    await screen.findByText(/tenure and tenursq matter together/);
    expect(writes).toBe(0);
  });

  test('a test asked on Run 1 that is answered while Run 2 is on screen is listed under Run 1 alone (5.5)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await add('tenure');
    await estimate();
    const answer = Promise.withResolvers<undefined>();
    heldRequest = { type: 'runTest', until: answer.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    await add('female');
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 2:');
    answer.resolve(undefined);
    await waitFor(() => { expect(written?.runs.map((r) => r.tests.length)).toEqual([1, 0]); });
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'New test' })).toBeNull(); });
    expect(screen.queryByText(/tenure and tenursq matter together/)).toBeNull();
    expect(screen.getByText('No tests yet.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await onScreen('Run 1:');
    expect(await screen.findByText(/tenure and tenursq matter together/)).toBeTruthy();
  });

  test('a test asked while the run’s own tests load is listed beside them, once, whichever answers last (5.5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper', 'tenure', 'female'], estimator: { kind: 'ols' }, se: 'HC1' }));
    await store.actions.runTest(run.id, { kind: 'joint', terms: ['exper'] });
    const runTest = store.actions.runTest.bind(store.actions);
    const kept = Promise.withResolvers<undefined>();
    vi.spyOn(store.actions, 'runTest').mockImplementationOnce(async (...args) => {
      await kept.promise;
      return runTest(...args);
    });
    show(threadId);
    const listed = () => document.querySelectorAll('.spec-card .tl-stats').length;
    const user = userEvent.setup();
    const ask = async (term: string) => {
      await user.click(await screen.findByRole('button', { name: 'New test' }));
      const builder = screen.getByRole('dialog', { name: 'New test' });
      await user.click(within(builder).getByRole('button', { name: term }));
      await user.click(within(builder).getByRole('button', { name: /Run test/ }));
      await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'New test' })).toBeNull(); });
    };
    await ask('tenure');
    expect(listed()).toBe(1);
    kept.resolve(undefined);
    await waitFor(() => { expect(listed()).toBe(2); });
    await ask('tenure');
    expect(listed()).toBe(2);
  });

  test('one of the run’s own tests asked again while they load is listed once (5.5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }));
    await store.actions.runTest(run.id, { kind: 'joint', terms: ['exper'] });
    const runTest = store.actions.runTest.bind(store.actions);
    const kept = Promise.withResolvers<undefined>();
    vi.spyOn(store.actions, 'runTest').mockImplementationOnce(async (...args) => {
      await kept.promise;
      return runTest(...args);
    });
    show(threadId);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New test' }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    await waitFor(() => { expect(document.querySelectorAll('.spec-card .tl-item')).toHaveLength(1); });
    kept.resolve(undefined);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.querySelectorAll('.spec-card .tl-item')).toHaveLength(1);
  });

  /** Three tests kept on Run 1, read again as Model opens: each answered, or not, by hand. */
  async function kept() {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure', 'female'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    const terms = ['exper', 'tenure', 'female'];
    for (const term of terms) await store.actions.runTest(run.id, { kind: 'joint', terms: [term] });
    // Check's, not listed here.
    await store.actions.runTest(run.id, { kind: 'reset' });
    const runTest = store.actions.runTest.bind(store.actions);
    const waiting: { term: string; answer: () => Promise<void>; fail: (error: Error) => Promise<void> }[] = [];
    vi.spyOn(store.actions, 'runTest').mockImplementation((id, test) => new Promise((resolve, reject) => {
      waiting.push({
        term: (test as { terms: string[] }).terms.join(),
        answer: () => act(async () => { resolve(runTest(id, test)); await new Promise((r) => setTimeout(r, 20)); }),
        fail: (error) => act(async () => { reject(error); await new Promise((r) => setTimeout(r, 20)); }),
      });
    }));
    const step = show(threadId);
    await waitFor(() => { expect(waiting).toHaveLength(1); });
    const cards = () => [...document.querySelectorAll('.spec-card .tl-item')].map((li) => `${li.querySelector('b')?.textContent ?? ''} ${li.querySelector('table') ? 'answered' : (li.querySelector('[aria-live]')?.textContent ?? '')}`);
    return { threadId, step, waiting, cards };
  }

  test('one kept test the engine gives no answer for has the reason and its own Retry, and the others show (5.5, section 8)', async () => {
    const { waiting, cards } = await kept();
    expect(screen.queryByText('No tests yet.')).toBeNull();
    const wait = 'Waiting for the engine…';
    expect(cards()).toEqual([`Does exper matter? ${wait}`, `Does tenure matter? ${wait}`, `Does female matter? ${wait}`]);
    await waiting[0]?.answer();
    expect(cards()).toEqual(['Does exper matter? answered', `Does tenure matter? ${wait}`, `Does female matter? ${wait}`]);
    await waiting[1]?.fail(await lost());
    await waiting[2]?.answer();
    expect(waiting.map((w) => w.term)).toEqual(['exper', 'tenure', 'female']);
    expect(cards()).toEqual(['Does exper matter? answered', 'Does tenure matter? No answer came. Retry', 'Does female matter? answered']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry: Does tenure matter?' }));
    expect(cards()[1]).toBe(`Does tenure matter? ${wait}`);
    expect(document.activeElement).toBe(document.querySelector('.spec-card'));
    await waiting[3]?.answer();
    expect(cards()[1]).toBe('Does tenure matter? answered');
    expect(waiting).toHaveLength(4);
  });

  test('a kept test asked again from the builder keeps that answer when its own gets none, and Retry in the expanded view keeps focus there (5.5)', async () => {
    const { waiting, cards } = await kept();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New test' }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    await waiting[1]?.answer();
    await waiting[0]?.fail(await lost());
    expect(cards()[0]).toBe('Does exper matter? answered');
    await waiting[2]?.fail(await lost());
    await user.click(within(document.querySelector('.spec-card') as HTMLElement).getByRole('button', { name: /^Expand/ }));
    const expanded = await screen.findByRole('dialog', { name: 'Specification tests' });
    await user.click(within(expanded).getByRole('button', { name: 'Retry: Does tenure matter?' }));
    expect(document.activeElement).toBe(expanded);
  });

  test('a kept test with no answer once its run’s look has it asked for again waits for that answer (rule 5)', async () => {
    const { threadId, waiting, cards } = await kept();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    await waiting[0]?.fail(await lost());
    expect(waiting.map((w) => w.term)).toEqual(['exper', 'exper']);
    expect(cards()[0]).toBe('Does exper matter? Waiting for the engine…');
  });

  test('a kept test of the variable of interest is not on Model, whether it has its answer or not (rule 5, 5.7)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    for (const terms of [['educ', 'exper'], ['educ', 'tenure'], ['exper']]) await store.actions.runTest(run.id, { kind: 'joint', terms });
    await store.actions.lock(threadId, run.id, []);
    const runTest = store.actions.runTest.bind(store.actions);
    const error = await lost();
    vi.spyOn(store.actions, 'runTest').mockImplementation((id, test) => ((test as { terms: string[] }).terms.includes('tenure') ? Promise.reject(error) : runTest(id, test)));
    show(threadId);
    await waitFor(() => { expect(document.querySelector('.spec-card .tl-stats')).not.toBeNull(); });
    await settle();
    expect([...document.querySelectorAll('.spec-card .tl-item b')].map((b) => b.textContent)).toEqual(['Does exper matter?']);
  });

  test('a test answered under another run leaves the tests of the run on screen listed (5.5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.runTest(run.id, { kind: 'joint', terms: ['exper'] });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    show(threadId);
    await onScreen('Run 2:');
    const answer = Promise.withResolvers<undefined>();
    heldRequest = { type: 'runTest', until: answer.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New test' }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'tenure' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    heldRequest = null;
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await onScreen('Run 1:');
    const listed = () => [...document.querySelectorAll('.spec-card .tl-item b')].map((b) => b.textContent);
    await waitFor(() => { expect(listed()).toEqual(['Does exper matter?']); });
    await act(async () => { answer.resolve(undefined); await new Promise((r) => setTimeout(r, 20)); });
    expect(listed()).toEqual(['Does exper matter?']);
  });

  test('after the user’s Stop none of the kept tests left is asked for until its Retry, and none is once Model is left (5.5, section 8)', async () => {
    const { threadId, step, waiting, cards } = await kept();
    await waiting[0]?.fail(await lost('cancelled'));
    expect(waiting).toHaveLength(1);
    expect(cards()).toEqual(['exper', 'tenure', 'female'].map((term) => `Does ${term} matter? No answer came. Retry`));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry: Does female matter?' }));
    await waiting[1]?.answer();
    expect(waiting.map((w) => w.term)).toEqual(['exper', 'female']);
    step.unmount();
    show(threadId);
    await waitFor(() => { expect(waiting).toHaveLength(3); });
    cleanup();
    await waiting[2]?.answer();
    expect(waiting).toHaveLength(3);
  });

  test('a test answered after its builder was closed leaves the builder opened since, and one with no answer says so (5.5)', async () => {
    show(await ready());
    await add('exper');
    await add('tenure');
    await estimate();
    const fail = vi.spyOn(store.actions, 'fail');
    const user = userEvent.setup();
    const open = async () => { await user.click(screen.getByRole('button', { name: 'New test' })); };
    const builder = () => screen.queryByRole('dialog', { name: 'New test' });
    for (const ends of ['answered', 'lost'] as const) {
      const gate = Promise.withResolvers<undefined>();
      heldRequest = { type: 'runTest', until: gate.promise };
      await open();
      await user.click(within(builder() as HTMLElement).getByRole('button', { name: ends === 'answered' ? 'exper' : 'tenure' }));
      await user.click(within(builder() as HTMLElement).getByRole('button', { name: /Run test/ }));
      await user.keyboard('{Escape}');
      await open();
      expect(fail).not.toHaveBeenCalled();
      const error = await lost();
      await act(async () => {
        if (ends === 'answered') gate.resolve(undefined);
        else gate.reject(error);
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(builder()).not.toBeNull();
      await user.keyboard('{Escape}');
    }
    expect(fail).toHaveBeenCalledOnce();
  });

  test.each([
    ['a term dragged out', () => within(equation()).getByRole('button', { name: /^tenure\./ }), [10, 520], ['educ', 'exper', 'female']],
    ['a variable dragged in', () => within(tray()).getByRole('button', { name: /^wage\./ }), [520, 10], ['educ', 'wage', 'exper', 'tenure', 'female']],
  ] as [string, () => HTMLElement, [number, number], string[]][])('%s lands after a keyboard add made in the same moment, and neither is lost', async (_, chip, [from, to], left) => {
    show(await ready());
    await add('exper');
    await add('tenure');
    // jsdom lays nothing out: the tray sits below the equation, and what the pointer lifts starts where its chip is. All the equation's terms share one place, so a drop there is on the first.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.closest('.tray') ? 500 : this.querySelector('.var-overlay') ?? this.closest('.var-overlay') ? from - 10 : 0;
      return { x: 0, y: top, left: 0, top, right: 100, bottom: top + 40, width: 100, height: 40, toJSON: () => ({}) };
    });
    fireEvent.pointerDown(chip(), { clientX: 10, clientY: from, isPrimary: true, button: 0 });
    fireEvent.pointerMove(document, { clientX: 10, clientY: from + 20 });
    fireEvent.pointerMove(document, { clientX: 10, clientY: to });
    fireEvent.pointerUp(document, { clientX: 10, clientY: to });
    await add('female');
    await waitFor(() => {
      expect(line()).toEqual(left);
    });
    vi.restoreAllMocks();
  });

  test.each([
    ['a variable dragged in', () => within(tray()).getByRole('button', { name: /^wage\./ }), 'tenure', ['educ', 'wage', 'tenure', 'female']],
    ['a term moved', () => within(equation()).getByRole('button', { name: /^female\./ }), 'tenure', ['educ', 'female', 'tenure']],
  ])('%s lands before the term it was dropped on, though one before that was taken out in the same moment', async (_what, chip, onto, left) => {
    show(await ready());
    for (const name of ['exper', 'tenure', 'female']) await add(name);
    drag(chip(), within(equation()).getByRole('button', { name: new RegExp(`^${onto}\\.`) }));
    fireEvent.keyDown(within(equation()).getByRole('button', { name: /^exper\./ }), { key: 'Delete' });
    expect(line()).toEqual(['educ', 'tenure', 'female']);
    await landed();
    expect(line()).toEqual(left);
  });

  test('a variable dropped on the equation that Enter added in the same moment is not said to be added again', async () => {
    show(await ready());
    await add('exper');
    drag(within(tray()).getByRole('button', { name: /^wage\./ }), within(equation()).getByRole('button', { name: /^exper\./ }));
    for (const name of [/^wage\./, /^female\./]) fireEvent.keyDown(within(tray()).getByRole('button', { name }), { key: 'Enter' });
    await landed();
    expect(line()).toEqual(['educ', 'exper', 'wage', 'female']);
    expect(said()).toBe('Added female to the equation.');
  });

  test('an interaction with a 0/1 variable reads at 0 and at 1, with no value to pick (5.5)', async () => {
    const threadId = await ready();
    await store.actions.changeTerms(hash, (terms) => [...terms, { id: 'xf', name: 'experfemale', kind: 'interaction', inputs: ['exper', 'female'], params: {} }]);
    show(threadId);
    await add('exper');
    await add('female');
    await add('experfemale');
    // Not estimate(): the readings come as a second table, which may land as soon as the first.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    expect(await screen.findByText(/Effect of one more exper at female = 0/)).toBeTruthy();
    expect(asked.filter((a) => a.type === 'helper').map((a) => a.payload.helper)).toContainEqual({ kind: 'interaction', term: 'exper', by: 'female', interaction: 'experfemale', at: [0, 1] });
    expect(screen.getByText(/Effect of one more exper at female = 1/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /to read the effect at/ })).toBeNull();
  });

  test('an interaction with a column typed binary that the engine finds isn’t 0 and 1 reads at its mean (5.5)', async () => {
    zeroOne = [];
    const threadId = await ready();
    await store.actions.changeTerms(hash, (terms) => [...terms, { id: 'xf', name: 'experfemale', kind: 'interaction', inputs: ['exper', 'female'], params: {} }]);
    show(threadId);
    await add('exper');
    await add('female');
    await add('experfemale');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => {
      expect(asked.filter((a) => a.type === 'helper').map((a) => a.payload.helper)).toContainEqual({ kind: 'interaction', term: 'exper', by: 'female', interaction: 'experfemale' });
    });
  });

  test('the effect is read at the last value typed, though the value before it is answered later or not at all (5.5)', async () => {
    const threadId = await ready();
    await store.actions.changeTerms(hash, (terms) => [...terms, { id: 'x2', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }]);
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'expersq'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    show(threadId);
    const field = () => screen.findByRole('textbox', { name: /^Value of exper to read the effect at/ });
    await field();
    const answers: { at: number | undefined; answer: () => Promise<void> }[] = [];
    vi.spyOn(store.actions, 'runHelper').mockImplementation((_, helper) => new Promise((resolve) => {
      const { at } = helper as { at?: number };
      answers.push({ at, answer: () => act(async () => { resolve({ state: 'shown', kind: 'quadratic', form: 'level', at: at ?? 12.56, marginal: { estimate: 0.31, se: 0.01, ci: [0.29, 0.33] }, turningPoint: { estimate: 12, se: 1.1, ci: [10.1, 14.5] }, sharePast: 0.4 } as never); await Promise.resolve(); }) });
    }));
    const user = userEvent.setup();
    for (const at of ['20', '30']) {
      await user.clear(await field());
      await user.type(await field(), `${at}{Enter}`);
    }
    expect(answers.map((a) => a.at)).toEqual([20, 30]);
    await answers[1]?.answer();
    await answers[0]?.answer();
    expect(screen.getByText(/at exper = 30/)).toBeTruthy();
    expect(screen.queryByText(/at exper = 20/)).toBeNull();
    await user.clear(await field());
    await user.type(await field(), '5{Enter}');
    await user.clear(await field());
    await user.type(await field(), '6{Enter}');
    await answers[2]?.answer();
    await answers[3]?.answer();
    expect(screen.getByText(/at exper = 6/)).toBeTruthy();
  });

  test('rule 5: a 0/1 variable of interest is read as its two groups compared only once locked; before, no row or number of it (5.7)', async () => {
    focus = 'female';
    const threadId = await ready();
    await store.actions.changeTerms(hash, (terms) => [...terms, { id: 'fe', name: 'femaleeduc', kind: 'interaction', inputs: ['female', 'educ'], params: {} }]);
    const before = show(threadId);
    await add('educ');
    await add('femaleeduc');
    await estimate();
    expect(page()).toContain('0.027');
    for (const secret of [...secrets, '0.012', '77.7', '78.7']) expect(page(), secret).not.toContain(secret);
    expect(page()).not.toContain('female = 1 against female = 0');

    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    before.unmount();
    show(threadId);
    fireEvent.click(await screen.findByRole('button', { name: /^Readings · 4/ }));
    expect(await screen.findByText(/Effect of female = 1 against female = 0 at educ = 0/)).toBeTruthy();
    expect(page()).toContain('0.012');
    expect(page()).toContain('0.432');
    expect(await screen.findByText(/female = 1 against female = 0 at educ = 0 \(its mean\): exact % change/)).toBeTruthy();
    expect(page()).toContain('77.77');
    expect(page()).not.toContain('one more female');
  });

  test('tests are asked from the Specification tests card alone, whose empty state says there are none yet (5.5)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const results = screen.getByRole('heading', { name: /^Results/ }).closest('section');
    expect(results && within(results).queryByRole('button', { name: /test/i })).toBeNull();
    const tests = screen.getByRole('heading', { name: 'Specification tests' }).closest('section');
    expect(tests?.textContent).toContain('No tests yet.');
    expect(tests && within(tests).getByRole('button', { name: 'New test' })).toBeTruthy();
  });

  test('an open details card closes when its variable starts to be dragged (5.5)', async () => {
    show(await ready());
    await add('tenure');
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.closest('.tray') ? 500 : 0;
      return { x: 0, y: top, left: 0, top, right: 100, bottom: top + 40, width: 100, height: 40, toJSON: () => ({}) };
    });
    const chip = within(equation()).getByRole('button', { name: /^tenure\./ });
    fireEvent.click(chip);
    expect(await screen.findByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
    fireEvent.pointerDown(chip, { clientX: 10, clientY: 10, isPrimary: true, button: 0 });
    fireEvent.pointerMove(document, { clientX: 10, clientY: 30 });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'tenure, details' })).toBeNull();
    });
    fireEvent.pointerUp(document, { clientX: 10, clientY: 30 });
    // The drop lands 100 ms late (Model's dnd-kit shortcut): let it, so nothing of this drag reaches the next test.
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    vi.restoreAllMocks();
  });

  test('Cluster by offers grouping columns first, never the outcome, a regressor or a log', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const user = userEvent.setup();
    await user.click(seChip());
    await user.click(await screen.findByRole('menuitem', { name: 'Cluster by' }));
    const menu = await screen.findByRole('menu', { name: 'Cluster by' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['female', 'wage', 'tenure', 'educ2']);
  });
});

describe('Model on a declared panel (P2.2)', () => {
  /** The estimand on union, on a dataset declared by nr and year. */
  async function panel(): Promise<string> {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    return threadId;
  }
  const chip = () => screen.getByRole('button', { name: /^(Estimator: |Choose estimator)/ });
  const estimateButton = () => screen.queryByRole('button', { name: 'Estimate' });
  /** Why Estimate is off, or null while it can be pressed. */
  const estimateOff = () => screen.getByRole('button', { name: 'Estimate' }).getAttribute('aria-description');
  const NO_ESTIMATOR = 'Choose an estimator first';
  async function choose(name: string) {
    await userEvent.setup().click(chip());
    fireEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(`^${name}`) }));
  }
  const runs = () => written?.runs.map(({ spec }) => [spec.estimator.kind, spec.se, spec.se === 'cluster' ? spec.clusterBy : null, spec.regressors.join()]);

  const sends = () => asked.filter((a) => a.type === 'estimate').map((a) => a.payload.spec as ModelSpec);
  const note = () => document.querySelector('.card-note-warn')?.textContent;
  const startsFrom = async (run: number) => { await userEvent.setup().click(screen.getByRole('button', { name: `Start the next change from Run ${String(run)}` })); };

  test('an estimator picked just before starting from another run is the picked model’s alone (5.5)', async () => {
    show(await panel());
    await choose('Pooled OLS');
    await estimate();
    await choose('Fixed effects');
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await choose('Random effects');
    await startsFrom(1);
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 3:');
    await add('exper');
    await estimate();
    await onScreen('Run 4:');
    expect(runs()?.at(-1)).toEqual(['ols', 'cluster', 'nr', 'union,exper']);
  });

  test('an estimator that waits for Estimate outlasts a new SE type for the run on screen (P2.2)', async () => {
    show(await panel());
    await choose('Pooled OLS');
    await estimate();
    await add('exper');
    await choose('Fixed effects');
    await pickSe('Classical');
    await onScreen('Run 2:');
    expect(screen.getByText(/estimator: fixed effects/)).toBeTruthy();
    await estimate();
    await onScreen('Run 3:');
    expect(runs()?.at(-1)).toEqual(['fe', 'cluster', 'nr', 'union,exper']);
  });

  test('an estimator picked just before starting from another run, and given no answer, stays with its own model (5.5)', async () => {
    show(await panel());
    await choose('Pooled OLS');
    await estimate();
    await choose('Fixed effects');
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await choose('Random effects');
    await startsFrom(1);
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    await add('exper');
    await estimate();
    await onScreen('Run 3:');
    expect(runs()?.at(-1)).toEqual(['ols', 'cluster', 'nr', 'union,exper']);
  });

  test('an estimator given no answer waits for Estimate, also once the user has left Model and come back (5.5)', async () => {
    const threadId = await panel();
    const step = show(threadId);
    await choose('Pooled OLS');
    await estimate();
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await choose('Fixed effects');
    step.unmount();
    show(threadId);
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(screen.getByText(/Estimator changed since Run 1 \(fixed effects\)/)).toBeTruthy();
  });

  /** Run 1 is pooled OLS clustered by the unit, and Run 2 its robustness row under classical SEs, which the equation was started from; with an instrument, it then got no answer. */
  async function fromRow(): Promise<void> {
    const threadId = await panel();
    constantWithin = [];
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' };
    const { run } = await store.actions.estimate(threadId, draftOf(spec));
    await store.actions.lock(threadId, run.id, []);
    const row = await store.actions.estimateAlternative(threadId, run.id, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'classical' }, true);
    await store.actions.promote(threadId, run.id, row?.id ?? '', true);
    const { leaveDraft } = await import('../../../ui/place');
    leaveDraft(`project/estimand/${threadId}/model`, 'draft', {
      line: [{ column: 'union' }, { column: 'exper' }],
      instruments: { endogenous: { column: 'union' }, instruments: [{ column: 'educ' }] },
      grows: { of: 0, from: row?.id ?? null, chosen: null },
    } satisfies Draft);
    show(threadId);
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
  }
  const withoutInstrument = () => { fireEvent.keyDown(within(screen.getByRole('group', { name: 'Instruments for union' })).getByRole('button', { name: /^educ/ }), { key: 'Delete' }); };

  test('an estimator given no answer keeps the robustness row its equation was started from, whose SEs come back with its estimator (5.5, P2.2)', async () => {
    await fromRow();
    withoutInstrument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(sends().at(-1)).toMatchObject({ regressors: ['union', 'exper'], estimator: { kind: 'ols' }, se: 'classical' }); });
  });

  test('once Retry has an answer the next model grows from that one, not from what the equation was started from (5.5, P2.2)', async () => {
    await fromRow();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 3:');
    withoutInstrument();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(sends().at(-1)).toMatchObject({ regressors: ['union', 'exper'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' }); });
  });

  test('an SE type given no answer chooses no estimator for another run shown since (5.5, P2.2)', async () => {
    const threadId = await panel();
    const pooled: ModelSpec = { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' };
    const fixed = await store.actions.estimate(threadId, draftOf({ ...pooled, estimator: { kind: 'fe', unit: 'nr' } }));
    await store.actions.estimate(threadId, draftOf(pooled));
    const step = show(threadId);
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('Classical');
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    step.unmount();
    store.actions.showRun(threadId, fixed.run.id);
    show(threadId);
    expect(screen.queryByText(/changed since/)).toBeNull();
    expect(screen.getByRole('button', { name: /Next: Check/ })).toBeTruthy();
  });

  test('an estimator refused after starting from another run stays chosen, so the reason is of it (P2.2)', async () => {
    show(await panel());
    await choose('Pooled OLS');
    await estimate();
    await choose('Random effects');
    await onScreen('Run 2:');
    await startsFrom(1);
    unheld = { neverChange: ['union'], collinear: [] };
    await choose('Fixed effects');
    expect(await screen.findByText('Estimator changed since Run 1 (fixed effects). Showing Run 1.')).toBeTruthy();
  });

  test('the shown run’s own estimator picked again keeps its SEs (P2.2)', async () => {
    show(await panel());
    await choose('Fixed effects');
    await estimate();
    await pickSe('Cluster by', 'educ');
    await onScreen('Run 2:');
    await choose('Fixed effects');
    await settle();
    await onScreen('Run 2:');
    expect(runs()).toHaveLength(2);
  });

  test.each([
    ['an untouched equation keeps it', false],
    ['an edited equation starts again without it', true],
  ])('once the question changes after an estimator was chosen, %s (P2.2)', async (_what, edited) => {
    const threadId = await panel();
    const step = show(threadId);
    await choose('Fixed effects');
    if (edited) await add('exper');
    step.unmount();
    await store.actions.editEstimand(threadId, { text: 'Does experience raise wages?', outcome: { column: 'lwage' }, focus: { column: 'exper' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' } });
    show(threadId);
    expect(line()).toEqual(['exper']);
    expect(chip().textContent).toBe(edited ? 'Choose estimator' : 'Fixed effects');
  });

  test('an equation the user hasn’t touched is that of the run on screen at each visit, though an SE type was picked; an edited one stays (5.5)', async () => {
    const threadId = await ready();
    const other = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }));
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: 'HC1' }));
    const first = show(threadId);
    await pickSe('HC2');
    await onScreen('Run 3:');
    first.unmount();
    store.actions.showRun(threadId, other.run.id);
    const second = show(threadId);
    expect(line()).toEqual(['educ', 'tenure']);
    expect(screen.queryByText(/changed since/)).toBeNull();
    await add('exper');
    second.unmount();
    store.actions.showRun(threadId, written?.runs[1]?.id ?? '');
    show(threadId);
    expect(line()).toEqual(['educ', 'tenure', 'exper']);
  });

  test('an estimator picked before the project closed isn’t chosen in the project opened again (5.11)', async () => {
    const threadId = await panel();
    const step = show(threadId);
    await choose('Pooled OLS');
    await estimate();
    await onScreen('Run 1:');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await choose('Fixed effects');
    await waitFor(() => { expect(sends().at(-1)?.estimator.kind).toBe('fe'); });
    heldRequest = null;
    await act(() => store.actions.closeProject());
    step.unmount();
    await act(() => store.actions.openProject('/projects/wages.ctrs'));
    show(threadId);
    await onScreen('Run 1:');
    await act(async () => { gate.resolve(undefined); await settle(); });
    expect(chip().getAttribute('aria-label')).toMatch(/^Estimator: pooled OLS/);
    expect(screen.queryByText(/changed since/)).toBeNull();
    expect(runs()).toHaveLength(1);
  });

  test('a fixed effects refusal takes focus from the control that asked, and from nothing else (P2.2)', async () => {
    show(await panel());
    await add('educ');
    await choose('Fixed effects');
    unheld = { neverChange: ['educ'], collinear: [] };
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    const search = screen.getByRole('searchbox');
    await user.click(search);
    gate.resolve(undefined);
    heldRequest = null;
    await waitFor(() => { expect(note()).toContain('educ never changes within nr'); });
    expect(document.activeElement).toBe(search);
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(document.activeElement).toBe(document.querySelector('.eq-refusal')); });
  });

  test('a refusal that comes once the question was changed hands focus from Estimate to the estimator chip it now waits for (P2.2, section 10)', async () => {
    const threadId = await panel();
    show(threadId);
    await add('educ');
    await choose('Fixed effects');
    repeats = 12;
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'panelShape', until: gate.promise };
    await userEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    heldRequest = null;
    await act(() => store.actions.editEstimand(threadId, { focus: { column: 'exper' } }));
    gate.resolve(undefined);
    await settle();
    expect(document.querySelector('.eq-refusal')).toBeNull();
    expect(estimateOff()).toBe(NO_ESTIMATOR);
    expect(document.activeElement).toBe(chip());
  });

  test('a fixed effects refusal leaves focus on the equation the user has started from another run since (P2.2, section 10)', async () => {
    show(await panel());
    await choose('Fixed effects');
    await estimate();
    await add('exper');
    await estimate();
    await add('educ');
    unheld = { neverChange: ['educ'], collinear: [] };
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    await startsFrom(1);
    heldRequest = null;
    gate.resolve(undefined);
    await waitFor(() => { expect(asked.some((a) => a.type === 'fixedEffectsTerms')).toBe(true); });
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Equation' }));
  });

  test('a refused Retry puts focus on the line that says why, and leaves it where the user has moved to (5.5)', async () => {
    show(await panel());
    await add('educ');
    await choose('Fixed effects');
    const user = userEvent.setup();
    const retried = async () => {
      heldRequest = { type: 'estimate', until: failing(await lost()) };
      await user.click(screen.getByRole('button', { name: 'Estimate' }));
      const retry = await screen.findByRole('button', { name: 'Retry' });
      unheld = { neverChange: ['educ'], collinear: [] };
      const gate = Promise.withResolvers<undefined>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await user.click(retry);
      heldRequest = null;
      return () => { gate.resolve(undefined); };
    };
    (await retried())();
    await waitFor(() => { expect(note()).toContain('educ never changes within nr'); });
    await waitFor(() => { expect(document.activeElement).toBe(document.querySelector('.eq-refusal')); });
    const answer = await retried();
    const search = screen.getByRole('searchbox');
    await user.click(search);
    answer();
    await waitFor(() => { expect(note()).toContain('educ never changes within nr'); });
    await settle();
    expect(document.activeElement).toBe(search);
  });

  test('a refused Retry whose full reasons get no answer puts focus on the first one (5.5)', async () => {
    show(await panel());
    await add('educ');
    await choose('Fixed effects');
    const user = userEvent.setup();
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    unheld = { neverChange: ['educ'], collinear: [] };
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'fixedEffectsTerms', until: gate.promise };
    await user.click(retry);
    await waitFor(() => { expect(asked.some((a) => a.type === 'fixedEffectsTerms')).toBe(true); });
    await settle();
    gate.reject(await lost());
    await settle();
    const line = screen.getByText('The first reason only.').closest('.card-note');
    expect(line).not.toBeNull();
    expect(document.activeElement).toBe(line);
  });

  test('a run started from keeps following the panel’s unit (5.5, P2.2)', async () => {
    const step = show(await panel());
    await choose('Fixed effects');
    await estimate();
    await choose('Random effects');
    await onScreen('Run 2:');
    await startsFrom(1);
    step.unmount();
    await act(() => store.actions.setPanel(hash, { unit: 'educ', time: 'year' }));
    show(written?.threads[0]?.id ?? '');
    await onScreen('Run 1:');
    await estimate();
    await onScreen('Run 3:');
    expect(runs()?.at(-1)).toEqual(['fe', 'cluster', 'educ', 'union']);
  });

  test.each([['Fixed effects', 'fe', 'fixed effects'], ['Random effects', 're', 'random effects']] as const)('a %s estimate with no answer is named with its unit, and Retry asks for it again, until the unit is no longer the panel’s (5.5)', async (option, kind, words) => {
    show(await panel());
    await choose(option);
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await add('exper');
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(note()).toContain(`lwage on union (${words} by nr; clustered by nr): No answer came.`);
    await act(() => store.actions.setPanel(hash, { unit: 'educ', time: 'year' }));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await act(() => store.actions.setPanel(hash, { unit: 'nr', time: 'year' }));
    asked = [];
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 1:');
    expect(sends()).toEqual([{ outcome: 'lwage', regressors: ['union'], estimator: { kind, unit: 'nr' }, se: 'cluster', clusterBy: 'nr' }]);
    expect(line()).toEqual(['union', 'exper']);
  });

  test('rows that repeat a unit and period, found once the user has left Model, are said over the step they are on (5.5, P2.2)', async () => {
    const threadId = await panel();
    render(<Said />);
    const step = show(threadId);
    await choose('Fixed effects');
    repeats = 3;
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'panelShape', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(screen.getByTestId('said').textContent).toBe('3 rows repeat a unit and period, so fixed and random effects can’t be estimated. Fix them in Clean, or use pooled OLS.');
  });

  test('a fixed effects refusal waits for all its reasons, and is said over the step when the user leaves before them (5.5, P2.2)', async () => {
    const threadId = await panel();
    render(<Said />);
    const step = show(threadId);
    await add('educ');
    await choose('Fixed effects');
    unheld = { neverChange: ['educ'], collinear: [] };
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'fixedEffectsTerms', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(asked.some((a) => a.type === 'fixedEffectsTerms')).toBe(true); });
    await settle();
    expect(note()).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Estimating…' })).toBeTruthy();
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(screen.getByTestId('said').textContent).toBe('The first reason only.');
  });

  test('what fixed effects refused goes with the choice of random effects (P2.2)', async () => {
    show(await panel());
    await add('educ');
    await choose('Fixed effects');
    unheld = { neverChange: ['educ'], collinear: [] };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(note()).toContain('educ never changes within nr'); });
    await choose('Random effects');
    await waitFor(() => { expect(chip().textContent).toBe('Random effects'); });
    expect(note()).toBeUndefined();
  });

  test('a cross-section’s few clusters are called clusters, over the table and expanded (P2-6)', async () => {
    clusters = 25;
    show(await ready());
    await estimate();
    await userEvent.click(seChip());
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Cluster by' }));
    await userEvent.click(within(await screen.findByRole('menu', { name: 'Cluster by' })).getByRole('menuitem', { name: 'tenure' }));
    const few = () => [...document.querySelectorAll('.res-few')].map((e) => e.textContent);
    const WARNING = 'Only 25 clusters: clustered SEs tend to be too small with under 40.';
    await waitFor(() => { expect(few()).toEqual([WARNING]); });
    await userEvent.click(screen.getByRole('button', { name: 'Expand Results' }));
    expect(few()).toEqual([WARNING, WARNING]);
  });

  test('a cross-section has no estimator chip; a panel’s reads Choose estimator, and Estimate is off, saying so, until one is chosen', async () => {
    const wage1 = show(await ready());
    expect(screen.queryByRole('button', { name: /estimator/i })).toBeNull();
    expect(estimateOff()).toBeNull();
    wage1.unmount();
    show(await panel());
    expect(chip().textContent).toBe('Choose estimator');
    expect(estimateOff()).toBe(NO_ESTIMATOR);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await settle();
    expect(runs() ?? []).toEqual([]);
    await userEvent.setup().click(chip());
    const options = await screen.findAllByRole('menuitemradio');
    expect(options.map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
    expect(options.map((o) => o.textContent)).toEqual([
      'Pooled OLSTreats every row as a separate observation. Biased if something fixed about each nr is related to your regressors.',
      'Fixed effectsCompares each nr with itself over time, so everything about a unit that doesn’t change drops out. Can’t estimate a variable that never changes within a unit.',
      'Random effectsAlso compares units with each other, so it is more precise. Assumes that what is fixed about each unit is unrelated to your regressors.',
    ]);
    fireEvent.click(options[2] as HTMLElement);
    await waitFor(() => { expect(chip().textContent).toBe('Random effects'); });
    await estimate();
    expect(runs()).toEqual([['re', 'cluster', 'nr', 'union']]);
  });

  test('fixed effects is off, with why, when the variable of interest never changes within the unit', async () => {
    constantWithin = ['union'];
    show(await panel());
    await userEvent.setup().click(chip());
    const off = await screen.findByRole('menuitemradio', { name: /^Fixed effects/ });
    await waitFor(() => {
      expect(off.textContent).toBe('Fixed effectsOff: union, your variable of interest, never changes within nr, so fixed effects can’t estimate it.');
    });
    expect(off.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(off);
    expect(chip().textContent).toBe('Choose estimator');
  });

  test('in the results a new estimator estimates the same equation at once, hidden, clustered by the unit, and keeps focus', async () => {
    const threadId = await panel();
    show(threadId);
    await choose('Pooled OLS');
    await estimate();
    await pickSe('Classical');
    await waitFor(() => { expect(runs()).toHaveLength(2); });
    await act(() => store.actions.lock(threadId, written?.runs[1]?.id ?? '', []));
    await choose('Random effects');
    await waitFor(() => {
      expect(runs()).toEqual([['ols', 'cluster', 'nr', 'union'], ['ols', 'classical', null, 'union'], ['re', 'cluster', 'nr', 'union']]);
    });
    await waitFor(() => { expect(chip().textContent).toBe('Random effects'); });
    expect(written?.threads[0]?.lockedRunId).toBeNull();
    for (const secret of secrets) expect(page()).not.toContain(secret);
    await waitFor(() => { expect(document.activeElement).toBe(chip()); });
    // Beside Cluster by, both offer only classical SEs and SEs clustered by the unit.
    await userEvent.setup().click(seChip());
    expect((await screen.findAllByRole('menuitemradio')).map((o) => o.textContent)).toEqual(['Clustered by nrAllows the errors of one nr to move together', 'ClassicalAssumes the same error variance in every row']);
  });

  test('fixed effects SEs cluster by a column above the unit, and a refused column says why and changes nothing (P2-6)', async () => {
    show(await panel());
    await choose('Fixed effects');
    await estimate();
    const user = userEvent.setup();
    await user.click(seChip());
    await user.click(await screen.findByRole('menuitem', { name: 'Cluster by' }));
    // The unit has its own line above, and the outcome and the regressors are never offered.
    const by = await screen.findByRole('menu', { name: 'Cluster by' });
    expect(within(by).getAllByRole('menuitem').map((o) => o.textContent)).toEqual(['d81', 'd82', 'year', 'wage', 'educ', 'exper']);
    fireEvent.click(within(by).getByRole('menuitem', { name: 'educ' }));
    await waitFor(() => { expect(runs()).toEqual([['fe', 'cluster', 'nr', 'union'], ['fe', 'cluster', 'educ', 'union']]); });
    await waitFor(() => { expect(seChip().textContent).toBe('SE: cluster (educ)'); });
    await user.click(seChip());
    for (const choice of await screen.findAllByRole('menuitemradio')) expect(choice.getAttribute('aria-checked')).toBe('false');
    await user.keyboard('{Escape}');
    await pickSe('Cluster by', 'wage');
    expect(await screen.findByText(FAILS.message)).toBeTruthy();
    expect(seChip().textContent).toBe('SE: cluster (educ)');
    expect(runs()).toHaveLength(2);
    // The next estimate grows from the run on screen, its SEs included.
    await add('exper');
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(runs()?.[2]).toEqual(['fe', 'cluster', 'educ', 'union,exper']); });
  });

  test('while the equation differs from the run shown, a new estimator waits for Estimate, and the line that says so names it', async () => {
    show(await panel());
    await choose('Pooled OLS');
    expect(chip().textContent).toBe('Pooled OLS');
    await estimate();
    await add('exper');
    await choose('Fixed effects');
    expect(await screen.findByText(/Equation changed since Run 1 \(\+ exper; estimator: fixed effects\)/)).toBeTruthy();
    expect(chip().textContent).toBe('Pooled OLS');
    expect(runs()).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(runs()?.[1]).toEqual(['fe', 'cluster', 'nr', 'union,exper']); });
  });

  test('on the panel the line that says what a new estimate changes calls OLS pooled', async () => {
    show(await panel());
    await choose('Fixed effects');
    await estimate();
    await add('exper');
    await choose('Pooled OLS');
    expect(await screen.findByText(/Equation changed since Run 1 \(\+ exper; estimator: pooled OLS\)/)).toBeTruthy();
  });

  test('a panel declared after a run starts every estimator’s SEs clustered by its unit, pooled OLS’s too (P2-6)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    show(threadId);
    await estimate();
    await act(() => store.actions.setPanel(hash, { unit: 'nr', time: 'year' }));
    expect([chip().textContent, chip().getAttribute('aria-label')]).toEqual(['OLS', 'Estimator: OLS. Change it']);
    await choose('Pooled OLS');
    await waitFor(() => { expect(runs()).toEqual([['ols', 'HC1', null, 'union'], ['ols', 'cluster', 'nr', 'union']]); });
    await waitFor(() => { expect(chip().textContent).toBe('Pooled OLS'); });
  });

  test('under 40 units the line beside the reason for the SEs warns, a test that few of them identify in its own words, and 40 units say nothing (P2-6)', async () => {
    const WARNING = 'Only 39 units: clustered SEs tend to be too small with under 40.';
    clusters = 39;
    identifyingUnits = 9;
    show(await panel());
    await choose('Fixed effects');
    await add('exper');
    await estimate();
    const few = () => [...document.querySelectorAll('.res-few')].map((e) => e.textContent);
    expect(few()).toEqual([WARNING]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    await waitFor(() => { expect(document.querySelector('.tl-few')?.textContent.trim()).toBe('Only 9 units identify this term, so this clustered test tends to reject too often.'); });
    await user.click(screen.getByRole('button', { name: 'Expand Results' }));
    expect(few()).toEqual([WARNING, WARNING]);
    await user.keyboard('{Escape}');
    clusters = 40;
    await choose('Random effects');
    await waitFor(() => { expect(runs()).toHaveLength(2); });
    await waitFor(() => { expect(few()).toEqual([]); });
  });

  test('SEs clustered by the unit follow another declaration', async () => {
    show(await panel());
    await choose('Pooled OLS');
    await estimate();
    await act(() => store.actions.setPanel(hash, { unit: 'year', time: null }));
    await add('exper');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(runs()?.[1]).toEqual(['ols', 'cluster', 'year', 'union,exper']); });
  });

  test('a locked pooled OLS model whose unit is declared anew has other data, not another equation, and its new estimate unlocks', async () => {
    const threadId = await panel();
    show(threadId);
    await choose('Pooled OLS');
    await estimate();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    await act(() => store.actions.setPanel(hash, { unit: 'year', time: null }));
    expect(screen.getByText('Data changed since Run 1. Showing Run 1.')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await waitFor(() => { expect(runs()?.[1]).toEqual(['ols', 'cluster', 'year', 'union']); });
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBeNull(); });
  });

  test.each(['Retry', 'Estimate'])('%s after an estimator picked on a locked model got no answer unlocks it as that pick would have (4.3, 5.5)', async (name) => {
    const threadId = await panel();
    show(threadId);
    await choose('Fixed effects');
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(1); });
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await choose('Random effects');
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Retry' });
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    heldRequest = null;
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => { expect(runs()?.[1]).toEqual(['re', 'cluster', 'nr', 'union']); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBeNull();
  });

  test.each(['its save failed', 'a term was moved since'])('Estimate of an estimator picked on a locked model takes the lock off, though %s (4.3, 5.5)', async (why) => {
    const threadId = await panel();
    show(threadId);
    await add('exper');
    await add('educ');
    await choose('Fixed effects');
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(1); });
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    const main = fakeMain();
    if (why === 'its save failed') vi.stubGlobal('ceteris', { ...main, invoke: (channel: Channel, input?: unknown) => (channel === 'project:appendLog' ? Promise.reject(new Error('the disk is full')) : main.invoke(channel, input)) });
    else heldRequest = { type: 'estimate', until: failing(await lost()) };
    await choose('Random effects');
    await screen.findByRole('button', { name: 'Estimate' });
    await settle();
    vi.stubGlobal('ceteris', main);
    heldRequest = null;
    expect(runs()).toHaveLength(1);
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    if (why !== 'its save failed') {
      within(equation()).getByRole('button', { name: /^educ\./ }).focus();
      await userEvent.setup().keyboard('{Alt>}{ArrowLeft}{/Alt}');
    }
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(2); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBeNull();
  });

  test.each(['Fixed effects', 'Random effects'])('an instruments row opened and closed after Pooled OLS picked on a locked %s model got no answer leaves the lock until Estimate gets its model (4.3, P2.3)', async (name) => {
    const threadId = await panel();
    show(threadId);
    await choose(name);
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(1); });
    const first = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, first, []));
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await choose('Pooled OLS');
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    const press = async (button: string) => {
      within(equation()).getByRole('button', { name: /^union[,.]/ }).focus();
      await userEvent.keyboard('{Enter}');
      await userEvent.click(await screen.findByRole('button', { name: button }));
      await settle();
    };
    await press('Use instruments for union');
    expect(screen.getByRole('group', { name: 'Instruments for union' })).toBeTruthy();
    expect(written?.threads[0]?.lockedRunId).toBe(first);
    await press('Stop using instruments');
    expect(screen.queryByRole('group', { name: 'Instruments for union' })).toBeNull();
    expect(written?.threads[0]?.lockedRunId).toBe(first);
    await press('Use instruments for union');
    await estimate();
    await waitFor(() => { expect(runs()?.[1]?.[0]).toBe('ols'); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBeNull();
  });

  test('a term taken out after Pooled OLS picked on a locked model got no answer takes the lock off with it, its instruments row too (4.3, P2.3)', async () => {
    const threadId = await panel();
    show(threadId);
    await add('exper');
    await choose('Fixed effects');
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(1); });
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await choose('Pooled OLS');
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    within(equation()).getByRole('button', { name: /^exper[,.]/ }).focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Use instruments for exper' }));
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    await userEvent.keyboard('{Escape}');
    within(equation()).getByRole('button', { name: /^exper[,.]/ }).focus();
    await userEvent.keyboard('{Delete}');
    expect(screen.queryByRole('group', { name: 'Instruments for exper' })).toBeNull();
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBeNull(); });
  });

  test('a second estimator picked after one got no answer leaves the lock until Estimate gets its model (4.3, 5.5)', async () => {
    const threadId = await panel();
    show(threadId);
    await choose('Fixed effects');
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(1); });
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await choose('Random effects');
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    await choose('Pooled OLS');
    await settle();
    expect(runs()).toHaveLength(1);
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    await estimate();
    await waitFor(() => { expect(runs()?.[1]?.[0]).toBe('ols'); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBeNull();
  });

  test.each(['Retry', 'Estimate'])('%s after an estimator picked on a locked model got no answer leaves one locked since locked (5.5)', async (name) => {
    const threadId = await panel();
    show(threadId);
    await choose('Fixed effects');
    await estimate();
    await waitFor(() => { expect(runs()).toHaveLength(1); });
    const lockOne = () => act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    await lockOne();
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await choose('Random effects');
    await screen.findByRole('button', { name: 'Retry' });
    await act(() => store.actions.unlock(threadId));
    await lockOne();
    const user = userEvent.setup();
    // No answer again, so the next try is of an estimator that waits beside the later lock.
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await user.click(screen.getByRole('button', { name }));
    await settle();
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => { expect(runs()).toHaveLength(2); });
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
  });

  test('a panel declared after a run ticks no estimator until one is chosen', async () => {
    columns = PANEL;
    focus = 'union';
    show(await ready());
    await estimate();
    await act(() => store.actions.setPanel(hash, { unit: 'nr', time: 'year' }));
    await userEvent.setup().click(chip());
    expect((await screen.findAllByRole('menuitemradio')).map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
  });

  test('a run asked for under no panel has its SE type off on one declared since, and says why, until an estimator is chosen', async () => {
    columns = PANEL;
    focus = 'union';
    show(await ready());
    await estimate();
    expect(seChip().getAttribute('aria-disabled')).toBe('false');
    await act(() => store.actions.setPanel(hash, { unit: 'nr', time: 'year' }));
    expect(seChip().getAttribute('aria-disabled')).toBe('true');
    expect(seChip().getAttribute('aria-description')).toBe('Off: this run was asked for under no panel. Estimate it with an estimator first.');
    expect(seChip().getAttribute('aria-label')).toBe('Standard error type: HC1');
    await userEvent.setup().click(seChip());
    expect(screen.queryByRole('menu')).toBeNull();
    await add('exper');
    await choose('Fixed effects');
    expect(seChip().getAttribute('aria-disabled')).toBe('true');
    expect(runs()).toEqual([['ols', 'HC1', null, 'union']]);
    await estimate();
    await waitFor(() => { expect(runs()?.[1]).toEqual(['fe', 'cluster', 'nr', 'union,exper']); });
    await waitFor(() => { expect(seChip().getAttribute('aria-disabled')).toBe('false'); });
    expect(seChip().getAttribute('aria-description')).toBeNull();
    await pickSe('Classical');
    await waitFor(() => { expect(runs()?.[2]).toEqual(['fe', 'classical', null, 'union,exper']); });
  });

  test('a start from a row that differs only in its SE type changes nothing of a run asked for under no panel, since the next model takes none of its SEs (P2.2)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.lock(threadId, run.id, []);
    const row = await store.actions.estimateAlternative(threadId, run.id, { ...run.spec, se: 'classical' }, true);
    await store.actions.promote(threadId, run.id, row?.id ?? '', true);
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    expect(screen.queryByText(/changed since/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Next: Check' })).toBeTruthy();
    await choose('Pooled OLS');
    await waitFor(() => { expect(runs()?.at(-1)).toEqual(['ols', 'cluster', 'nr', 'union']); });
  });

  test('starting from a standard row keeps its SEs and the pooled OLS its locked model chose on the panel', async () => {
    const threadId = await panel();
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' };
    const { run } = await store.actions.estimate(threadId, draftOf(spec));
    await store.actions.lock(threadId, run.id, []);
    const row = await store.actions.estimateAlternative(threadId, run.id, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'classical' }, true);
    await store.actions.promote(threadId, run.id, row?.id ?? '', true);
    show(threadId);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    await userEvent.setup().click(chip());
    expect((await screen.findAllByRole('menuitemradio')).map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    await userEvent.setup().keyboard('{Escape}');
    await estimate();
    await waitFor(() => { expect(seChip().textContent).toBe('SE: classical'); });
  });

  test('a run asked for under no panel that gets no answer once the project is open again keeps its chips, so an estimator can be chosen (P2.2, section 8)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    vi.spyOn(store.actions, 'runView').mockRejectedValueOnce(await lost());
    show(threadId);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(chip().textContent).toBe('OLS');
    expect(seChip().getAttribute('aria-disabled')).toBe('true');
    await choose('Random effects');
    await waitFor(() => { expect(runs()?.at(-1)?.[0]).toBe('re'); });
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(document.activeElement).toBe(chip());
  });

  test('a row’s model that the user estimates is announced by its own number (5.10)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.lock(threadId, run.id, []);
    await store.actions.estimateAlternative(threadId, run.id, { ...run.spec, se: 'classical' }, true);
    show(threadId);
    await onScreen('Run 1:');
    await pickSe('Classical');
    await onScreen('Run 2:');
    expect(said()).toBe('Estimated Run 2.');
  });

  test('a run is announced by its number within its own estimand', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.newEstimand('Again?', hash);
    const again = written?.threads.at(-1)?.id ?? '';
    await store.actions.editEstimand(again, { ...written?.threads[0]?.estimand, text: 'Again?' });
    const thread = written?.threads.at(-1);
    if (thread) await store.actions.setCard(again, () => confirmCard(thread));
    show(again);
    await add('tenure');
    await estimate();
    await onScreen('Run 1:');
    expect(said()).toBe('Estimated Run 1.');
  });

  test('starting from a row the app filled in after a declaration chooses no pooled OLS for a locked model asked for under none', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'HC1' };
    const a = (await store.actions.estimate(threadId, draftOf(spec))).run.id;
    await store.actions.lock(threadId, a, []);
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    for (const asked of [{ ...spec, se: 'HC0' as const }, { ...spec, estimator: { kind: 'fe' as const, unit: 'nr' }, se: 'cluster' as const, clusterBy: 'nr' }]) {
      const row = await store.actions.estimateAlternative(threadId, a, asked, true);
      await store.actions.promote(threadId, a, row?.id ?? '', true);
    }
    show(threadId);
    const user = userEvent.setup();
    const ticked = async () => {
      await user.click(chip());
      const options = await screen.findAllByRole('menuitemradio');
      const on = options.map((o) => o.getAttribute('aria-checked'));
      await user.keyboard('{Escape}');
      return on;
    };
    await waitFor(chip);
    await choose('Random effects');
    await waitFor(() => { expect(runs()?.at(-1)?.[0]).toBe('re'); });
    await user.click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    expect(await ticked()).toEqual(['false', 'false', 'false']);
    expect(estimateButton()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 3' }));
    expect(await ticked()).toEqual(['false', 'true', 'false']);
    expect(estimateOff()).toBeNull();
    expect(seChip().getAttribute('aria-disabled')).toBe('true');
  });

  /** Asked for under one declaration, or none, with another since: what each of Model's actions does with the run (P2.2). */
  describe('once the panel is declared, changed or removed since a run', () => {
    type Panel = { unit: string; time: string | null } | null;
    const NR = { unit: 'nr', time: 'year' };
    const YEAR = { unit: 'year', time: null };
    const NR_ALONE = { unit: 'nr', time: null };
    const BY_NR = { se: 'cluster', clusterBy: 'nr' } as const;
    const ols: ModelSpec = { outcome: 'lwage', regressors: ['union', 'educ'], estimator: { kind: 'ols' }, se: 'HC1' };
    const robust = { ols, '2sls': { ...ols, estimator: { kind: '2sls', endogenous: 'union', instruments: ['exper'] } } } satisfies Record<string, ModelSpec>;
    const byNr = {
      ols: { ...ols, ...BY_NR },
      '2sls': { ...robust['2sls'], ...BY_NR },
      fe: { ...ols, estimator: { kind: 'fe', unit: 'nr' }, ...BY_NR },
    } satisfies Record<string, ModelSpec>;
    const nameOf = (spec: ModelSpec) => `${spec.estimator.kind}${'unit' in spec.estimator ? ` by ${spec.estimator.unit}` : ''}, ${spec.se === 'cluster' ? spec.clusterBy : spec.se}`;

    const UNCHOSEN = 'Choose estimator';
    const ASKED_UNDER_NONE = 'Off: this run was asked for under no panel. Estimate it with an estimator first.';
    const IV_UNDER_NONE = 'Off: this run was asked for under no panel. Choose Pooled OLS, then name its instruments again.';
    const UNIT_GONE = 'Off: nr is no longer the panel’s unit. Estimate the equation again first.';
    const RETRY_UNDER_NONE = 'It has no Retry, since it was asked for under no panel. Choose an estimator first.';
    const RETRY_UNIT_GONE = 'It has no Retry, since nr is no longer the panel’s unit.';

    type Cell = { asked: string; spec: ModelSpec; under: Panel; since: Panel; next: string; retry: string; se: string; row: string };
    // next: what Estimate gives with a term added, also on a start from the run; row: on a start from an SE row or one
    // without a debatable control. A comma has the estimator and its SEs; anything else is why the action is off.
    const cells: Cell[] = [
      { asked: 'OLS under none, one declared', spec: robust.ols, under: null, since: NR, next: UNCHOSEN, retry: RETRY_UNDER_NONE, se: ASKED_UNDER_NONE, row: UNCHOSEN },
      { asked: 'OLS under none clustered by the unit declared since', spec: byNr.ols, under: null, since: NR, next: UNCHOSEN, retry: RETRY_UNDER_NONE, se: ASKED_UNDER_NONE, row: UNCHOSEN },
      { asked: '2SLS under none, one declared', spec: robust['2sls'], under: null, since: NR, next: UNCHOSEN, retry: RETRY_UNDER_NONE, se: IV_UNDER_NONE, row: UNCHOSEN },
      { asked: 'OLS under none, none since', spec: robust.ols, under: null, since: null, next: 'ols, HC1', retry: 'ols, HC1', se: 'ols, classical', row: 'ols, HC1' },
      { asked: 'pooled OLS, another unit', spec: byNr.ols, under: NR, since: YEAR, next: 'ols, year', retry: 'ols, nr', se: 'ols, classical', row: 'ols, year' },
      { asked: 'pooled OLS, removed', spec: byNr.ols, under: NR, since: null, next: 'ols, nr', retry: 'ols, nr', se: 'ols, classical', row: 'ols, nr' },
      { asked: 'pooled OLS, no time column', spec: byNr.ols, under: NR, since: NR_ALONE, next: 'ols, nr', retry: 'ols, nr', se: 'ols, classical', row: 'ols, nr' },
      { asked: '2SLS, another unit', spec: byNr['2sls'], under: NR, since: YEAR, next: '2sls, year', retry: '2sls, nr', se: '2sls, classical', row: '2sls, year' },
      { asked: '2SLS, removed', spec: byNr['2sls'], under: NR, since: null, next: '2sls, nr', retry: '2sls, nr', se: '2sls, classical', row: '2sls, nr' },
      { asked: 'fixed effects, another unit', spec: byNr.fe, under: NR, since: YEAR, next: 'fe by year, year', retry: RETRY_UNIT_GONE, se: UNIT_GONE, row: 'fe by year, year' },
      { asked: 'fixed effects, removed', spec: byNr.fe, under: NR, since: null, next: 'ols, HC1', retry: RETRY_UNIT_GONE, se: UNIT_GONE, row: 'ols, HC1' },
      { asked: 'fixed effects, no time column', spec: byNr.fe, under: NR, since: NR_ALONE, next: 'fe by nr, nr', retry: 'fe by nr, nr', se: 'fe by nr, classical', row: 'fe by nr, nr' },
    ];

    async function made({ spec, under }: Cell) {
      columns = PANEL;
      focus = 'union';
      constantWithin = [];
      const threadId = await ready();
      await store.actions.setPanel(hash, under);
      return { threadId, first: (await store.actions.estimate(threadId, draftOf(spec))).run.id };
    }
    /** The model on screen, and that it is on record under the panel declared now. */
    const onRecord = async (threadId: string, since: Panel) => {
      await settle();
      const run = written?.runs.find((r) => r.id === store.shownRun(threadId)?.id);
      if (!run) throw new Error('no run on screen');
      expect(run.panel).toEqual(since);
      return nameOf(run.spec);
    };
    /** 2SLS's results are two tables. */
    const tables = () => screen.findAllByRole('table');
    const estimateNow = async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
      await tables();
      await settle();
    };
    /** What the next estimate is of once a term is added, or what the chip asks for first. */
    async function nextOf(threadId: string, since: Panel) {
      await add('wage');
      if (estimateOff() === NO_ESTIMATOR) return chip().textContent;
      await estimateNow();
      expect(written?.runs.at(-1)?.spec.regressors).toContain('wage');
      return onRecord(threadId, since);
    }

    test.each(cells)('Estimate: $asked', async (cell) => {
      const { threadId } = await made(cell);
      await store.actions.setPanel(hash, cell.since);
      show(threadId);
      await tables();
      expect(await nextOf(threadId, cell.since)).toBe(cell.next);
    });

    test.each(cells)('the start from a run: $asked', async (cell) => {
      const { threadId } = await made(cell);
      await store.actions.estimate(threadId, draftOf({ ...cell.spec, regressors: ['union'] }));
      await store.actions.setPanel(hash, cell.since);
      show(threadId);
      await onScreen('Run 2:');
      await startsFrom(1);
      await onScreen('Run 1:');
      expect(await nextOf(threadId, cell.since)).toBe(cell.next);
    });

    test.each(cells)('Retry: $asked', async (cell) => {
      columns = PANEL;
      focus = 'union';
      constantWithin = [];
      const threadId = await ready();
      await store.actions.setPanel(hash, cell.under);
      show(threadId);
      heldRequest = { type: 'estimate', until: failing(await lost()) };
      await act(() => store.actions.estimate(threadId, draftOf(cell.spec)).catch(() => undefined));
      heldRequest = null;
      await act(() => store.actions.setPanel(hash, cell.since));
      expect(note()).toContain('No answer came.');
      const retry = screen.queryByRole('button', { name: 'Retry' });
      if (!retry) {
        expect(note()).toContain(`No answer came. ${cell.retry}`);
        // A way on is there: an estimator to choose, or the equation to estimate.
        if (cell.since === null) expect(estimateOff()).toBeNull();
        else expect(chip()).toBeTruthy();
        return;
      }
      expect(note()).not.toContain('no Retry');
      await userEvent.setup().click(retry);
      await onScreen('Run 1:');
      expect(await onRecord(threadId, cell.since)).toBe(cell.retry);
    });

    test.each(cells)('the SE type chip: $asked', async (cell) => {
      const { threadId } = await made(cell);
      await store.actions.setPanel(hash, cell.since);
      show(threadId);
      await tables();
      const off = seChip().getAttribute('aria-description');
      if (off !== null) {
        expect([seChip().getAttribute('aria-disabled'), off]).toEqual(['true', cell.se]);
        return;
      }
      await pickSe('Classical');
      await waitFor(() => { expect(runs()).toHaveLength(2); });
      expect(await onRecord(threadId, cell.since)).toBe(cell.se);
    });

    test.each(cells.flatMap((cell) => (['SE', 'debatable'] as const).flatMap((row) => (['before', 'after'] as const).map((filled) => ({ ...cell, kindOfRow: row, filled })))))('the start from a row ($kindOfRow, filled in $filled): $asked', async (cell) => {
      const { threadId, first } = await made(cell);
      await store.actions.lock(threadId, first, []);
      const fill = async () => {
        const [spec, standard] = cell.kindOfRow === 'debatable' ? [{ ...cell.spec, regressors: ['union'] }, undefined] : [{ ...ols, estimator: cell.spec.estimator, se: 'classical' as const }, true as const];
        const row = await store.actions.estimateAlternative(threadId, first, spec, standard);
        await store.actions.promote(threadId, first, row?.id ?? '', standard);
      };
      if (cell.filled === 'before') await fill();
      await store.actions.setPanel(hash, cell.since);
      if (cell.filled === 'after') await fill();
      show(threadId);
      await onScreen('Run 1:');
      await startsFrom(2);
      // The row stands beside the locked model it was made under, never on screen itself.
      expect(store.shownRun(threadId)?.id).toBe(first);
      expect(line()).toEqual(cell.kindOfRow === 'debatable' ? ['union'] : ['union', 'educ']);
      const next = await nextOf(threadId, cell.since);
      // The SE row's own SEs come along, where its estimator does.
      const own = cell.kindOfRow === 'SE' && cell.row !== UNCHOSEN && !(cell.spec.estimator.kind === 'fe' && cell.since === null);
      expect(next).toBe(own ? cell.row.replace(/, \w+$/, ', classical') : cell.row);
    });

    const onPanel = cells.filter(({ since }) => since !== null).flatMap((cell) => ([['Pooled OLS', 'ols'], ['Fixed effects', 'fe']] as const).map(([option, kind]) => ({ ...cell, option, kind })));
    const chosen = ({ kind, since }: (typeof onPanel)[number]) => `${kind === 'fe' ? `fe by ${since?.unit ?? ''}` : 'ols'}, ${since?.unit ?? ''}`;
    test.each(onPanel)('$option chosen: $asked', async (cell) => {
      const { threadId } = await made(cell);
      await store.actions.setPanel(hash, cell.since);
      show(threadId);
      await tables();
      await userEvent.setup().click(chip());
      const option = await screen.findByRole('menuitemradio', { name: new RegExp(`^${cell.option}`) });
      if (cell.kind === 'fe' && cell.spec.estimator.kind === '2sls' && cell.under) {
        expect([option.getAttribute('aria-disabled'), option.textContent]).toEqual(['true', expect.stringContaining('Off: instruments with fixed effects come later.')]);
        return;
      }
      fireEvent.click(option);
      // The run's own model reopens it, under the panel it was asked for on.
      expect(await onRecord(threadId, chosen(cell) === nameOf(cell.spec) && cell.under ? cell.under : cell.since)).toBe(chosen(cell));
      expect(seChip().getAttribute('aria-disabled')).toBe('false');
    });

    test.each(onPanel.filter((cell) => chosen(cell) !== nameOf(cell.spec) && !(cell.kind === 'fe' && cell.under && cell.spec.estimator.kind === '2sls')).flatMap((cell) => (['stopped', 'bad-request'] as const).map((failure) => ({ ...cell, failure }))))('$option refused ($failure): $asked', async (cell) => {
      const { EngineError } = await import('@ceteris/engine-bridge');
      const { threadId, first } = await made(cell);
      await store.actions.lock(threadId, first, []);
      await store.actions.setPanel(hash, cell.since);
      const step = show(threadId);
      await tables();
      heldRequest = { type: 'estimate', until: failing(new EngineError({ kind: cell.failure, message: 'No answer came.' })) };
      await choose(cell.option);
      await settle();
      heldRequest = null;
      // Kept too once the user has left Model and come back.
      step.unmount();
      show(threadId);
      await tables();
      expect(screen.queryByRole('button', { name: 'Next: Check' })).toBeNull();
      expect(estimateOff()).toBeNull();
      expect(written?.threads[0]?.lockedRunId).toBe(first);
      await estimateNow();
      expect(await onRecord(threadId, cell.since)).toBe(chosen(cell));
      // The model changed, so the lock goes, as it does when nothing refuses the choice (4.3).
      expect(written?.threads[0]?.lockedRunId).toBeNull();
    });
  });

  test('a first Estimate with no answer under no panel is no choice of pooled OLS once a panel is declared (P2.2)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    show(threadId);
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    await act(() => store.actions.setPanel(hash, { unit: 'nr', time: 'year' }));
    expect(chip().textContent).toBe('Choose estimator');
    expect(estimateOff()).toBe(NO_ESTIMATOR);
    expect(note()).toMatch(/asked for under no panel\. Choose an estimator first\.$/);
    await choose('Pooled OLS');
    expect(estimateOff()).toBeNull();
  });

  test('an estimate asked for under no panel asks for no estimator where the run on screen has one chosen (P2.2)', async () => {
    const PANEL_NOW = { unit: 'nr', time: 'year' };
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    await store.actions.setPanel(hash, PANEL_NOW);
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    await store.actions.setPanel(hash, null);
    show(threadId);
    await screen.findByRole('table');
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC3');
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    await act(() => store.actions.setPanel(hash, PANEL_NOW));
    expect(chip().textContent).toBe('Pooled OLS');
    expect(note()).toMatch(/It has no Retry, since it was asked for under no panel\.$/);
    expect(seChip().getAttribute('aria-disabled')).toBe('false');
  });

  test('the instrument of a 2SLS run asked for under no panel can be added to the equation once a panel is declared (P2.3)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['union'], estimator: { kind: '2sls', endogenous: 'union', instruments: ['exper'] }, se: 'HC1' }));
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await screen.findAllByRole('table');
    await add('exper');
    expect(line()).toEqual(['union', 'exper']);
  });

  test('a fixed effects run whose unit was renamed keeps its SE type chip (P2.2)', async () => {
    const threadId = await panel();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'fe' }, se: { se: 'classical' } });
    await store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'nr', to: 'person' } }]);
    show(threadId);
    await screen.findByRole('table');
    expect(seChip().getAttribute('aria-disabled')).toBe('false');
  });

  test('a fixed effects estimate with no answer has no Retry once its unit is renamed, and says nothing of the panel (5.5, P2.2)', async () => {
    const threadId = await panel();
    show(threadId);
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await act(() => store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['union'], estimator: { kind: 'fe' }, se: { se: 'classical' } }).catch(() => undefined));
    heldRequest = null;
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'nr', to: 'person' } }]));
    expect(note()).toMatch(/No answer came\. It has no Retry, since nr is no longer a variable’s name\.$/);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('pooled OLS chosen for a run already clustered by the unit declared since waits for Estimate, named as what changed (P2.2)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['union'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' }));
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Next: Check' })).toBeTruthy();
    await add('exper');
    await choose('Pooled OLS');
    within(equation()).getByRole('button', { name: /^exper[,.]/ }).focus();
    await userEvent.keyboard('{Delete}');
    expect(line()).toEqual(['union']);
    expect(screen.getByText('Estimator changed since Run 1 (pooled OLS). Showing Run 1.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next: Check' })).toBeNull();
    await estimate();
    await waitFor(() => { expect(seChip().getAttribute('aria-disabled')).toBe('false'); });
    expect(written?.runs.map((r) => r.panel)).toEqual([{ unit: 'nr', time: 'year' }]);
    expect(screen.getByRole('button', { name: 'Next: Check' })).toBeTruthy();
  });

  test('a row without a debatable control is the user’s once they estimate its model, and brings the pooled OLS they chose (5.8, P2.2)', async () => {
    columns = PANEL;
    focus = 'union';
    const threadId = await ready();
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['union', 'exper'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' };
    const { run } = await store.actions.estimate(threadId, draftOf(spec));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    const row = await store.actions.estimateAlternative(threadId, run.id, { ...spec, regressors: ['union'] });
    await store.actions.promote(threadId, run.id, row?.id ?? '');
    show(threadId);
    await onScreen('Run 1:');
    await startsFrom(2);
    expect(chip().textContent).toBe('Choose estimator');
    expect(estimateOff()).toBe(NO_ESTIMATOR);
    await choose('Pooled OLS');
    await estimate();
    await onScreen('Run 2:');
    expect(screen.getByText(/^Reopened Run 2/)).toBeTruthy();
    expect(runs()).toHaveLength(2);
    await startsFrom(1);
    await startsFrom(2);
    await onScreen('Run 2:');
    expect(chip().textContent).toBe('Pooled OLS');
    expect(screen.getByRole('button', { name: 'Next: Check' })).toBeTruthy();
  });

  test('the Standard errors note says nothing of HC1 or HC3 on a panel estimator, which has neither', async () => {
    explanations = 'detailed';
    show(await panel());
    await choose('Random effects');
    await estimate();
    await pickSe('Classical');
    await waitFor(() => { expect(runs()).toHaveLength(2); });
    const note = await screen.findByText(/^Classical standard errors assume/);
    expect(note.textContent).toContain('SEs clustered by nr allow for both');
    expect(note.textContent).not.toMatch(/HC1|HC3/);
  });

  test('fixed effects’ table has no constant and ends with the absorbed units; Fit waits for the lock', async () => {
    const threadId = await panel();
    const shown = show(threadId);
    await choose('Fixed effects');
    await estimate();
    expect(screen.queryByRole('row', { name: /^constant/ })).toBeNull();
    const last = within(screen.getByRole('table')).getAllByRole('row').at(-1);
    expect(last?.textContent).toBe('unit effects (nr)545 absorbed, no constant');
    expect(screen.queryByRole('group', { name: 'Fit' })).toBeNull();
    const pairs = (group: string) => [...screen.getByRole('group', { name: group }).querySelectorAll('dl > div')].map((d) => [...d.children].map((c) => c.textContent));
    expect(pairs('Sample')).toEqual([['Number of obs', '526'], ['Units (nr)', '545'], ['Rows per unit: fewest', '8'], ['average', '8.0'], ['most', '8'], ['Units − 1 (df for t)', '525']]);
    expect(page()).not.toContain('0.5547');
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    shown.unmount();
    show(threadId);
    await screen.findByRole('group', { name: 'Fit' });
    expect(pairs('Fit')).toEqual([['R-squared (within)', '0.6543'], ['Error variance from units', '0.5547'], ['F(0, 525)', '65.43'], ['Prob > F', '< 0.001']]);
  });

  test('the period dummies are one group though every term fits, and it opens on them', async () => {
    show(await panel());
    await add('exper');
    await add('year, 2 dummies');
    await add('educ');
    expect(line()).toEqual(['union', 'exper', 'year2', 'educ']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^year ?2$/ }));
    expect(within(screen.getByRole('group', { name: 'Terms in the open groups' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['d81', 'd82']);
    // One step takes a term past the whole group, as it looks on the line.
    screen.getByRole('button', { name: /^educ\./ }).focus();
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(line().slice(0, 4)).toEqual(['union', 'exper', 'educ', 'year2']);
  });

  describe('a refused estimate', () => {
    const line_ = () => screen.queryByRole('group', { name: /fixed effects can’t|random effects can’t/ });
    const buttons = () => within(line_() as HTMLElement).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);
    async function refusedOn(...terms: string[]) {
      show(await panel());
      for (const name of terms) await add(name);
      await choose('Fixed effects');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
      await waitFor(() => { expect(line_()).toBeTruthy(); });
    }

    test('names every regressor with its reason in one line that takes focus, marks each, and its buttons do what they say', async () => {
      unheld = { neverChange: ['educ'], collinear: [{ terms: ['exper', 'd81', 'd82'], leaveOut: ['exper'] }] };
      await refusedOn('educ', 'exper', 'year, 2 dummies');
      expect(line_()?.querySelector('.card-note-text')?.textContent).toBe(
        'educ never changes within nr, so fixed effects can’t estimate it. Within nr, exper moves one for one with the period dummies, so fixed effects can’t tell them apart.',
      );
      expect(document.activeElement).toBe(line_());
      expect(buttons().slice(0, 4)).toEqual(['Leave educ out', 'Leave exper out', 'Leave year out', 'Use random effects']);
      expect(document.querySelectorAll('.eq button.term-refused')).toHaveLength(2);
      expect(screen.queryByText('The first reason only.')).toBeNull();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Leave educ out' }));
      expect(line()).toEqual(['union', 'exper', 'year2']);
      expect(line_()?.textContent).not.toContain('educ');
      expect(document.activeElement).toBe(line_());
      await user.click(screen.getByRole('button', { name: 'Leave year out' }));
      expect(line()).toEqual(['union', 'exper']);
      expect(line_()).toBeNull();
      expect(document.activeElement).toBe(estimateButton());
      expect(document.querySelectorAll('.term-refused')).toHaveLength(0);
      expect(runs()).toEqual([]);
    });

    test('Use random effects keeps the equation, takes the line away and leaves Estimate to the user', async () => {
      unheld = { neverChange: ['educ'], collinear: [] };
      await refusedOn('educ');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Use random effects' }));
      expect(line_()).toBeNull();
      expect(chip().textContent).toBe('Random effects');
      expect(document.activeElement).toBe(estimateButton());
      await estimate();
      expect(runs()).toEqual([['re', 'cluster', 'nr', 'union,educ']]);
    });

    test('the variable of interest is named but gets no button, and a set with no answer offers each of its terms', async () => {
      unheld = { neverChange: ['union'], collinear: [{ terms: ['educ', 'exper', 'd81', 'd82'], leaveOut: null }] };
      await refusedOn('educ', 'exper', 'year, 2 dummies');
      expect(line_()?.querySelector('.card-note-text')?.textContent).toBe(
        'union never changes within nr, so fixed effects can’t estimate it. Within nr, educ, exper and the period dummies move together exactly, so fixed effects can’t tell them apart.',
      );
      expect(buttons().slice(0, 4)).toEqual(['Leave educ out', 'Leave exper out', 'Leave year out', 'Use random effects']);
    });

    test('a regressor folded into a group marks the group, by name and by sign, and the measuring copy has no stray count', async () => {
      const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
      const box = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(350);
      unheld = { neverChange: ['educ'], collinear: [{ terms: ['exper', 'd81', 'd82'], leaveOut: ['exper'] }] };
      await refusedOn('educ', 'exper', 'year, 2 dummies');
      const group = screen.getByRole('button', { name: 'controls, 2 terms, 2 refused by fixed effects' });
      expect(group.classList).toContain('term-refused');
      expect(screen.getByRole('button', { name: /^year ?2$/ }).classList).not.toContain('term-refused');
      expect([...document.querySelectorAll('[data-m="group"]')].map((g) => g.textContent)).toEqual(['+controls2', '+year2']);
      width.mockRestore();
      box.mockRestore();
    });

    test('Leave year out keeps the period dummy that is the variable of interest, and the draft', async () => {
      unheld = { neverChange: [], collinear: [{ terms: ['exper', 'd81', 'd82'], leaveOut: null }] };
      columns = PANEL;
      focus = 'd81';
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
      show(threadId);
      for (const name of ['exper', 'year, 2 dummies']) await add(name);
      await choose('Fixed effects');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
      await waitFor(() => { expect(line_()).toBeTruthy(); });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Leave year out' }));
      expect(line()).toEqual(['d81', 'exper']);
      expect(chip().textContent).toBe('Fixed effects');
    });

    test('a period dummy that never changes within a unit can be left out too', async () => {
      unheld = { neverChange: ['d82'], collinear: [] };
      await refusedOn('year, 2 dummies');
      expect(buttons().slice(0, 2)).toEqual(['Leave year out', 'Use random effects']);
    });

    test('Use random effects back on a random effects run leaves nothing to estimate, so focus goes to the chip', async () => {
      unheld = { neverChange: ['educ'], collinear: [] };
      show(await panel());
      await add('educ');
      await choose('Random effects');
      await estimate();
      await choose('Fixed effects');
      await waitFor(() => { expect(document.activeElement).toBe(line_()); });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Use random effects' }));
      expect(estimateButton()).toBeNull();
      expect(document.activeElement).toBe(chip());
    });

    test('from the results the refused choice waits: the run stays, its line says the estimator, and focus goes to the reason', async () => {
      unheld = { neverChange: ['educ'], collinear: [] };
      show(await panel());
      await add('educ');
      await choose('Pooled OLS');
      await estimate();
      await choose('Fixed effects');
      await waitFor(() => { expect(document.activeElement).toBe(line_()); });
      expect(screen.getByText(/Estimator changed since Run 1 \(fixed effects\)/)).toBeTruthy();
      expect(chip().textContent).toBe('Pooled OLS');
      expect(estimateOff()).toBeNull();
      expect(runs()).toHaveLength(1);
    });

    test('rows that repeat a unit and period are counted, with the way to them in Clean', async () => {
      repeats = 12;
      await refusedOn();
      expect(line_()?.textContent).toContain('12 rows repeat an nr and year, so fixed and random effects can’t estimate this.');
      expect(document.activeElement).toBe(line_());
      await userEvent.setup().click(screen.getByRole('button', { name: 'See them in Clean' }));
      expect(written?.reached[hash]).toContain('clean');
    });
  });
});

describe('instruments (P2.3)', () => {
  const held = () => within(row()).queryAllByRole('button', { name: /takes it out of the instruments/ }).map((b) => b.textContent);
  const specs = () => asked.filter((a) => a.type === 'estimate').map((a) => a.payload.spec as ModelSpec);
  /** Values left on Model by another step or an earlier visit. */
  async function leave(threadId: string, change: Partial<Draft>) {
    const [{ leaveDraft }, { heldDraft }] = await Promise.all([import('../../../ui/place'), import('./useModelDraft')]);
    const model = `project/estimand/${threadId}/model`;
    leaveDraft(model, 'draft', { ...heldDraft(model), ...change });
  }
  const stop = async () => {
    await userEvent.click(chip('educ'));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop using instruments' }));
  };
  const estimateNow = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Estimate' }));
  };

  test('are named from the regressor’s details card and the keyboard, and make the model 2SLS until the last is out', async () => {
    show(await ready());
    await add('exper');
    await use('educ');
    expect(row().textContent).toBe('Instruments for educeduc=Drag a variable in+ exper');
    expect(screen.getByText('OLS until the row holds an instrument')).toBeTruthy();
    await instrument('tenure');
    await instrument('female');
    expect(held()).toEqual(['tenure', 'female']);
    expect(said()).toBe('Added female to the instruments for educ.');
    expect(line()).toEqual(['educ', 'exper']);
    expect(within(tray()).queryByRole('button', { name: /^tenure/ })).toBeNull();
    expect(screen.getByText('2SLS')).toBeTruthy();
    await estimateNow();
    await screen.findByRole('button', { name: /Next: Check/ });
    expect(specs().at(-1)).toMatchObject({ regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure', 'female'] }, se: 'HC1' });
    // Focus in the equation turns Enter back to it.
    act(() => { chip('exper').focus(); });
    await add('wage');
    expect(line()).toContain('wage');
    for (const name of ['tenure', 'female']) {
      within(row()).getByRole('button', { name: new RegExp(`^${name}`) }).focus();
      await userEvent.keyboard('{Delete}');
    }
    expect(said()).toBe('Took female out of the instruments.');
    expect(document.activeElement).toBe(within(row()).getByRole('button', { name: /^Add an instrument/ }));
    expect(screen.getByText(/estimator: OLS/)).toBeTruthy();
    await estimateNow();
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: 'ols' } }); });
  });

  test('one added while the first estimate runs keeps that model, under the instruments it was asked for, and the row waits for Estimate (5.4)', async () => {
    show(await ready());
    await use('educ');
    await instrument('tenure');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await waitFor(() => { expect(specs()).toHaveLength(1); });
    await instrument('female');
    gate.resolve(undefined);
    heldRequest = null;
    expect(await screen.findByText(/^Equation changed since Run 1 \(\+ instrument: female\)\./)).toBeTruthy();
    expect(written?.runs.map((r) => r.spec.estimator)).toEqual([{ kind: '2sls', endogenous: 'educ', instruments: ['tenure'] }]);
    expect(held()).toEqual(['tenure', 'female']);
    // The row has changed since, so Enter in the tray still adds there.
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage. Enter adds it to the instruments for educ');
  });

  test('a 2SLS estimate with no answer is named with its instruments, and Retry asks for it again once the row is closed (5.5)', async () => {
    show(await ready());
    await add('exper');
    await use('educ');
    await instrument('tenure');
    await instrument('female');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await stop();
    await act(async () => { gate.reject(await lost()); });
    heldRequest = null;
    await settle();
    expect(document.querySelector('.card-note-warn')?.textContent).toContain('lwage on educ, exper (2SLS, instruments for educ: tenure, female; HC1 SEs): No answer came.');
    asked = [];
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 1:');
    expect(specs()).toEqual([{ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure', 'female'] }, se: 'HC1' }]);
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
  });

  test('taken away while the model is estimated, they leave the next one the SEs it had (5.5)', async () => {
    show(await ready());
    await estimateNow();
    await pickSe('HC3');
    await onScreen('Run 2:');
    await use('educ');
    await instrument('tenure');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await stop();
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 3:');
    await add('exper');
    await estimateNow();
    await onScreen('Run 4:');
    expect(specs().at(-1)).toEqual({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC3' });
  });

  test('added and taken away while an SE type is estimated, they leave the next model that type (5.5)', async () => {
    show(await ready());
    await estimateNow();
    await onScreen('Run 1:');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await use('educ');
    await instrument('tenure');
    await stop();
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 2:');
    await add('exper');
    await estimateNow();
    await onScreen('Run 3:');
    expect(specs().at(-1)).toMatchObject({ estimator: { kind: 'ols' }, se: 'HC0' });
  });

  test('a 2SLS estimate with no answer has no Retry once an instrument is renamed (5.5)', async () => {
    show(await ready());
    await use('educ');
    await instrument('tenure');
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await estimateNow();
    await screen.findByRole('button', { name: 'Retry' });
    heldRequest = null;
    await act(() => store.actions.renameColumn(hash, 'tenure', 'years'));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('on a panel, taken away while the model is estimated, they leave pooled OLS chosen (5.5, P2.3)', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    const choose = async (name: RegExp) => {
      await userEvent.click(screen.getByRole('button', { name: /^(Estimator: |Choose estimator)/ }));
      fireEvent.click(await screen.findByRole('menuitemradio', { name }));
    };
    await choose(/^Fixed effects/);
    await estimateNow();
    await onScreen('Run 1:');
    await add('exper');
    await choose(/^Pooled OLS/);
    await use('educ');
    await instrument('union');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await stop();
    gate.resolve(undefined);
    heldRequest = null;
    await onScreen('Run 2:');
    await estimateNow();
    await onScreen('Run 3:');
    expect(specs().at(-1)).toMatchObject({ estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' });
  });

  test('a refusal that comes once an instrument’s recipe has changed goes with it (5.5)', async () => {
    const threadId = await ready();
    const raised = (power: 2 | 3): TermRecipe[] => [{ id: `p${String(power)}`, name: 'tenure2', kind: 'power', inputs: ['tenure'], params: { power } }];
    await store.actions.changeTerms(hash, () => raised(2));
    show(threadId);
    await add('female');
    await use('educ');
    await instrument('tenure2');
    withConstant = true;
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await act(() => store.actions.changeTerms(hash, () => raised(3)));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    heldRequest = null;
    await settle();
    expect(screen.queryByText(/move together exactly/)).toBeNull();
  });

  test('are one regressor’s: another card’s action is off with why, and its own stops using them', async () => {
    show(await ready());
    await add('exper');
    await use('educ');
    await instrument('tenure');
    await userEvent.click(chip('exper'));
    const off = await screen.findByRole('button', { name: 'Use instruments for exper' });
    expect(off.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(off.getAttribute('aria-describedby') ?? '')?.textContent).toBe('educ has the instruments, and only one regressor can.');
    await userEvent.click(off);
    expect(held()).toEqual(['tenure']);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(chip('educ'));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop using instruments' }));
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
    expect(within(tray()).getByRole('button', { name: /^tenure\. Enter adds it to the equation/ })).toBeTruthy();
  });

  test('rule 5: before the lock the page holds nothing of the reduced form, nor of the variable of interest', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    await screen.findByRole('button', { name: /Next: Check/ });
    const runId = written?.runs[0]?.id ?? '';
    const hiddenNow = () => {
      const now = page();
      expect(secrets.filter((s) => now.includes(s))).toEqual([]);
      expect(reduced.filter((s) => now.includes(s))).toEqual([]);
    };
    await screen.findAllByText('0.027');
    hiddenNow();
    // The first stage has no outcome in it, so it shows, in two columns until it is expanded.
    const first = screen.getByRole('region', { name: 'First stage · F = 49.53' });
    expect(first.textContent).toMatch(/F\(1, 423\) = 49\.53.*F\(1, 1,423\) = 55\.40/);
    expect(within(first).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Term', 'Estimate', 'SE (HC1)', 'SEs', 'Statistic', 'p']);
    expect(screen.queryByRole('region', { name: /^Reduced form/ })).toBeNull();
    await userEvent.click(within(first).getByRole('button', { name: 'Expand First stage' }));
    expect(within(await screen.findByRole('dialog', { name: 'First stage' })).getByRole('columnheader', { name: '[95% conf. interval]' })).toBeTruthy();
    hiddenNow();
    expect((await store.actions.runView(runId)).reducedForm).toBeUndefined();
  });

  test('close with their regressor, when it leaves the equation', async () => {
    show(await ready());
    await add('exper');
    await use('exper');
    await screen.findByRole('group', { name: 'Instruments for exper' });
    chip('exper').focus();
    await userEvent.keyboard('{Delete}');
    expect(screen.queryByRole('group', { name: 'Instruments for exper' })).toBeNull();
    await add('exper');
    expect(screen.queryByRole('group', { name: 'Instruments for exper' })).toBeNull();
  });

  const judgments = () => asked.filter((a) => a.type === 'judgeInstrument').map((a) => a.payload);
  const inTray = (name: string) => within(tray()).getByRole('button', { name: new RegExp(`^${name}[,.]`) });

  test('the first one in takes the lock off an OLS model, and another one the lock off a 2SLS model, where the empty row left it (4.3)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimateNow();
    await onScreen('Run 1:');
    const locked = () => written?.threads[0]?.lockedRunId;
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    await use('educ');
    await settle();
    expect(locked()).toBe(written?.runs[0]?.id);
    await instrument('tenure');
    await waitFor(() => { expect(locked()).toBeNull(); });
    await estimateNow();
    await onScreen('Run 2:');
    await act(() => store.actions.lock(threadId, written?.runs[1]?.id ?? '', []));
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    await instrument('female');
    await waitFor(() => { expect(locked()).toBeNull(); });
  });

  test('one refused as it is added leaves the row and the lock as they were, with the reason in the line, on its chip and read out', async () => {
    const threadId = await ready();
    show(threadId);
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    await screen.findByRole('button', { name: /Next: Check/ });
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    const estimates = specs().length;
    await instrument('wage');
    expect(held()).toEqual(['tenure']);
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    expect(screen.getByRole('group', { name: BAD_INSTRUMENT.message })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take wage out' })).toBeNull();
    expect(said()).toBe(BAD_INSTRUMENT.message);
    expect(document.activeElement).toBe(inTray('wage'));
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage, refused as an instrument. Enter adds it to the instruments for educ');
    expect(specs()).toHaveLength(estimates);
    expect(judgments().at(-1)).toMatchObject({
      spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure', 'wage'] }, se: 'HC1' },
      instrument: 'wage',
      recipes: { lwage: { kind: 'log', inputs: ['wage'] } },
      recorded: expect.arrayContaining([{ name: 'lwage', inputs: ['wage'] }]) as unknown,
    });
    // The next change to the model answers it.
    await instrument('female');
    expect(held()).toEqual(['tenure', 'female']);
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage. Enter adds it to the instruments for educ');
  });

  test('two refused one after the other each keep their reason in the line and their mark, until the model changes', async () => {
    verdict = (instrument) => (instrument === 'wage' ? BAD_INSTRUMENT : instrument === 'exper' ? COLLINEAR_ONE : null);
    show(await ready());
    await use('educ');
    for (const name of ['wage', 'exper', 'wage']) {
      inTray(name).focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => { expect(row().querySelector('.iv-judging')).toBeNull(); });
    }
    expect(document.querySelector('.eq-refusal .card-note-text')?.textContent).toBe(`${BAD_INSTRUMENT.message} ${COLLINEAR_ONE.message}`);
    for (const name of ['wage', 'exper']) expect(inTray(name).getAttribute('aria-label')).toMatch(/, refused as an instrument\./);
    expect(within(document.querySelector<HTMLElement>('.eq-refusal') ?? tray()).getByRole('button', { name: 'Why: What can be an instrument' })).toBeTruthy();
    expect(said()).toBe(BAD_INSTRUMENT.message);
    await instrument('tenure');
    expect(document.querySelector('.eq-refusal')).toBeNull();
    for (const name of ['wage', 'exper']) expect(inTray(name).getAttribute('aria-label')).not.toMatch(/refused/);
  });

  test('one refused while a model is estimated keeps its reason when the answer comes, beside the reason that answer gives', async () => {
    verdict = (instrument) => (instrument === 'exper' ? COLLINEAR_ONE : null);
    show(await ready());
    await use('educ');
    for (const name of ['tenure', 'wage']) await instrument(name);
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await drop('exper');
    await screen.findByRole('group', { name: COLLINEAR_ONE.message });
    heldRequest = null;
    gate.resolve(undefined);
    await screen.findByRole('group', { name: BAD_INSTRUMENT.message });
    expect(screen.getByRole('group', { name: COLLINEAR_ONE.message })).toBeTruthy();
    expect(inTray('exper').getAttribute('aria-label')).toMatch(/, refused as an instrument\./);
    // Another refused after it leaves the estimate's reason and its button too.
    await drop('exper');
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Take wage out' }));
    expect(document.querySelector('.eq-refusal')).toBeNull();
    const landing = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: landing.promise };
    await estimateNow();
    await drop('exper');
    await screen.findByRole('group', { name: COLLINEAR_ONE.message });
    heldRequest = null;
    landing.resolve(undefined);
    await onScreen('Run 1:');
    await settle();
    expect(screen.getByRole('group', { name: COLLINEAR_ONE.message })).toBeTruthy();
  });

  test('an estimate refused once the user has started from another run leaves focus on that run’s equation (5.5, section 10)', async () => {
    verdict = () => null;
    show(await ready());
    await estimate();
    await add('exper');
    await estimate();
    await use('educ');
    await instrument('wage');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await userEvent.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    heldRequest = null;
    gate.resolve(undefined);
    await settle();
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Equation' }));
  });

  test('of two refused, the reason goes that came before a variable let in was dropped, and the later one stays', async () => {
    verdict = (instrument) => (instrument === 'wage' ? BAD_INSTRUMENT : instrument === 'exper' ? COLLINEAR_ONE : null);
    show(await ready());
    await use('educ');
    await instrument('wage');
    const release = holding();
    for (const name of ['exper', 'tenure']) await drop(name);
    await release();
    await waitFor(() => { expect(held()).toEqual(['tenure']); });
    expect(screen.getByRole('group', { name: COLLINEAR_ONE.message })).toBeTruthy();
  });

  test('one taken out of the line that refused it, with nothing left to estimate, hands focus to Next: Check', async () => {
    verdict = () => null;
    show(await ready());
    await estimate();
    await use('educ');
    await instrument('wage');
    await estimateNow();
    await userEvent.click(await screen.findByRole('button', { name: 'Take wage out' }));
    expect(screen.queryByRole('button', { name: 'Estimate' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Next: Check/ }));
  });

  test('one being judged stands in the row as no part of the model, Estimate waits, and the next is judged with it in the row', async () => {
    show(await ready());
    await use('educ');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'judgeInstrument', until: gate.promise };
    for (const name of ['tenure', 'female']) {
      inTray(name).focus();
      await userEvent.keyboard('{Enter}');
    }
    await waitFor(() => { expect(judgments()).toHaveLength(1); });
    expect([...row().querySelectorAll('.iv-judging')].map((c) => c.textContent)).toEqual(['tenure', 'female']);
    expect(held()).toEqual([]);
    expect(screen.getByText('OLS until the row holds an instrument')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Estimate' });
    await expectOff(button, 'Checking tenure, female');
    expect(specs()).toEqual([]);
    heldRequest = null;
    await act(async () => { gate.resolve(undefined); await gate.promise; });
    await waitFor(() => { expect(held()).toEqual(['tenure', 'female']); });
    expect(judgments().map((p) => (p.spec as ModelSpec).estimator)).toMatchObject([{ instruments: ['tenure'] }, { instruments: ['tenure', 'female'] }]);
    expect(button.getAttribute('aria-disabled')).toBe('false');
  });

  test('only a refusal of the variable or of the model’s variables shows; anything else the engine says lets it in unseen, for Estimate to judge (rule 5)', async () => {
    show(await ready());
    await use('educ');
    verdict = () => ({ kind: 'no-test', message: `The reduced form is ${String(SECRET.reduced)}.` });
    await instrument('tenure');
    expect(held()).toEqual(['tenure']);
    verdict = () => ({ kind: 'internal', fault: `The reduced form is ${String(SECRET.reduced)}.` });
    await instrument('exper');
    expect(held()).toEqual(['tenure', 'exper']);
    for (const secret of [SECRET.reduced, SECRET.reducedF]) expect(page()).not.toContain(String(secret));
    expect(page()).not.toContain('reduced form');
    // A variable the engine can't use, which can be another one of the model: the line says which, and no chip is marked.
    verdict = () => REFUSED;
    await instrument('wage');
    expect(held()).toEqual(['tenure', 'exper']);
    expect(screen.getByRole('group', { name: REFUSED.message })).toBeTruthy();
    expect(inTray('wage').getAttribute('aria-label')).not.toContain('refused');
  });

  test('a model already looked at takes its instruments back unjudged by recipes recorded since', async () => {
    const threadId = await ready();
    show(threadId);
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    await screen.findByRole('button', { name: /Next: Check/ });
    expect(judgments().at(-1)?.recorded).not.toBeNull();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    within(row()).getByRole('button', { name: /^tenure/ }).focus();
    await userEvent.keyboard('{Delete}');
    await instrument('tenure');
    expect(judgments().at(-1)).toMatchObject({ instrument: 'tenure', recorded: null });
  });

  test('a model estimated but not yet looked at is judged by its recipes again, and so is each dummy of a set, one refused refusing all', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await userEvent.click(screen.getByRole('button', { name: 'Choose estimator' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Pooled OLS/ }));
    await use('educ');
    verdict = (name) => (name === 'd82' ? { kind: 'collinear', message: 'd82 and exper move together exactly.', terms: ['d82', 'exper'] } : null);
    await instrument('year, 2 dummies');
    expect(judgments().map((p) => p.instrument)).toEqual(['d81', 'd82']);
    expect(judgments()[0]).toMatchObject({ spec: { se: 'cluster', clusterBy: 'nr' } });
    expect(held()).toEqual([]);
    expect(screen.getByRole('group', { name: 'd82 and exper move together exactly.' })).toBeTruthy();
    expect(within(tray()).getByRole('button', { name: /^year, 2 dummies, refused as an instrument/ })).toBeTruthy();
    verdict = null;
    await instrument('exper');
    await estimateNow();
    await screen.findByRole('button', { name: /Next: Check/ });
    within(row()).getByRole('button', { name: /^exper/ }).focus();
    await userEvent.keyboard('{Delete}');
    await instrument('exper');
    expect(judgments().at(-1)?.recorded).not.toBeNull();
  });

  /** Holds the engine's judgments until the gate opens. */
  const holding = () => {
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'judgeInstrument', until: gate.promise };
    return async () => {
      heldRequest = null;
      await act(async () => { gate.resolve(undefined); await gate.promise; });
    };
  };
  const drop = async (name: string) => {
    inTray(name).focus();
    await userEvent.keyboard('{Enter}');
  };

  test('a refusal stays when a variable dropped before it came lands, and a second Enter on one being judged adds nothing', async () => {
    show(await ready());
    await use('educ');
    const release = holding();
    for (const name of ['wage', 'tenure', 'tenure']) await drop(name);
    expect([...row().querySelectorAll('.iv-judging')].map((c) => c.textContent)).toEqual(['wage', 'tenure']);
    await release();
    await waitFor(() => { expect(held()).toEqual(['tenure']); });
    expect(screen.getByRole('group', { name: BAD_INSTRUMENT.message })).toBeTruthy();
    expect(judgments()).toHaveLength(2);
    await instrument('female');
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
  });

  test.each([
    ['let in', null, COLLINEAR_ONE],
    ['refused', COLLINEAR_ONE, null],
  ])('one %s beside an equation that has changed since is judged again beside the new one, and the first answer shows nowhere', async (_, before, after) => {
    show(await ready());
    await use('educ');
    const release = holding();
    verdict = () => before;
    await drop('tenure');
    await waitFor(() => { expect(judgments()).toHaveLength(1); });
    act(() => { chip('educ').focus(); });
    await add('exper');
    verdict = () => after;
    const heard: (string | undefined)[] = [];
    const listening = new MutationObserver(() => heard.push(said()));
    listening.observe(document.body, { subtree: true, childList: true, characterData: true });
    await release();
    await waitFor(() => { expect(document.querySelector('.iv-judging')).toBeNull(); });
    listening.disconnect();
    expect(judgments().map((p) => (p.spec as ModelSpec).regressors)).toEqual([['educ'], ['educ', 'exper']]);
    expect(held()).toEqual(after ? [] : ['tenure']);
    expect(screen.queryAllByRole('group', { name: COLLINEAR_ONE.message })).toHaveLength(after ? 1 : 0);
    expect(heard).not.toContain(after ? 'Added tenure to the instruments for educ.' : COLLINEAR_ONE.message);
  });

  test.each([
    ['a rename', 'pay', () => store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'wage', to: 'pay' } }])],
    ['a new variable', 'wage', () => store.actions.changeTerms(hash, () => [{ id: 's', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }])],
  ] as [string, string, () => Promise<unknown>][])('one still judged when %s changes the data is judged again on them', async (_, logged, change) => {
    show(await ready());
    await use('educ');
    const release = holding();
    await drop('tenure');
    await waitFor(() => { expect(judgments()).toHaveLength(1); });
    await act(change);
    await release();
    await waitFor(() => { expect(held()).toEqual(['tenure']); });
    expect(judgments()).toMatchObject([{ recipes: { lwage: { inputs: ['wage'] } } }, { recipes: { lwage: { inputs: [logged] } } }]);
  });

  test('one still judged when the row loses an instrument is judged again without it', async () => {
    show(await ready());
    await use('educ');
    await instrument('tenure');
    const release = holding();
    await drop('female');
    await waitFor(() => { expect(judgments()).toHaveLength(2); });
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    await userEvent.keyboard('{Delete}');
    await release();
    await waitFor(() => { expect(held()).toEqual(['female']); });
    expect(judgments().map((p) => (p.spec as ModelSpec).estimator)).toMatchObject([{ instruments: ['tenure'] }, { instruments: ['tenure', 'female'] }, { instruments: ['female'] }]);
  });

  test('one still judged when the SE type changes is judged again under the new SEs', async () => {
    show(await ready());
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    await screen.findByRole('button', { name: /Next: Check/ });
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    const release = holding();
    await drop('female');
    await waitFor(() => { expect(judgments().at(-1)).toMatchObject({ instrument: 'female', spec: { se: 'HC1' } }); });
    await userEvent.click(seChip());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^classical/i }));
    await release();
    await waitFor(() => { expect(held()).toEqual(['tenure', 'female']); });
    expect(judgments().at(-1)).toMatchObject({ instrument: 'female', spec: { se: 'classical' } });
  });

  test.each(['tenure', 'wage'])('%s, still judged when its row gives way to another regressor’s, neither lands there nor is refused there', async (name) => {
    show(await ready());
    await add('exper');
    await use('educ');
    const release = holding();
    await drop(name);
    chip('educ').focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Stop using instruments' }));
    await use('exper');
    await release();
    await waitFor(() => { expect(document.querySelector('.iv-judging')).toBeNull(); });
    const other = screen.getByRole('group', { name: 'Instruments for exper' });
    expect(within(other).queryAllByRole('button', { name: /takes it out/ })).toEqual([]);
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
  });

  test.each([
    ['let in', 'tenure', ['tenure']],
    ['refused', 'wage', []],
  ])('one %s that is dropped among another regressor’s instruments while still judged for the first is judged there too', async (_, name, lands) => {
    show(await ready());
    await add('exper');
    await use('educ');
    const release = holding();
    await drop(name);
    chip('educ').focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Stop using instruments' }));
    await use('exper');
    await drop(name);
    const other = screen.getByRole('group', { name: 'Instruments for exper' });
    expect([...other.querySelectorAll('.iv-judging')].map((c) => c.textContent)).toEqual([name]);
    await drop(name);
    expect(other.querySelectorAll('.iv-judging')).toHaveLength(1);
    await release();
    await waitFor(() => { expect(document.querySelector('.iv-judging')).toBeNull(); });
    expect(within(other).queryAllByRole('button', { name: /takes it out/ }).map((b) => b.textContent)).toEqual(lands);
    expect(screen.queryAllByRole('group', { name: BAD_INSTRUMENT.message })).toHaveLength(lands.length > 0 ? 0 : 1);
  });

  test('one judged for a second row still counts as judged once the first row’s answer has come', async () => {
    show(await ready());
    await add('exper');
    await use('educ');
    const [first, second] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    // The first row's judgment, the same again beside exper, and the second row's.
    const waits = [first.promise, undefined, second.promise];
    heldRequest = { type: 'judgeInstrument', get until() { return Promise.resolve(waits.shift()); } };
    await drop('tenure');
    chip('educ').focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Stop using instruments' }));
    await use('exper');
    await drop('tenure');
    await act(async () => { first.resolve(undefined); await first.promise; });
    await waitFor(() => { expect(judgments()).toHaveLength(3); });
    expect(document.querySelectorAll('.iv-judging')).toHaveLength(1);
    await act(async () => { second.resolve(undefined); await second.promise; });
    await waitFor(() => { expect(document.querySelector('.iv-judging')).toBeNull(); });
    expect(within(screen.getByRole('group', { name: 'Instruments for exper' })).getByRole('button', { name: /takes it out/ }).textContent).toBe('tenure');
  });

  test('Next: Check waits while one is judged, and one judged after Model is left changes neither its row nor the lock', async () => {
    const threadId = await ready();
    const { unmount } = show(threadId);
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    const next = await screen.findByRole('button', { name: /Next: Check/ });
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    const release = holding();
    await drop('female');
    await expectOff(next, 'Checking female');
    unmount();
    await release();
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    show(threadId);
    expect(held()).toEqual(['tenure']);
  });

  test('one that Estimate refuses is answered in a line that takes focus, with a mark and a button that takes it out', async () => {
    verdict = () => null;
    show(await ready());
    await use('educ');
    await instrument('tenure');
    await instrument('wage');
    await estimateNow();
    const refusal = await screen.findByRole('group', { name: BAD_INSTRUMENT.message });
    await waitFor(() => { expect(document.activeElement).toBe(refusal); });
    expect(within(row()).getByRole('button', { name: 'wage, refused as an instrument. Delete takes it out of the instruments' })).toBeTruthy();
    expect(within(refusal).queryByRole('button', { name: 'Estimate without instruments' })).toBeNull();
    await userEvent.click(within(refusal).getByRole('button', { name: 'Take wage out' }));
    expect(held()).toEqual(['tenure']);
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Estimate' }));
  });

  test.each([
    ['an instrument is added', () => instrument('female'), ['tenure', 'wage', 'female']],
    ['another instrument is taken out', async () => { act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); }); await userEvent.keyboard('{Delete}'); }, ['wage']],
    ['a control is added', async () => { act(() => { chip('educ').focus(); }); await add('exper'); }, ['tenure', 'wage']],
  ] as const)('the reason and the mark of one that Estimate refused go when %s (5.5)', async (_, change, left) => {
    verdict = () => null;
    show(await ready());
    await use('educ');
    for (const name of ['tenure', 'wage']) await instrument(name);
    await estimateNow();
    await screen.findByRole('group', { name: BAD_INSTRUMENT.message });
    await change();
    await waitFor(() => { expect(held()).toEqual(left); });
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
    expect(within(row()).getByRole('button', { name: /^wage/ }).getAttribute('aria-label')).toBe('wage. Delete takes it out of the instruments');
    // Estimate judges the whole model again.
    await estimateNow();
    expect(await screen.findByRole('group', { name: BAD_INSTRUMENT.message })).toBeTruthy();
  });

  test('the reason Estimate refused for never shows on an equation changed, or started from another run, while it was estimated (5.5)', async () => {
    verdict = () => null;
    show(await ready());
    await use('educ');
    for (const name of ['female', 'tenure']) await instrument(name);
    await estimateNow();
    await onScreen('Run 1:');
    act(() => { chip('educ').focus(); });
    await add('exper');
    await estimateNow();
    await onScreen('Run 2:');
    withConstant = true;
    const refusedAfter = async (change: () => Promise<void>) => {
      const gate = Promise.withResolvers<undefined>();
      heldRequest = { type: 'estimate', until: gate.promise };
      await estimateNow();
      await change();
      heldRequest = null;
      gate.resolve(undefined);
      await settle();
      expect(held()).toEqual(['female', 'tenure']);
      expect(document.querySelector('.eq-refusal, .term-refused')).toBeNull();
    };
    await add('leduc');
    await refusedAfter(() => add('wage'));
    await refusedAfter(() => userEvent.click(screen.getByRole('button', { name: 'Start the next change from Run 1' })));
  });

  test('the reason Estimate refused for stays, with the keyboard on it, when an instrument dropped before it came lands', async () => {
    verdict = () => null;
    show(await ready());
    await use('educ');
    await instrument('wage');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    const release = holding();
    await drop('female');
    act(() => { screen.getByRole('button', { name: 'Estimating…' }).focus(); });
    gate.resolve(undefined);
    const refusal = await screen.findByRole('group', { name: BAD_INSTRUMENT.message });
    await release();
    await waitFor(() => { expect(held()).toEqual(['wage', 'female']); });
    expect(screen.getByRole('group', { name: BAD_INSTRUMENT.message })).toBe(refusal);
    expect(document.activeElement).toBe(refusal);
    await instrument('tenure');
    expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull();
  });

  test.each([
    ['refused', () => import('@ceteris/engine-bridge').then(({ EngineError }) => new EngineError(COLLINEAR_ONE)), COLLINEAR_ONE.message],
    ['no answer', lost, 'No answer came.'],
  ])('why OLS gave no model (%s) stays when an instrument dropped before that came lands, and goes with one dropped since (5.5)', async (_, failure, why) => {
    verdict = () => null;
    show(await ready());
    await use('educ');
    const gate = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    const release = holding();
    await drop('female');
    gate.reject(await failure());
    await screen.findByText(new RegExp(why));
    await release();
    await waitFor(() => { expect(held()).toEqual(['female']); });
    expect(screen.queryByText(new RegExp(why))).toBeTruthy();
    await instrument('tenure');
    expect(screen.queryByText(new RegExp(why))).toBeNull();
  });

  test.each([
    ['dropped before it', true],
    ['dropped while it is asked', false],
  ])('why an SE type gave no model shows though an instrument %s lands first (5.5)', async (_, before) => {
    verdict = () => null;
    show(await ready());
    await estimateNow();
    await onScreen('Run 1:');
    await use('educ');
    const refusal = Promise.withResolvers<undefined>();
    const dropped = async () => {
      const release = holding();
      await drop('female');
      return release;
    };
    const asks = async () => {
      heldRequest = { type: 'estimate', until: refusal.promise };
      await pickSe('Cluster by', 'wage');
      await waitFor(() => { expect(specs().at(-1)).toMatchObject({ se: 'cluster' }); });
    };
    let release;
    if (before) {
      release = await dropped();
      await asks();
    } else {
      await asks();
      release = await dropped();
    }
    await release();
    await waitFor(() => { expect(held()).toEqual(['female']); });
    refusal.resolve(undefined);
    expect(await screen.findByText(new RegExp(FAILS.message))).toBeTruthy();
    await instrument('tenure');
    expect(screen.queryByText(new RegExp(FAILS.message))).toBeNull();
  });

  test('why the engine refused an instrument shows though another lands first (5.5, P2.3)', async () => {
    verdict = () => null;
    show(await ready());
    await estimateNow();
    await onScreen('Run 1:');
    await use('educ');
    await instrument('tenure');
    const refusal = Promise.withResolvers<never>();
    heldRequest = { type: 'estimate', until: refusal.promise };
    await estimateNow();
    await waitFor(() => { expect(specs().at(-1)?.estimator.kind).toBe('2sls'); });
    const release = holding();
    await drop('female');
    await release();
    await waitFor(() => { expect(held()).toEqual(['tenure', 'female']); });
    const { EngineError } = await import('@ceteris/engine-bridge');
    const message = 'tenure can’t be an instrument.';
    refusal.reject(new EngineError({ kind: 'bad-instrument', message, terms: ['tenure'] }));
    // The reason itself, not the line that names the model it was asked for.
    await waitFor(() => { expect(screen.getAllByRole('group').map((g) => g.textContent).filter((t) => t.includes(message))).toEqual([expect.not.stringContaining('lwage')]); });
  });

  test('a model with one added while the one before it was estimated comes from that one, whatever is on screen (5.10)', async () => {
    verdict = () => null;
    const threadId = await ready();
    show(threadId);
    await estimateNow();
    await onScreen('Run 1:');
    await add('exper');
    const gate = Promise.withResolvers<undefined>();
    heldRequest = { type: 'estimate', until: gate.promise };
    await estimateNow();
    await use('educ');
    await instrument('tenure');
    const first = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, first, []));
    heldRequest = null;
    gate.resolve(undefined);
    await onScreen('Run 2:');
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await onScreen('Run 1:');
    await estimateNow();
    await onScreen('Run 3:');
    expect(written?.runs[2]).toMatchObject({ parentId: written?.runs[1]?.id, spec: { regressors: ['educ', 'exper'], estimator: { kind: '2sls' } } });
  });

  test('a term of the equation refused beside them is marked there, and can leave or the instruments can', async () => {
    show(await ready());
    await add('educ2');
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    const refusal = await screen.findByRole('group', { name: BAD_TERM.message });
    expect(chip('educ2').getAttribute('aria-label')).toMatch(/^educ2, refused beside instruments\./);
    expect(within(refusal).getByRole('button', { name: 'Leave educ2 out' })).toBeTruthy();
    await userEvent.click(within(refusal).getByRole('button', { name: 'Estimate without instruments' }));
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
    expect(line()).toEqual(['educ', 'educ2']);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: 'ols' } }); });
  });

  test('instruments that add up to the constant are refused in the line too, which offers to take out each of them and never the constant', async () => {
    withConstant = true;
    show(await ready());
    await use('educ');
    for (const name of ['female', 'tenure']) await instrument(name);
    await estimateNow();
    const refusal = await screen.findByRole('group', { name: WITH_CONSTANT.message });
    expect(within(refusal).getAllByRole('button').map((b) => b.getAttribute('aria-label')).filter((label) => label?.endsWith(' out'))).toEqual(['Take female out', 'Take tenure out']);
  });

  test('the file’s one period dummy stands in the tray under its own name, and opens its own details', async () => {
    columns = PANEL.filter((c) => c.name !== 'd82');
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await waitFor(() => { expect(inTray('d81')).toBeTruthy(); });
    expect(within(tray()).getAllByRole('button', { name: /^year/ })).toHaveLength(1);
    await userEvent.click(inTray('d81'));
    expect(await screen.findByRole('dialog', { name: 'd81, details' })).toBeTruthy();
  });

  test('a set of dummies is never in the equation and among the instruments at once, whichever takes the rest of it', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await userEvent.click(screen.getByRole('button', { name: 'Choose estimator' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Pooled OLS/ }));
    await use('educ');
    await instrument('year, 2 dummies');
    expect(held()).toEqual(['d81', 'd82']);
    const takeOut = async (name: string) => {
      within(row()).getByRole('button', { name: new RegExp(`^${name}`) }).focus();
      await userEvent.keyboard('{Delete}');
    };
    await takeOut('d81');
    act(() => { chip('educ').focus(); });
    await add('year, 2 dummies');
    // The period dummies' chip, with how many of them it holds.
    expect(line()).toEqual(['educ', 'year1']);
    expect(held()).toEqual(['d82']);
    await takeOut('d82');
    await instrument('year, 2 dummies');
    expect(line()).toEqual(['educ', 'year1']);
    expect(held()).toEqual(['d82']);
  });

  test('a row left open under fixed effects makes no 2SLS model', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    await leave(threadId, { instruments: { endogenous: { column: 'educ' }, instruments: [{ column: 'exper' }] }, grows: { of: 0, from: null, chosen: 'fe' } });
    show(threadId);
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
    await estimateNow();
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: 'fe', unit: 'nr' } }); });
  });

  test('SEs brought by a robustness row go when the model gains its first instrument', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: { se: 'HC3' } });
    await store.actions.lock(threadId, run.id, []);
    await store.actions.estimateAlternative(threadId, run.id, { ...run.spec, se: 'classical' }, true);
    show(threadId);
    await userEvent.click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: '2sls' }, se: 'HC1' }); });
  });

  test('a run’s SEs are HC1, classical or clustered, and an OLS run’s HC3 doesn’t follow it into 2SLS', async () => {
    show(await ready());
    await userEvent.click(await screen.findByRole('button', { name: 'Estimate' }));
    await pickSe('HC3');
    await waitFor(() => { expect(seChip().textContent).toBe('SE: HC3'); });
    await use('educ');
    await instrument('tenure');
    expect(screen.getByText(/\(estimator: 2SLS; \+ instrument: tenure\)/)).toBeTruthy();
    await estimateNow();
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: '2sls' }, se: 'HC1' }); });
    await waitFor(() => { expect(seChip().textContent).toBe('SE: HC1'); });
    await userEvent.click(seChip());
    expect((await screen.findAllByRole('menuitemradio')).map((item) => item.textContent.replace(/(Robust|Assumes).*/, ''))).toEqual(['HC1', 'Classical']);
  });

  test('a 2SLS run asked for under no panel reads as unchanged on one declared since, its lock on, and goes on to Check (P2.2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] }, se: 'HC1' }));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.setPanel(hash, { unit: 'female', time: null });
    show(threadId);
    await screen.findAllByRole('table');
    expect(screen.queryByText(/changed since/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Next: Check' })).toBeTruthy();
    expect(written?.threads[0]?.lockedRunId).toBe(run.id);
    expect(seChip().getAttribute('aria-description')).toBe('Off: this run was asked for under no panel. Choose Pooled OLS, then name its instruments again.');
    await add('wage');
    expect(await screen.findByText(/Equation changed since Run 1 \(\+ wage\)/)).toBeTruthy();
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId ?? null).toBeNull(); });
  });

  test('an instrument added before a panel was declared, and a start from the OLS row, still read as changed (P2.2)', async () => {
    const threadId = await ready();
    const asked: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] }, se: 'HC1' };
    const { run } = await store.actions.estimate(threadId, draftOf(asked));
    await leave(threadId, { instruments: { endogenous: { column: 'educ' }, instruments: [{ column: 'tenure' }, { column: 'wage' }] } });
    await store.actions.setPanel(hash, { unit: 'female', time: null });
    const first = show(threadId);
    expect(await screen.findByText(/Equation changed since Run 1/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next: Check' })).toBeNull();
    first.unmount();
    await leave(threadId, { instruments: { endogenous: { column: 'educ' }, instruments: [{ column: 'tenure' }] } });
    await store.actions.lock(threadId, run.id, []);
    const row = await store.actions.estimateAlternative(threadId, run.id, { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' }, true);
    await store.actions.promote(threadId, run.id, row?.id ?? '', true);
    show(threadId);
    expect(screen.queryByText(/changed since/)).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Start the next change from Run 2' }));
    expect(await screen.findByText(/Equation changed since Run 1/)).toBeTruthy();
  });

  test('on a panel they need pooled OLS, turn fixed and random effects off, and Pooled OLS in the menu stops them (P2-20)', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    await userEvent.click(chip('educ'));
    const off = await screen.findByRole('button', { name: 'Use instruments for educ' });
    expect(document.getElementById(off.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/^Choose Pooled OLS as the estimator first/);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Choose estimator' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Pooled OLS/ }));
    await use('educ');
    expect(screen.getByText('Pooled OLS until the row holds an instrument')).toBeTruthy();
    await instrument('exper');
    await userEvent.click(screen.getByRole('button', { name: /^Estimator: 2SLS/ }));
    const options = await screen.findAllByRole('menuitemradio');
    expect(options.map((o) => [o.textContent.slice(0, 5), o.getAttribute('aria-disabled') === 'true', o.getAttribute('aria-checked')])).toEqual([
      ['Poole', false, 'false'],
      ['2SLSP', false, 'true'],
      ['Fixed', true, 'false'],
      ['Rando', true, 'false'],
    ]);
    await userEvent.keyboard('{Escape}');
    await estimateNow();
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: '2sls' }, se: 'cluster', clusterBy: 'nr' }); });
    await userEvent.click(await screen.findByRole('button', { name: /^Estimator: 2SLS/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Pooled OLS/ }));
    await waitFor(() => { expect(specs().at(-1)).toMatchObject({ estimator: { kind: 'ols' } }); });
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
  });

  test('one judged when a fixed effects model lands is not added, and the line says so (P2.2)', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'nr' }));
    show(threadId);
    await onScreen('Run 1:');
    const [lands, judged] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    heldRequest = { type: 'estimate', until: lands.promise };
    await userEvent.click(screen.getByRole('button', { name: /^Estimator: / }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Fixed effects/ }));
    await waitFor(() => { expect(specs()).toHaveLength(2); });
    await use('educ');
    heldRequest = { type: 'judgeInstrument', until: judged.promise };
    await drop('union');
    await waitFor(() => { expect(judgments()).toHaveLength(1); });
    await act(async () => { lands.resolve(undefined); await lands.promise; });
    await onScreen('Run 2:');
    await act(async () => { judged.resolve(undefined); await judged.promise; });
    await settle();
    const why = 'union wasn’t added to the instruments. They need Pooled OLS as the estimator.';
    expect(said()).toBe(why);
    expect(screen.getByRole('group', { name: why })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
    expect(inTray('union').getAttribute('aria-label')).toBe('union. Enter adds it to the equation');
    await add('exper');
    expect(screen.queryByRole('group', { name: why })).toBeNull();
  });

  test.each([
    ['refused', 'wage'],
    ['still being judged', 'union'],
  ])('one %s when another estimator closes the row goes with it, with nothing said of it (P2.2)', async (_, name) => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    const choose = async (estimator: RegExp) => {
      await userEvent.click(screen.getByRole('button', { name: /^(Estimator: |Choose estimator)/ }));
      fireEvent.click(await screen.findByRole('menuitemradio', { name: estimator }));
    };
    await choose(/^Pooled OLS/);
    await use('educ');
    const release = holding();
    await drop(name);
    if (name === 'wage') {
      await release();
      expect(await screen.findByRole('group', { name: BAD_INSTRUMENT.message })).toBeTruthy();
    }
    await choose(/^Fixed effects/);
    await release();
    await settle();
    expect(document.querySelector('.eq-refusal')).toBeNull();
    expect(said()).not.toMatch(/wasn’t added/);
    expect(inTray(name).getAttribute('aria-label')).toBe(`${name}. Enter adds it to the equation`);
  });

  test('one that the question makes the outcome leaves the row, the others stay, and the line says so', async () => {
    const threadId = await ready();
    const step = show(threadId);
    await add('exper');
    await use('educ');
    await instrument('tenure');
    await instrument('female');
    step.unmount();
    await store.actions.editEstimand(threadId, { text: 'Does schooling raise tenure?', outcome: { column: 'tenure' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' } });
    show(threadId);
    expect(held()).toEqual(['female']);
    expect(line()).toEqual(['educ', 'exper']);
    const why = 'tenure is the outcome now, so it is no longer an instrument.';
    expect(screen.getByRole('group', { name: why })).toBeTruthy();
    expect(said()).toBe(why);
    act(() => { within(row()).getByRole('button', { name: /^female/ }).focus(); });
    await instrument('lwage');
    expect(screen.queryByRole('group', { name: why })).toBeNull();
    await estimateNow();
    await onScreen('Run 1:');
    expect(specs()).toEqual([{ outcome: 'tenure', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['female', 'lwage'] }, se: 'HC1' }]);
  });

  test('go once the question makes a term beside them the outcome, with that term', async () => {
    const threadId = await ready();
    const step = show(threadId);
    await add('exper');
    await use('educ');
    await instrument('tenure');
    step.unmount();
    await store.actions.editEstimand(threadId, { text: 'Does schooling delay work?', outcome: { column: 'exper' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' } });
    show(threadId);
    expect(line()).toEqual(['educ']);
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
  });

  const IV: ModelSpec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] }, se: 'HC1' };
  const startsFrom = async (run: number) => { await userEvent.click(await screen.findByRole('button', { name: `Start the next change from Run ${String(run)}` })); };

  test('once estimated, Enter in the tray adds to the equation again', async () => {
    show(await ready());
    await use('educ');
    await instrument('tenure');
    await estimateNow();
    await onScreen('Run 1:');
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage. Enter adds it to the equation');
  });

  test('given up from the line that refused them, they leave Enter in the tray to the equation, also once another run brings its own', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...IV, regressors: ['educ', 'exper'] }));
    await store.actions.estimate(threadId, draftOf(IV));
    show(threadId);
    await onScreen('Run 2:');
    await add('educ2');
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    await estimateNow();
    await userEvent.click(within(await screen.findByRole('group', { name: BAD_TERM.message })).getByRole('button', { name: 'Estimate without instruments' }));
    await startsFrom(1);
    expect(held()).toEqual(['tenure']);
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage. Enter adds it to the equation');
  });

  test('closed by an estimator that waits for Estimate, they leave Enter in the tray to the equation, also once another run brings its own (P2.2)', async () => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    for (const regressors of [['educ', 'd81'], ['educ']])
      await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['exper'] }, se: 'cluster', clusterBy: 'nr' }));
    show(threadId);
    await onScreen('Run 2:');
    act(() => { within(row()).getByRole('button', { name: /^exper/ }).focus(); });
    await instrument('union');
    // The menu has no other estimator beside instruments, so the choice is Pooled OLS, which stops them.
    await userEvent.click(screen.getByRole('button', { name: /^Estimator: 2SLS/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Pooled OLS/ }));
    expect(screen.queryByRole('group', { name: 'Instruments for educ' })).toBeNull();
    await startsFrom(1);
    expect(held()).toEqual(['exper']);
    expect(inTray('union').getAttribute('aria-label')).toBe('union. Enter adds it to the equation');
  });

  test('started from another run while focus has been in this one’s row, they leave Enter in the tray to the equation', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...IV, regressors: ['educ', 'exper'] }));
    await store.actions.estimate(threadId, draftOf(IV));
    show(threadId);
    await onScreen('Run 2:');
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage. Enter adds it to the instruments for educ');
    await startsFrom(1);
    expect(held()).toEqual(['tenure']);
    expect(inTray('wage').getAttribute('aria-label')).toBe('wage. Enter adds it to the equation');
    await add('wage');
    expect(line()).toEqual(['educ', 'exper', 'wage']);
    expect(held()).toEqual(['tenure']);
  });

  test.each([
    ['the next model lands', async () => { await estimateNow(); await onScreen('Run 3:'); }],
    ['the equation starts from another run', () => startsFrom(1)],
  ])('one refused as it is added has its reason gone once %s', async (_what, next) => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...IV, regressors: ['educ', 'exper'] }));
    await store.actions.estimate(threadId, draftOf(IV));
    show(threadId);
    await onScreen('Run 2:');
    act(() => { within(row()).getByRole('button', { name: /^tenure/ }).focus(); });
    await instrument('female');
    await instrument('wage');
    expect(screen.getByRole('group', { name: BAD_INSTRUMENT.message })).toBeTruthy();
    await next();
    await waitFor(() => { expect(screen.queryByRole('group', { name: BAD_INSTRUMENT.message })).toBeNull(); });
  });

  test('one dragged out to the tray leaves out another taken out in the same moment too', async () => {
    show(await ready());
    await use('educ');
    for (const name of ['tenure', 'female', 'exper']) await instrument(name);
    const inRow = (name: string) => within(row()).getByRole('button', { name: new RegExp(`^${name}`) });
    drag(inRow('tenure'), tray());
    fireEvent.keyDown(inRow('female'), { key: 'Delete' });
    await landed();
    expect(held()).toEqual(['exper']);
  });

  test('a term of the equation dropped among them says why it can’t be each time', async () => {
    show(await ready());
    await add('exper');
    await use('educ');
    const heard: (string | undefined)[] = [];
    for (let i = 0; i < 2; i++) {
      drag(chip('exper'), row());
      await landed();
      heard.push(document.querySelector('.model-said')?.textContent);
    }
    expect(heard.map((words) => words?.trim())).toEqual(Array(2).fill('exper can’t be an instrument. It is already in the equation.'));
    expect(heard[1]).not.toBe(heard[0]);
  });

  test.each<[string, string[], string, string]>([
    ['outcome', ['wage'], 'The outcome is no longer a number. Change its type back on Data.', 'It has no Retry, since the outcome is no longer a number.'],
    ['variable of interest', ['educ'], 'The variable of interest is no longer a number. Change its type back on Data.', 'It has no Retry, since the variable of interest is no longer a number.'],
    ['outcome and variable of interest', ['wage', 'educ'], 'The outcome and variable of interest are no longer numbers. Change their types back on Data.', 'It has no Retry, since the outcome and variable of interest are no longer numbers.'],
  ])('after the first estimate, making the %s categorical dims Estimate, the estimator and SE chips, and drops Retry while keeping the existing run (5.4)', async (_, retyped, off, retryWhy) => {
    columns = PANEL;
    constantWithin = [];
    const threadId = await ready();
    await store.actions.editEstimand(threadId, { outcome: { column: 'wage' } });
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    await store.actions.estimate(threadId, draftOf({ outcome: 'wage', regressors: ['educ'], estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' }));
    show(threadId);
    await onScreen('Run 1:');

    for (const column of retyped) await act(() => store.actions.setColumnType(hash, column, { kind: 'categorical' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: /^Standard error type:/ }).getAttribute('aria-description')).toBe(off); });
    const se = screen.getByRole('button', { name: /^Standard error type:/ });
    const est = screen.getByRole('button', { name: /^Estimator:/ });
    await expectOff(se, off);
    await expectOff(est, off);
    // Existing run and Next: Check stay open.
    expect(screen.getByRole('button', { name: 'Next: Check' }).getAttribute('aria-disabled')).not.toBe('true');

    const callsBefore = asked.filter((a) => a.type === 'estimate').length;
    await userEvent.click(se);
    expect(screen.queryByRole('menu')).toBeNull();
    await userEvent.click(est);
    expect(screen.queryByRole('menu')).toBeNull();

    // Changing the equation shows Estimate dimmed with the reason; pressing it does nothing.
    await add('exper');
    const estimate = screen.getByRole('button', { name: 'Estimate' });
    await expectOff(estimate, off);
    await userEvent.click(estimate);
    expect(asked.filter((a) => a.type === 'estimate')).toHaveLength(callsBefore);

    // Changing the types back reopens Estimate and the chips.
    for (const column of retyped) await act(() => store.actions.setColumnType(hash, column, { kind: 'numeric' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Estimate' }).getAttribute('aria-description')).toBeNull(); });
    expect(screen.getByRole('button', { name: /^Standard error type:/ }).getAttribute('aria-description')).toBeNull();
    expect(screen.getByRole('button', { name: /^Estimator:/ }).getAttribute('aria-description')).toBeNull();

    // An unanswered estimate loses Retry once the column stops being a number.
    heldRequest = { type: 'estimate', until: failing(await lost()) };
    await userEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    for (const column of retyped) await act(() => store.actions.setColumnType(hash, column, { kind: 'categorical' }));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.querySelector('.card-note-warn')?.textContent).toMatch(new RegExp(`${retryWhy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  });
});
