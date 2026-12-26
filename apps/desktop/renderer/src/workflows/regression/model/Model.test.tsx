// @vitest-environment jsdom
// Model over the real store and bridge, with the engine's far side faked: rule 5 in the page (criterion 7), building by
// keyboard (criterion 4), the HC3 column (criterion 6) and the specification test builder's terms.
import { READING } from '@ceteris/contracts/reading.test-util';
import { channels, type Channel, type CleanBlock, type FrameKey, type ModelSpec, type Project, type TestRequest } from '@ceteris/contracts';
import { confirmCard } from '@ceteris/project';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const hash = 'a'.repeat(64);
const columns = [
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'tenure', kind: 'numeric' },
  { name: 'female', kind: 'binary' },
  { name: 'leduc', kind: 'log', recipe: { kind: 'log', inputs: ['educ'], params: {} } },
  { name: 'educ2', kind: 'numeric', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } } },
];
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
};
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
let held: { type: string; until: Promise<unknown> } | null = null;
// The term whose numbers are the hidden SECRET ones: the variable of interest.
let focus = 'educ';
// The regressors the engine finds are exactly 0 and 1.
let zeroOne = ['female'];
// The columns the engine finds are built from the variable of interest row by row, with no recipe recorded (5.1).
let inferred: string[] = [];
// While set, why the data can't give any test asked for.
let noTest: string | null = null;
const FAILS = { kind: 'bad-request' as const, message: 'Cluster-robust SEs need more clusters than slopes.' };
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
      const coefs = [...spec.regressors, 'const'].map(coef);
      const rows = filtered.has((payload.key as FrameKey).pipeline) ? n - 100 : n;
      return {
        n: rows,
        df: rows - coefs.length,
        rowsLost: {},
        coefs,
        binary: spec.regressors.filter((r) => zeroOne.includes(r)),
        r2: SECRET.r2,
        adjR2: SECRET.adjR2,
        f: { stat: SECRET.f, p: 0.00001, df: [coefs.length - 1, rows - coefs.length], robust: true },
        seType: spec.se,
        ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy }),
        mde: { value: 0.0207, se: 0.0074, unit: 'level' },
      };
    }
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
            if (type === held?.type) await held.until;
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
  zeroOne = ['female'];
  inferred = [];
  explanations = 'concise';
  writes = 0;
  unwritable = false;
  asked = [];
  held = null;
  noTest = null;
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
  if (thread) await store.actions.setCard(threadId, confirmCard(thread));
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
      expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ regressors: ['educ', 'experience'], se: 'HC0' });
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
    held = { type: 'estimate', until: gate.promise };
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
    held = { type: 'runTest', until: gate.promise };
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
    held = { type: 'estimate', until: gate.promise };
    const from = asked.length;
    await pickSe('HC0');
    const chip = seChip();
    await waitFor(() => {
      expect(chip.getAttribute('aria-disabled')).toBe('true');
    });
    expect(document.activeElement).toBe(chip);
    const user = userEvent.setup();
    await user.click(chip);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    gate.resolve(undefined);
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    await add('tenure');
    gate.resolve(undefined);
    held = null;
    await waitFor(() => {
      expect(seChip().getAttribute('aria-disabled')).toBe('false');
    });
    expect(screen.queryByText(FAILS.message)).toBeNull();
  });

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
  const estimates = () => asked.filter((a) => a.type === 'estimate').map((a) => a.payload.spec as ModelSpec);

  test('starting from another run while a model is estimated keeps that run’s terms and SE type for the next estimate (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'classical' });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], se: 'HC1' });
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    const gate = Promise.withResolvers<undefined>();
    held = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    gate.resolve(undefined);
    held = null;
    await onScreen('Run 3:');
    expect(line()).toEqual(['educ', 'exper']);
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    expect(document.querySelector('.res-run')?.textContent).toMatch('Run 1:');
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'HC1']);
  });

  test('an SE type picked just before starting from another run is the picked model’s alone (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'classical' });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], se: 'HC1' });
    show(threadId);
    await onScreen('Run 2:');
    const gate = Promise.withResolvers<undefined>();
    held = { type: 'estimate', until: gate.promise };
    await waitFor(() => { expect(seChip()).toBeTruthy(); });
    await pickSe('HC3');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    gate.resolve(undefined);
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await add('tenure');
    gate.resolve(undefined);
    held = null;
    await onScreen('Run 2:');
    await estimate();
    await onScreen('Run 3:');
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['HC1', 'HC0', 'HC0']);
  });

  test.each(['stopped', 'cancelled', 'internal'] as const)('an estimate that ends with no answer (%s) once the equation was changed says so, naming its model, and Retry asks for that one (5.5, section 8)', async (kind) => {
    show(await ready());
    await add('exper');
    const gate = Promise.withResolvers<never>();
    held = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await add('tenure');
    await act(async () => { gate.reject(await lost(kind)); });
    held = null;
    await settle();
    expect(document.querySelector('.card-note-warn')?.textContent).toContain('lwage on educ, exper (HC1 SEs): No answer came.');
    asked = [];
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 1:');
    expect(estimates()).toEqual([{ outcome: 'lwage', regressors: ['educ', 'exper'], se: 'HC1' }]);
    expect(line()).toEqual(['educ', 'exper', 'tenure']);
    expect(document.querySelector('.card-note-warn')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Equation' }));
  });

  test('an SE type that got no answer is tried again by Retry, and the next change to the equation takes the notice away (5.5)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    held = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC0');
    await screen.findByText(/No answer came/);
    expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC1/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/No answer came/);
    held = null;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await onScreen('Run 2:');
    expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    held = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC2');
    await screen.findByText(/No answer came/);
    held = null;
    await add('tenure');
    expect(screen.queryByText(/No answer came/)).toBeNull();
  });

  const Said = () => <p data-testid="said">{store.useFailure()}</p>;
  test('a user who left Model reads there that the engine gave the estimate no answer, and finds Retry back on Model (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    const over = () => screen.getByTestId('said').textContent;
    const first = show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<never>();
    held = { type: 'estimate', until: gate.promise };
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
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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

  test('Retry of a model with another equation unlocks the locked estimand once it is estimated, and goes with a variable renamed since (4.3, 5.5)', async () => {
    const threadId = await ready();
    show(threadId);
    await add('exper');
    await estimate();
    await act(() => store.actions.lock(threadId, written?.runs[0]?.id ?? '', []));
    held = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC0');
    await screen.findByRole('button', { name: 'Retry' });
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
    await act(() => store.actions.renameColumn(hash, 'exper', 'experience'));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await act(() => store.actions.changeClean(hash, () => []));
    held = null;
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
    held = { type: 'estimate', until: failing(await lost()) };
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    held = null;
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
    held = { type: 'estimate', until: failing(await lost()) };
    await pickSe('HC0');
    const retry = await screen.findByRole('button', { name: 'Retry' });
    held = null;
    if (before) await act(() => store.actions.unlock(threadId));
    await lockOne();
    await userEvent.setup().click(retry);
    await onScreen('Run 2:');
    await settle();
    expect(written?.threads[0]?.lockedRunId).toBe(written?.runs[0]?.id);
  });

  test('an SE type picked after starting from another run is the next estimate’s too (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'classical' });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], se: 'HC1' });
    show(threadId);
    await onScreen('Run 2:');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await waitFor(() => { expect(seChip()).toBeTruthy(); });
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
    const run = (regressors: string[]) => store.actions.estimate(threadId, { outcome: 'lwage', regressors, se: 'HC1' });
    await run(['educ', 'exper']);
    await run(['educ', 'tenure']);
    const step = show(threadId);
    await onScreen('Run 2:');
    const retry = () => screen.queryByRole('button', { name: 'Retry' });
    const lose = async () => {
      held = { type: 'estimate', until: failing(await lost()) };
      await act(() => run(['educ', 'exper', 'tenure']).catch(() => undefined));
      held = null;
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
    held = { type: 'estimate', until: failing(await lost()) };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByRole('button', { name: 'Retry' });
    await act(() => store.actions.editEstimand(threadId, question));
    const thread = written?.threads[0];
    if (thread) await act(() => store.actions.setCard(threadId, confirmCard(thread)));
    expect(screen.getByRole('button', { name: 'Estimate' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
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
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'classical' });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], se: 'HC1' });
    return threadId;
  };
  const over = () => screen.getByTestId('said').textContent;

  test('Retry of a model the user has moved on from leaves the SE type of the run they started from (5.5)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    const gate = Promise.withResolvers<never>();
    held = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await act(async () => { gate.reject(await lost('cancelled')); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    first.unmount();
    const back = show(threadId);
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 2' }));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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
    held = { type: 'estimate', until: failing(await lost()) };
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
    held = { type: 'estimate', until: gate.promise };
    show(threadId);
    await add('female');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(async () => { gate.reject(error); await Promise.resolve(); });
    held = null;
    await settle();
    expect(document.querySelector('.res-card')?.textContent).toContain('No answer came');
    expect(document.querySelector('.eq-line .card-note-warn')?.textContent).toContain('No answer came');
    expect(over()).toBe('');
  });

  /** Every estimate after the first gets no answer: the refits under the small-sample rule. */
  const refitsLost = async () => {
    let calls = 0;
    const gone = failing(await lost());
    held = { type: 'estimate', get until() { calls += 1; return calls === 1 ? Promise.resolve() : gone; } };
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
    held = null;
    expect(written?.threads[0]?.lockedRunId).toBeNull();
  });

  test('an SE type picked on a locked model unlocks it though a refit under the small-sample rule gets no answer (4.3, rule 10)', async () => {
    await lockedOne();
    n = 200;
    await refitsLost();
    await pickSe('HC3');
    await onScreen('Run 2:');
    await settle();
    held = null;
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
    expect(screen.queryByLabelText('Loading results')).toBeNull();
    expect(over()).toBe('');
    await userEvent.setup().click(within(card()).getByRole('button', { name: 'Retry' }));
    expect(screen.getByLabelText('Loading results')).toBeTruthy();
    again.resolve(undefined);
    await within(card()).findByRole('table');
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
    held = { type: 'runTest', until: gate.promise };
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New test' }));
    const builder = () => screen.queryByRole('dialog', { name: 'New test' });
    await user.click(within(builder() as HTMLElement).getByRole('button', { name: 'tenure' }));
    await user.click(within(builder() as HTMLElement).getByRole('button', { name: /Run test/ }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await onScreen('Run 1:');
    await act(async () => { gate.reject(await lost()); });
    held = null;
    await settle();
    expect(builder()?.textContent ?? '').not.toContain('No answer came');
  });

  test('an estimate with no answer says so though a variable it names was renamed meanwhile (5.5)', async () => {
    const threadId = await ready();
    render(<Said />);
    show(threadId);
    await add('educsq');
    const gate = Promise.withResolvers<never>();
    held = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.changeTerms(hash, (terms) => terms.map((t) => ({ ...t, name: 'educ_sq' }))));
    await act(async () => { gate.reject(await lost('cancelled')); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await pickSe('Cluster by', 'wage');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    gate.resolve(undefined);
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await waitFor(() => { expect(seChip()).toBeTruthy(); });
    await pickSe('HC0');
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.lock(threadId, one?.id ?? '', []));
    expect(written?.threads[0]?.lockedRunId).toBe(one?.id);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    first.unmount();
    act(() => { store.actions.navigate({ screen: 'dataset', dataset: hash, step: 'clean' }); });
    await act(() => store.actions.changeClean(hash, () => []));
    show(threadId);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
    await settle();
    expect(document.querySelector('.card-note-warn')?.textContent ?? '').not.toContain(REFUSED.message);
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
    held = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'estimand', threadId, step: 'check' }); });
    await act(async () => { gate.reject(await lost()); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    await add('female');
    await act(async () => { gate.reject(await lost()); });
    held = null;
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
    held = { type: 'estimate', get until() { return ++sent === 2 ? gone : Promise.resolve(); } };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 3:');
    await waitFor(() => { expect(over()).toContain('The model is estimated, but not every model of this estimand is fitted again'); });

    const gate = Promise.withResolvers<undefined>();
    held = { type: 'estimate', until: gate.promise };
    await waitFor(() => { expect(seChip()).toBeTruthy(); });
    await pickSe('Cluster by', 'wage');
    await act(() => store.actions.renameColumn(hash, 'tenure', 'years'));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
    expect(await screen.findByText(FAILS.message)).toBeTruthy();
  });

  test('an estimate with no answer has no Retry once the column it is clustered by was renamed (5.5)', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    held = { type: 'estimate', until: failing(await lost()) };
    await pickSe('Cluster by', 'tenure');
    await screen.findByRole('button', { name: 'Retry' });
    await act(() => store.actions.renameColumn(hash, 'tenure', 'years'));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.querySelector('.card-note-warn')?.textContent).toContain('No answer came');
  });

  const refusal = () => document.querySelector('.card-note-warn')?.textContent ?? '';
  test.each([{ focus: { column: 'tenure' } }, { outcome: { column: 'wage' } }])('a refusal that comes once the estimand asks another question (%j) is not said under the new one (5.5)', async (question) => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '>', value: 0 } }]);
    const step = show(threadId);
    await add('exper');
    const gate = Promise.withResolvers<undefined>();
    held = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    step.unmount();
    act(() => { store.actions.navigate({ screen: 'estimand', threadId, step: 'estimand' }); });
    await act(() => store.actions.editEstimand(threadId, question));
    const thread = written?.threads[0];
    if (thread) await act(() => store.actions.setCard(threadId, confirmCard(thread)));
    show(threadId);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.changeRecipe(hash, 'sq', { id: 'cu', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 3 } }));
    expect(line()).toEqual(['educ']);
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.renameColumn(hash, 'exper', 'years'));
    await act(() => store.actions.changeTerms(hash, (terms) => terms.map((t) => ({ ...t, name: 'educ_sq' }))));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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
    held = { type: 'estimate', get until() { return ++sent === 2 ? gone : Promise.resolve(); } };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await onScreen('Run 3:');
    await waitFor(() => { expect(over()).toContain('The model is estimated, but not every model'); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await waitFor(() => { expect(seChip()).toBeTruthy(); });
    await pickSe('HC0');
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.lock(threadId, second, []));
    await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate' }));
    await act(() => store.actions.newEstimand('Again?', hash));
    const again = written?.threads.at(-1)?.id ?? '';
    await act(() => store.actions.editEstimand(again, { ...written?.threads[0]?.estimand, text: 'Again?' }));
    const thread = written?.threads.at(-1);
    if (thread) await act(() => store.actions.setCard(again, confirmCard(thread)));
    step.unmount();
    show(again);
    await act(async () => { gate.reject(await lost()); });
    held = null;
    await settle();
    expect(over()).toBe('lwage on educ, exper (HC1 SEs): No answer came.');
  });

  test('a Retry that gets no answer either leaves the SE type of a run started from since (5.5)', async () => {
    const threadId = await two();
    show(threadId);
    await onScreen('Run 2:');
    await add('female');
    const gate = Promise.withResolvers<never>();
    held = { type: 'estimate', until: gate.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 1' }));
    await act(async () => { gate.reject(await lost()); });
    held = { type: 'estimate', until: failing(await lost()) };
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await settle();
    held = null;
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await onScreen('Run 3:');
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await settle();
    expect(written?.runs.map((r) => r.spec.se)).toEqual(['classical', 'HC1', 'HC1']);
  });

  test('a clustered SE type started from keeps its column through a Rename (5.5)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'cluster', clusterBy: 'tenure' });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'HC1' });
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
    const spec = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, se: 'HC1' });
    const [old, since] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    held = { type: 'estimate', until: old.promise };
    const first = store.actions.estimate(threadId, spec(['educ', 'exper'])).catch(() => undefined);
    await settle();
    await act(() => store.actions.openProject('wages.ctrs'));
    show(threadId);
    held = { type: 'estimate', until: since.promise };
    const second = store.actions.estimate(threadId, spec(['educ', 'tenure']));
    await screen.findByRole('button', { name: 'Estimating…' });
    await act(async () => { old.resolve(undefined); await first; });
    expect(screen.getByRole('button', { name: 'Estimating…' })).toBeTruthy();
    held = null;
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
    held = { type: 'estimate', until: gate.promise };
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
    held = null;
    await waitFor(() => {
      expect(seChip().getAttribute('aria-label')).toMatch(/^Standard error type: HC0/);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(seChip());
    });
  });

  test('the focus return never takes focus from a control the user moved to while the SE change was estimated', async () => {
    show(await ready());
    await add('exper');
    await estimate();
    const gate = Promise.withResolvers<undefined>();
    held = { type: 'estimate', until: gate.promise };
    await pickSe('HC0');
    const next = screen.getByRole('button', { name: 'Next: Check' });
    act(() => {
      next.focus();
    });
    gate.resolve(undefined);
    held = null;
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
    expect(asked.findLast((a) => a.type === 'estimate')?.payload.spec).toMatchObject({ regressors: ['educ', 'exper'], se: 'HC0' });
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

  test('Model shows the run on screen the store holds: after relocking an earlier run and unlocking, that run', async () => {
    const threadId = await ready();
    const spec = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, se: 'HC1' });
    const a = (await store.actions.estimate(threadId, spec(['educ', 'exper']))).run.id;
    await store.actions.estimate(threadId, spec(['educ', 'exper', 'tenure']));
    await store.actions.lock(threadId, a, []);
    await store.actions.unlock(threadId);
    show(threadId);
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 1:/);
  });

  test('History’s start from a row the app made brings back its equation beside the locked model, never the row itself (5.6, rule 3)', async () => {
    const threadId = await ready();
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'HC1' };
    const a = (await store.actions.estimate(threadId, spec)).run.id;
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
    // Run 3 is the locked model under HC0: its SE type comes into the draft, and estimating it makes it the user's own.
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 3' }));
    expect(screen.queryByText(/Rows left out/)).toBeNull();
    expect(store.shownRun(threadId)?.id).toBe(a);
    expect(await screen.findByText(/Equation changed since Run 1\. Showing Run 1\./)).toBeTruthy();
    await estimate();
    await waitFor(() => {
      expect(seChip().textContent).toMatch(/HC0/);
    });
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 3:/);
    // With nothing locked and a later model on screen, the row still comes back beside the model it was made under.
    await act(() => store.actions.unlock(threadId));
    await act(() => store.actions.estimate(threadId, { ...spec, regressors: ['educ', 'exper', 'tenure'] }));
    await user.click(screen.getByRole('button', { name: 'Start the next change from Run 2' }));
    expect(store.shownRun(threadId)?.id).toBe(a);
    expect((await screen.findByText(/^Run \d:/)).textContent).toMatch(/^Run 1:/);
    expect(screen.getByText('Rows left out stay in Robustness. The equation starts from Run 1.')).toBeTruthy();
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
    held = { type: 'runTest', until: answer.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Do several terms matter together/ }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    await add('female');
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    const onScreen = (run: string) => waitFor(() => { expect(document.querySelector('.res-run')?.textContent).toMatch(run); });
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
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure', 'female'], se: 'HC1' });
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
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], se: 'HC1' });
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
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure', 'female'], se: 'HC1' });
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
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], se: 'HC1' });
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
    const { run } = await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper'], se: 'HC1' });
    await store.actions.runTest(run.id, { kind: 'joint', terms: ['exper'] });
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'tenure'], se: 'HC1' });
    show(threadId);
    await onScreen('Run 2:');
    const answer = Promise.withResolvers<undefined>();
    held = { type: 'runTest', until: answer.promise };
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New test' }));
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'tenure' }));
    await user.click(within(builder).getByRole('button', { name: /Run test/ }));
    held = null;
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
      held = { type: 'runTest', until: gate.promise };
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

  test('a term dragged out lands after a keyboard add made in the same moment, and neither is lost', async () => {
    show(await ready());
    await add('exper');
    await add('tenure');
    // jsdom lays nothing out: the tray sits below the equation, and the drag moves the chip onto it.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.closest('.tray') ? 500 : 0;
      return { x: 0, y: top, left: 0, top, right: 100, bottom: top + 40, width: 100, height: 40, toJSON: () => ({}) };
    });
    const chip = within(equation()).getByRole('button', { name: /^tenure\./ });
    fireEvent.pointerDown(chip, { clientX: 10, clientY: 10, isPrimary: true, button: 0 });
    fireEvent.pointerMove(document, { clientX: 10, clientY: 30 });
    fireEvent.pointerMove(document, { clientX: 10, clientY: 520 });
    fireEvent.pointerUp(document, { clientX: 10, clientY: 520 });
    await add('female');
    await waitFor(() => {
      expect(line()).toEqual(['educ', 'exper', 'female']);
    });
    vi.restoreAllMocks();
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
    await store.actions.estimate(threadId, { outcome: 'lwage', regressors: ['educ', 'exper', 'expersq'], se: 'HC1' });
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
