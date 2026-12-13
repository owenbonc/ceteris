// @vitest-environment jsdom
// Check over the real store and bridge, with the engine's far side faked: rule 5 on the step (criterion 7), statuses
// following the current run's tests (criterion 10), the lock and Why switch (criterion 8, 4.3), the reasoning cards'
// content (criterion 13) and MLR.2's cluster suggestion (criterion 24).
import { channels, type Channel, type ModelSpec, type Project, type TestRequest } from '@ceteris/contracts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const hash = 'a'.repeat(64);
const columns = [
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', logOf: 'wage' },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'tenure', kind: 'numeric' },
  { name: 'firm', kind: 'categorical' },
];
// Numbers rule 5 hides, each written so its 4-significant-figure form can be searched for in the page.
const SECRET = { educ: 0.4321, educT: 43.21, educP: 0.03217, ci: [0.3123, 0.5123], r2: 0.6543, adjR2: 0.6432, f: 65.43 };
const secrets = ['0.4321', '43.21', '0.03217', '0.3123', '0.5123', '0.6543', '0.6432', '65.43'];

/** Each diagnostic's p value; the HC3 column's when an estimand is small. */
let p: Record<string, number> = {};
let written: Project | undefined;

function engine(type: string, payload: Record<string, unknown>): unknown {
  switch (type) {
    case 'init':
      return { versions: { python: '3.14.2', pyodide: '314.0.8', numpy: '2', scipy: '1', pandas: '3', statsmodels: '0.14.6', patsy: '1' }, loadMs: 1 };
    case 'loadDataset':
      return { name: 'wage1.csv', format: 'csv', rows: 526, hash, columns };
    case 'applyPipeline':
      return { meta: { name: 'wage1.csv', format: 'csv', rows: 520, hash, columns }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] };
    case 'estimate': {
      const spec = payload.spec as ModelSpec;
      const coefs = [...spec.regressors, 'const'].map((term) =>
        term === 'educ'
          ? { term, estimate: SECRET.educ, se: 0.0074, classicalSe: 0.0072, t: SECRET.educT, p: SECRET.educP, ci: SECRET.ci }
          : { term, estimate: 0.0268, se: 0.0052, classicalSe: 0.0051, t: 5.154, p: 0.0001, ci: [0.0166, 0.037] },
      );
      return { n: 526, df: 526 - coefs.length, rowsLost: {}, coefs, r2: SECRET.r2, adjR2: SECRET.adjR2, f: { stat: SECRET.f, p: 0.00001, robust: true }, seType: spec.se, mde: 0.02072 };
    }
    case 'runTest': {
      const test = payload.test as TestRequest;
      return { test: test.kind, statistic: 1.56, df: [2, 515], p: p[test.kind] ?? 0.5, reading: `${test.kind} reading` };
    }
    case 'diagnose':
      return {
        rows: [0, 1, 2, 3],
        fitted: [1, 2, 3, 4],
        residuals: [0.1, -0.2, 0.15, -0.05],
        leverage: [0.1, 0.2, 0.3, 0.9],
        cooks: [0.01, 0.02, 0.03, 2.5],
        qq: { theoretical: [-1, 0, 1, 2], sample: [-1.1, 0, 0.9, 2.2] },
        vif: [
          { term: 'educ', value: 1.138 },
          { term: 'exper', value: 14.21 },
        ],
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
        engine: { request: (type: string, payload: Record<string, unknown>) => Promise.resolve(engine(type, payload)), cancel: () => undefined } as never,
      }),
  };
});

let store: typeof import('../../../state');
let Check: typeof import('./Check').Check;
let ui: { TipProvider: typeof import('../../../ui/buttons').TipProvider; PlaceContext: typeof import('../../../ui/place').PlaceContext };

beforeEach(async () => {
  p = {};
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.resetModules();
  store = await import('../../../state');
  ({ Check } = await import('./Check'));
  ui = { TipProvider: (await import('../../../ui/buttons')).TipProvider, PlaceContext: (await import('../../../ui/place')).PlaceContext };
});

afterEach(() => {
  cleanup();
});

const model = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, se: 'HC1' });

