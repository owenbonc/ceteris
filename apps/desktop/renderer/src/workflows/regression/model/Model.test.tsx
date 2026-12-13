// @vitest-environment jsdom
// Model over the real store and bridge, with the engine's far side faked: rule 5 in the page (criterion 7), building by
// keyboard (criterion 4), the HC3 column (criterion 6) and the specification test builder's terms.
import { channels, type Channel, type ModelSpec, type Project, type TestRequest } from '@ceteris/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const hash = 'a'.repeat(64);
const columns = [
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', logOf: 'wage' },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'tenure', kind: 'numeric' },
  { name: 'female', kind: 'binary' },
];
// Numbers rule 5 hides, each written so its 4-significant-figure form can be searched for in the page.
const SECRET = {
  educ: 0.4321,
  educT: 43.21,
  educP: 0.03217,
  educCi: [0.3123, 0.5123],
  sq: -0.002345,
  r2: 0.6543,
  adjR2: 0.6432,
  f: 65.43,
  turning: 12.34,
};
const secrets = ['0.4321', '43.21', '0.03217', '0.3123', '0.5123', '0.002345', '0.6543', '0.6432', '65.43', '12.34'];

let n = 526;
let written: Project | undefined;
function engine(type: string, payload: Record<string, unknown>): unknown {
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
      return { name: 'wage1.csv', format: 'csv', rows: 526, hash, columns };
    case 'applyPipeline': {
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
          columns: [...columns, ...terms],
        },
        pipelineHash: 'b'.repeat(64),
        recipeHash: 'c'.repeat(64),
        effects: [],
        warnings: [],
      };
    }
    case 'estimate': {
      const spec = payload.spec as ModelSpec;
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
        term === 'educ'
          ? {
              term,
              estimate: SECRET.educ,
              se: 0.0074,
              classicalSe: 0.0072,
              t: SECRET.educT,
              p: SECRET.educP,
              ci: SECRET.educCi,
              ...hc3(0.0074),
            }
          : term === 'educsq'
            ? {
                term,
                estimate: SECRET.sq,
                se: 0.00041,
                classicalSe: 0.0004,
                t: -5.719,
                p: 0.0002,
                ci: [-0.0031, -0.0015],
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
                ...hc3(0.0052),
              };
      const coefs = [...spec.regressors, 'const'].map(coef);
      return {
        n,
        df: n - coefs.length,
        rowsLost: {},
        coefs,
        r2: SECRET.r2,
        adjR2: SECRET.adjR2,
        f: { stat: SECRET.f, p: 0.00001, robust: true },
        seType: spec.se,
        ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy }),
        mde: 0.0207,
      };
    }
    case 'runTest': {
      const test = payload.test as TestRequest;
      return {
        test: test.kind,
        statistic: 17.94,
        df: [2, 522],
        p: 0.00001,
        reading: 'tenure and tenursq matter together at the 5 percent level.',
        classical: { statistic: 19.32, p: 0.00001 },
      };
    }
    case 'helper':
      return {
        kind: 'quadratic',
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
        return { explanations: 'concise', tipsDone: [] };
      case 'project:recent':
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
      // The project as the store last wrote it, read here because the store's hooks need a component.
      if (channel === 'project:write') written = (parsed as { project: Project }).project;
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
          request: (type: string, payload: Record<string, unknown>) => Promise.resolve(engine(type, payload)),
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
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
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
  await store.actions.changeTerms(hash, [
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
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  return threadId;
}

function show(threadId: string) {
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
    expect(page()).toContain('0.02680');
    for (const secret of secrets) expect(page()).not.toContain(secret);
    expect(screen.queryByRole('rowheader', { name: 'educ' })).toBeNull();

    const runId = written?.runs[0]?.id ?? '';
    await act(() => store.actions.lock(threadId, runId, []));
    shown.unmount();
    show(threadId);
    await screen.findByRole('rowheader', { name: 'educ' });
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
});