async function ready(): Promise<string> {
  await store.actions.start({ question: 'Does schooling raise wages?', dataset: { file: { name: 'wage1.csv', format: 'csv', bytes: new Uint8Array([1]) } }, groupId: null });
  const threadId = written?.threads[0]?.id ?? '';
  await store.actions.editEstimand(threadId, {
    text: 'Does schooling raise wages?',
    outcome: { column: 'lwage' },
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  await store.actions.estimate(threadId, model(['educ', 'exper', 'tenure']));
  return threadId;
}

function show(threadId: string) {
  return render(
    <ui.TipProvider>
      <ui.PlaceContext value={`project/estimand/${threadId}/check`}>
        <Check threadId={threadId} />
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

// hidden: rows stay readable while the peek is open over them.
const row = (name: string) => screen.getByRole('button', { name: new RegExp(name), hidden: true });
const statusOf = (name: string) => within(row(name)).getAllByRole('img', { hidden: true })[0]?.getAttribute('aria-label');

async function settled() {
  await waitFor(() => {
    expect(statusOf('MLR.6 Normality')).not.toBe('Not checked');
  });
}

describe('Check', () => {
  test('rule 5: before the lock the bar shows the SE and the MDE, and no hidden number is anywhere on the step or in any card', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const bar = document.querySelector('.decision-bar')?.textContent ?? '';
    expect(bar).toContain('0.02072');
    expect(bar).toContain('0.007400');
    expect(bar).toContain('HC1');
    const user = userEvent.setup();
    await user.click(row('MLR.1 Linear'));
    // Every card, moved through with the down key, then the expanded views.
    const seen = new Set<string>();
    for (let i = 0; i < 7; i++) {
      seen.add((await screen.findByRole('dialog')).querySelector('h2')?.textContent ?? '');
      for (const secret of secrets) expect(page()).not.toContain(secret);
      await user.keyboard('{ArrowDown}');
    }
    expect(seen.size).toBe(7);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Expand the minimum detectable effect' }));
    for (const secret of secrets) expect(page()).not.toContain(secret);
  });

  test('nothing in Check calls reveal, imports the bridge or reads a full result', () => {
    const dir = import.meta.dirname;
    for (const file of readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))) {
      const source = readFileSync(path.join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/\breveal\s*\(|\.reveal\b|engine-bridge|EstimateResult|RunResults|TestResult\b|contracts\/src\/engine/);
    }
  });

  test("criterion 10: each testable card's status follows its test at 5 percent on the current run, and changes with the run", async () => {
    p = { reset: 0.2111, breuschPagan: 0.01, white: 0.2, jarqueBera: 0.0001 };
    const threadId = await ready();
    const first = show(threadId);
    await settled();
    expect(statusOf('MLR.1 Linear')).toBe('Looks fine');
    expect(statusOf('MLR.5 Homo')).toBe('Violated');
    expect(statusOf('MLR.6 Normality')).toBe('Violated');
    expect(statusOf('MLR.3 No perfect')).toBe('Looks fine');
    expect(statusOf('MLR.2 Random')).toBe("Can't be tested");
    expect(statusOf('MLR.4 Zero')).toBe("Can't be tested");
    expect(row('MLR.5 Homo').textContent).toContain('Handled by robust SEs');
    first.unmount();

    p = { reset: 0.003, breuschPagan: 0.3, white: 0.4, jarqueBera: 0.6 };
    await store.actions.estimate(threadId, model(['educ', 'exper']));
    show(threadId);
    await settled();
    expect(statusOf('MLR.1 Linear')).toBe('Violated');
    expect(statusOf('MLR.5 Homo')).toBe('Looks fine');
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
  });

  test('criterion 8: the lock dialog lists the open cards, Lock anyway calls lock once with them, and Why switch comes only after a look on another model', async () => {
    const threadId = await ready();
    const lock = vi.spyOn(store.actions, 'lock');
    const first = show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Lock with 2 assumptions open?');
    expect(dialog.textContent).toContain('MLR.2 Random sampling');
    expect(dialog.textContent).toContain('MLR.4 Zero conditional mean');
    expect(dialog.textContent).toContain('Pre-specified');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe('Back to the assumptions');
    });
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(store.useRoute).toBeDefined();
      expect(written?.threads[0]?.lockedRunId).not.toBeNull();
    });
    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock.mock.calls[0]?.slice(1, 3)).toEqual([written?.runs[0]?.id, ['mlr2', 'mlr4']]);
    await waitFor(() => {
      expect(written?.runs[0]?.lookedAt).toBeDefined();
    });
    first.unmount();

    // Changing the model unlocks it; locking the new one, after the first look, asks why.
    await store.actions.unlock(threadId);
    await store.actions.estimate(threadId, model(['educ', 'exper']));
    show(threadId);
    await settled();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const again = await screen.findByRole('alertdialog');
    await user.type(within(again).getByRole('textbox', { name: /Why switch to this model\?/ }), 'tenure is a channel of education');
    await user.click(within(again).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(2);
    });
    expect(lock.mock.calls[1]?.[3]).toBe('tenure is a channel of education');
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  });

  test('after the lock the step offers Unlock plainly, and unlocking brings back Lock and see result', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    await user.click(await screen.findByRole('button', { name: 'Lock anyway' }));
    await user.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(await screen.findByRole('button', { name: 'Lock and see result' })).toBeTruthy();
  });

  test("criterion 13: each reasoning card's required content is there, and answers save with the estimand", async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.4 Zero'));
    const peek = await screen.findByRole('dialog');
    // Omitted variables: a named candidate, the formula's components, the sign table, the caveat with the sign flip, the diagram.
    await user.click(within(peek).getByRole('button', { name: 'Name a variable left out of the model' }));
    await user.type(within(peek).getByRole('textbox', { name: 'Name a candidate' }), 'ability{Enter}');
    await user.click(await within(peek).findByRole('radio', { name: 'Raises it' }));
    await user.click(within(peek).getByRole('radio', { name: 'Together' }));
    await waitFor(() => {
      expect(peek.textContent).toContain('Likely upward bias');
    });
    expect(within(peek).getByRole('math', { name: 'Cov(educ, ability) divided by Var(educ)' })).toBeTruthy();
    expect(peek.textContent).toContain('effect of ability on lwage');
    for (const cell of ['upward bias', 'downward bias']) expect(within(peek).getAllByRole('cell', { name: cell })).toHaveLength(2);
    expect(peek.textContent).toContain('the sign can flip');
    expect(within(peek).getByRole('img', { name: /ability, left out of the model, points to educ and to lwage/ })).toBeTruthy();
    expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr4-omitted')?.answers).toEqual({ candidates: [{ name: 'ability', effect: '+', moves: '+' }], selected: 'ability' });

    // Measurement error: the simple and the with-controls attenuation factors, and the flattened line.
    await user.click(within(peek).getByRole('tab', { name: 'Measurement error' }));
    expect(within(peek).getByRole('math', { name: 'Var(true educ) divided by Var(true educ) + Var(error)' })).toBeTruthy();
    expect(within(peek).getByRole('math', { name: 'Var(true educ net of controls) divided by Var(true educ net of controls) + Var(error)' })).toBeTruthy();
    expect(within(peek).getByRole('img', { name: /flatter/ })).toBeTruthy();

    // Proxy variables: the two conditions.
    await user.click(within(peek).getByRole('tab', { name: 'Proxy variables' }));
    expect(within(peek).getByRole('radiogroup', { name: '1 · The proxy stays out of the ideal error' })).toBeTruthy();
    expect(within(peek).getByRole('radiogroup', { name: /2 · Given the proxy, the other regressors don't predict/ })).toBeTruthy();

    // Bad controls: channels (mediators) and controls caused by the outcome, for each control, with the path diagram.
    await user.click(within(peek).getByRole('tab', { name: 'Bad controls' }));
    expect(within(peek).getByRole('combobox', { name: 'Is exper a channel of educ?' })).toBeTruthy();
    expect(within(peek).getByRole('combobox', { name: 'Is tenure caused by lwage?' })).toBeTruthy();
    expect(within(peek).getByRole('img', { name: /a channel/ })).toBeTruthy();

    // Marking it reasoned through is per reasoning card; MLR.4 stays can't be tested until all four are.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => {
      expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr4-bad')?.status).toBe('reasoned');
    });
    expect(statusOf('MLR.4 Zero')).toBe("Can't be tested");

    // Sample selection: the two-panel diagram and its questions.
    await user.keyboard('{ArrowUp}');
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('MLR.2 Random sampling');
    });
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: /Two scatter plots of y against x/ })).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByRole('radiogroup', { name: 'Was the sample cut on anything?' })).toBeTruthy();
  });

  test('criterion 24: MLR.2 suggests cluster-robust SEs by the grouping column the user names', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    const peek = await screen.findByRole('dialog');
    expect(peek.textContent).not.toContain('cluster-robust SEs by firm');
    within(peek).getByRole('combobox', { name: /Do observations come in groups\?/ }).focus();
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: 'firm' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('cluster-robust SEs by firm suit this model');
    });
    expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr2')?.answers.groups).toBe('firm');
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
  });
});
