import type { Dataset, Estimand, Estimator, LogEntry, ModelSpec, Panel, Project, Run, TermRecipe, VariableRef } from '@ceteris/contracts';
import { READING } from '@ceteris/contracts/reading.test-util';
import { describe, expect, test } from 'vitest';
import {
  FROM_SCREEN,
  UNTOUCHED,
  add,
  addInstruments,
  answering,
  answers,
  changedFrom,
  chooseEstimator,
  instrumentsOf,
  modelOf,
  openInstruments,
  opening,
  place,
  regressorsOf,
  remove,
  removeInstrument,
  rowOf,
  settled,
  landedOn,
  ownRun,
  parentOf,
  startFrom,
  stopInstruments,
  unlocks,
  type Draft,
  type DraftContext,
  type Grows,
} from './draft';

const file = 'a'.repeat(64);
const col = (column: string): VariableRef => ({ column });
const educsq: TermRecipe = { id: 'sq', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
const PANEL: Panel = { unit: 'nr', time: 'year' };
const OLS = { kind: 'ols' } as const;
const FE: Estimator = { kind: 'fe', unit: 'nr' };
const iv = (...instruments: string[]): Extract<Estimator, { kind: '2sls' }> => ({ kind: '2sls', endogenous: 'educ', instruments });

const run = (id: string, regressors: string[], more: Partial<ModelSpec> = {}, panel: Panel | null = null, parentId?: string): Run => ({
  id,
  threadId: 't',
  createdAt: '2026-12-27T09:00:00.000Z',
  spec: { outcome: 'lwage', regressors, estimator: OLS, se: 'HC1', ...more } as ModelSpec,
  pipelineHash: 'p',
  recipeHash: 'r',
  panel,
  columnRecipes: {},
  tests: [],
  ...(parentId !== undefined && { parentId }),
});
const byUnit = { se: 'cluster', clusterBy: 'nr' } as const;
const rowEntry = (made: Run): LogEntry => ({ type: 'run', at: made.createdAt, runId: made.id, threadId: 't', spec: made.spec, pipelineHash: file, recipeHash: file, panel: made.panel, standard: true });

const QUESTION = { outcome: col('lwage'), focus: col('educ') } as Estimand;
/** Model opened on the last of the runs, or on none. */
function on(runs: Run[] = [], { panel = null, clean = [], log = [], question = QUESTION, estimating = null }: { panel?: Panel | null; clean?: Dataset['clean']; log?: LogEntry[]; question?: Estimand; estimating?: Grows | null } = {}): DraftContext {
  const names = ['lwage', 'educ', 'exper', 'tenure', 'motheduc', 'fatheduc', 'nr', 'year'];
  const dataset: Dataset = {
    meta: { name: 'w', format: 'csv', rows: 9, hash: file, reading: READING, columns: names.map((name) => ({ name, kind: 'numeric' })) },
    clean,
    terms: [educsq],
    overlap: [],
    recipeHistory: [],
    panel,
  };
  const project = { runs, datasets: [dataset], pipelines: { p: [] }, recipes: { r: [educsq] } } as unknown as Project;
  const shown = runs.at(-1) ?? null;
  const focus = question.focus && 'column' in question.focus ? question.focus.column : '';
  return { project, log, dataset, run: shown, outcome: 'lwage', focusTerms: new Set(focus === 'educ' ? ['educ', 'educsq'] : [focus]), opened: opening(project, dataset, shown, question), estimating };
}
const asks = (draft: Draft, at: DraftContext) => {
  const { regressors, estimator, se } = modelOf(draft, at);
  return { regressors, estimator, se };
};
const instruments = (draft: Draft, at: DraftContext) => instrumentsOf(draft, at)?.instruments;
/** The draft with these instruments for educ. */
const withIv = (draft: Draft, at: DraftContext, ...names: string[]) => addInstruments(openInstruments(draft, 'educ', at), names, at)?.draft ?? draft;

describe('what Estimate asks for', () => {
  const HC1 = { se: 'HC1' } as const;
  test.each<[string, DraftContext, ReturnType<typeof asks>]>([
    ['the variable of interest alone before the first run', on(), { regressors: ['educ'], estimator: OLS, se: HC1 }],
    ['no estimator on a panel until one is chosen (P2.2)', on([], { panel: PANEL }), { regressors: ['educ'], estimator: null, se: byUnit }],
    ['the run on screen, its instruments and SE type too', on([run('1', ['educ', 'exper'], { estimator: iv('motheduc'), se: 'classical' })]), { regressors: ['educ', 'exper'], estimator: iv('motheduc'), se: { se: 'classical' } }],
    ['the question’s own line over a run of another question', on([run('1', ['educ', 'exper'], { estimator: iv('motheduc') })], { question: { ...QUESTION, focus: col('exper') } }), { regressors: ['exper'], estimator: OLS, se: HC1 }],
    ['no estimator where the run was asked for before the panel was declared (P2.2)', on([run('1', ['educ', 'exper'])], { panel: PANEL }), { regressors: ['educ', 'exper'], estimator: null, se: byUnit }],
    ['a run’s variables under their names now', on([run('1', ['educ', 'exper'])], { clean: [{ id: 'b', enabled: true, kind: 'rename', params: { from: 'exper', to: 'years' } }] }), { regressors: ['educ', 'years'], estimator: OLS, se: HC1 }],
  ])('%s', (_what, at, model) => {
    expect(asks(UNTOUCHED, at)).toEqual(model);
  });

  test('a fixed effects run’s own SEs under its estimator, and a new model’s under another (P2.2)', () => {
    const at = on([run('1', ['educ'], { estimator: FE, se: 'classical' }, PANEL)], { panel: PANEL });
    expect(asks(UNTOUCHED, at)).toMatchObject({ estimator: { kind: 'fe' }, se: { se: 'classical' } });
    expect(asks(chooseEstimator(UNTOUCHED, { from: null, chosen: 're' }), at)).toMatchObject({ estimator: { kind: 're' }, se: byUnit });
  });

  test('instruments only on a pooled model (P2.3)', () => {
    const at = on([], { panel: PANEL });
    const pooled = withIv({ grows: { from: null, chosen: 'ols' } }, at, 'motheduc');
    expect(asks(pooled, at)).toMatchObject({ estimator: iv('motheduc') });
    const fixed: Draft = { ...pooled, grows: { from: null, chosen: 'fe' } };
    expect(asks(fixed, at)).toMatchObject({ estimator: { kind: 'fe' } });
    expect(instrumentsOf(fixed, at)).toBeNull();
    expect(addInstruments(fixed, ['fatheduc'], at)).toBeNull();
  });

  test('an estimator chosen on a panel goes with the panel', () => {
    expect(asks({ grows: { from: null, chosen: 'fe' } }, on())).toMatchObject({ estimator: OLS });
  });

  test('a model started from another run grows from that one', () => {
    const at = on([run('1', ['educ', 'tenure'], { se: 'classical' }), run('2', ['educ'])]);
    const first = at.project.runs[0];
    if (!first) throw new Error('no first run');
    expect(asks(startFrom(first, at, first.id), at)).toEqual({ regressors: ['educ', 'tenure'], estimator: OLS, se: { se: 'classical' } });
  });

  test('pooled OLS of a robustness row is a choice only where the model it was made under chose it (P2.2)', () => {
    const from = (parentPanel: Panel | null) => {
      const row = run('2', ['educ'], { se: 'classical' }, PANEL, '1');
      const at = on([run('1', ['educ'], {}, parentPanel), row], { panel: PANEL, log: [rowEntry(row)] });
      return modelOf(startFrom(row, at, '1'), at).estimator;
    };
    expect(from(null)).toBeNull();
    expect(from(PANEL)).toEqual(OLS);
  });
});

test('a line is of the question with its variable of interest first and its outcome nowhere in it', () => {
  expect(answers(['educ', 'exper'].map(col), QUESTION)).toBe(true);
  expect(answers(['exper', 'educ'].map(col), QUESTION)).toBe(false);
  expect(answers(['educ', 'lwage'].map(col), QUESTION)).toBe(false);
});

describe('the draft under the question as it stands', () => {
  const at = on();
  const now = { ...at, outcome: 'motheduc' };
  const question = { ...QUESTION, outcome: col('motheduc') };

  test('is the same while it answers it', () => {
    const draft = withIv(add(UNTOUCHED, ['exper'], now), now, 'fatheduc');
    expect(answering(draft, now, question)).toBe(draft);
    expect(answering(UNTOUCHED, now, question)).toBe(UNTOUCHED);
  });

  test('loses only the instrument that is the outcome now (P2.3)', () => {
    const draft = withIv(add(UNTOUCHED, ['exper'], at), at, 'motheduc', 'fatheduc');
    const left = answering(draft, now, question);
    expect(regressorsOf(left, now)).toEqual(['educ', 'exper']);
    expect(instruments(left, now)).toEqual(['fatheduc']);
    const none = answering(withIv(UNTOUCHED, at, 'motheduc'), now, question);
    expect(instruments(none, now)).toEqual([]);
    expect(modelOf(none, now).estimator).toEqual(OLS);
  });

  test('starts again, without a row, once a term is the outcome', () => {
    const draft = withIv(add(UNTOUCHED, ['motheduc'], at), at, 'fatheduc');
    expect(answering(draft, now, question)).toEqual({ line: [col('educ')], instruments: 'none', grows: FROM_SCREEN });
  });
});

describe('a change to the equation', () => {
  const at = on([run('1', ['educ', 'exper', 'tenure'])]);
  const line = (draft: Draft) => regressorsOf(draft, at);

  test('adds at the end or a place, the terms built from the variable of interest at the front, and only what is new', () => {
    const short = remove(UNTOUCHED, ['tenure'], at);
    expect(line(add(short, ['nr'], at))).toEqual(['educ', 'exper', 'nr']);
    expect(line(add(short, ['nr'], at, 1))).toEqual(['educ', 'nr', 'exper']);
    expect(line(add(short, ['educsq'], at))).toEqual(['educ', 'educsq', 'exper']);
    expect(line(add(short, ['exper', 'nr'], at))).toEqual(['educ', 'exper', 'nr']);
    expect(add(short, ['exper'], at)).toBe(short);
  });

  test('adds no term that is an instrument', () => {
    const draft = withIv(UNTOUCHED, at, 'motheduc');
    expect(add(draft, ['motheduc'], at)).toBe(draft);
  });

  test('removes several at once', () => {
    expect(line(remove(UNTOUCHED, ['exper', 'tenure'], at))).toEqual(['educ']);
  });

  test('moves a term, never before the variable of interest', () => {
    expect(line(place(UNTOUCHED, 'tenure', 1, at))).toEqual(['educ', 'tenure', 'exper']);
    expect(line(place(UNTOUCHED, 'tenure', 0, at))).toEqual(['educ', 'tenure', 'exper']);
    expect(line(place(add(UNTOUCHED, ['educsq'], at), 'tenure', 1, at))).toEqual(['educ', 'educsq', 'tenure', 'exper']);
    expect(place(UNTOUCHED, 'exper', 1, at)).toBe(UNTOUCHED);
  });

  test('leaves what it doesn’t change to the run on screen', () => {
    expect(add(UNTOUCHED, ['nr'], at)).toEqual({ line: ['educ', 'exper', 'tenure', 'nr'].map(col), grows: FROM_SCREEN });
    expect(chooseEstimator(UNTOUCHED, FROM_SCREEN)).toEqual({ instruments: 'none', grows: FROM_SCREEN });
    expect(openInstruments(UNTOUCHED, 'educ', at)).toEqual({ instruments: { endogenous: col('educ'), instruments: [] }, grows: FROM_SCREEN });
  });
});

describe('a change to the instruments (P2.3)', () => {
  const at = on([run('1', ['educ', 'exper'], { se: 'HC3' })]);

  test('makes 2SLS with the first one, from a new model’s SEs, and OLS again without the last', () => {
    const empty = openInstruments(UNTOUCHED, 'educ', at);
    expect(rowOf(empty, at)).not.toBe('none');
    expect(asks(empty, at)).toMatchObject({ estimator: OLS, se: { se: 'HC3' } });
    const one = withIv(UNTOUCHED, at, 'motheduc');
    expect(asks(one, at)).toMatchObject({ estimator: iv('motheduc'), se: { se: 'HC1' } });
    const none = removeInstrument(one, 'motheduc', at);
    expect(instruments(none, at)).toEqual([]);
    expect(asks(none, at)).toMatchObject({ estimator: OLS, se: { se: 'HC3' } });
    expect(rowOf(stopInstruments(one, at), at)).toBe('none');
  });

  test('adds only what neither the row nor the equation has, and says whose they are', () => {
    const one = withIv(UNTOUCHED, at, 'motheduc');
    const more = addInstruments(one, ['motheduc', 'exper', 'fatheduc'], at);
    expect(more).toMatchObject({ endogenous: 'educ', fresh: ['fatheduc'] });
    expect(more && instruments(more.draft, at)).toEqual(['motheduc', 'fatheduc']);
    expect(addInstruments(one, ['motheduc', 'exper'], at)).toBeNull();
    expect(addInstruments(UNTOUCHED, ['motheduc'], at)).toBeNull();
  });

  test('takes one out by its name now, whether renamed since or built', () => {
    const renamed = on([run('1', ['exper'], { estimator: { ...iv('motheduc', 'fatheduc'), endogenous: 'exper' } })], { question: { ...QUESTION, focus: col('exper') }, clean: [{ id: 'b', enabled: true, kind: 'rename', params: { from: 'motheduc', to: 'mother' } }] });
    expect(instruments(removeInstrument(UNTOUCHED, 'mother', renamed), renamed)).toEqual(['fatheduc']);
    const built = addInstruments(openInstruments(UNTOUCHED, 'exper', at), ['educsq', 'motheduc'], at)?.draft ?? UNTOUCHED;
    expect(instruments(built, at)).toEqual(['educsq', 'motheduc']);
    expect(instruments(removeInstrument(built, 'educsq', at), at)).toEqual(['motheduc']);
  });

  test('closes the row once its regressor leaves the equation', () => {
    const open = openInstruments(UNTOUCHED, 'exper', at);
    expect(remove(open, ['exper'], at)).toEqual({ line: [col('educ')], instruments: 'none', grows: FROM_SCREEN });
    expect(rowOf(add(open, ['tenure'], at), at)).not.toBe('none');
  });
});

describe('what the next model grows from while one is estimated', () => {
  const asked: Grows = { from: null, chosen: null, changes: 4 };
  const at = on([run('1', ['educ', 'exper'])], { estimating: asked });
  const draft: Draft = { grows: asked };

  test('is pinned to its run by a row that changes the estimator, and put back with the row', () => {
    const one = withIv(draft, at, 'motheduc');
    expect(one.grows).toEqual({ from: '1', chosen: null, changes: 4, before: asked });
    expect(addInstruments(one, ['fatheduc'], at)?.draft.grows).toBe(one.grows);
    expect(removeInstrument(one, 'motheduc', at).grows).toBe(asked);
  });

  test('is pinned to the run the equation was started from, not the one on screen', () => {
    const started: Grows = { from: '1', chosen: null };
    const two = on([run('1', ['educ', 'exper']), run('2', ['educ'])], { estimating: started });
    expect(withIv({ grows: started }, two, 'motheduc').grows.from).toBe('1');
  });

  test('is pinned again once what the row had pinned is itself being estimated', () => {
    const pinned: Grows = { from: '1', chosen: null, before: asked };
    expect(withIv({ grows: pinned }, { ...at, estimating: pinned }, 'motheduc').grows).toEqual({ from: '1', chosen: null, before: pinned });
  });

  test('stays by any other change, and by the row once nothing is being estimated', () => {
    expect(add(draft, ['tenure'], at).grows).toBe(asked);
    expect(openInstruments(draft, 'educ', at).grows).toBe(asked);
    expect(withIv(draft, { ...at, estimating: null }, 'motheduc').grows).toBe(asked);
  });

  test('is settled by the answer only while the user hasn’t moved on, though to an equal one', () => {
    expect(settled(draft, asked, FROM_SCREEN).grows).toBe(FROM_SCREEN);
    const moved: Draft = { grows: { ...asked } };
    expect(settled(moved, asked, FROM_SCREEN)).toBe(moved);
  });
});

describe('the run the next model comes from (5.10)', () => {
  const asked: Grows = { from: '1', chosen: null };
  const line = [col('educ')];
  const two = run('2', ['educ']);

  test('is the model just estimated, unless the user has started from another run since', () => {
    expect(landedOn({ line, grows: asked }, asked, two).grows).toEqual({ from: '2', chosen: null });
    const other: Draft = { line, grows: { ...asked } };
    expect(landedOn(other, asked, two)).toBe(other);
  });

  test('is that model too under an estimator that waits for Estimate, and under a row that changed the estimator meanwhile, which keeps its own SEs', () => {
    const waits: Grows = { from: '1', chosen: 'fe', changes: 4 };
    expect(landedOn({ line, grows: waits }, waits, two).grows).toEqual({ from: '2', chosen: 'fe', changes: 4 });
    const pinned = landedOn({ line, grows: { from: '1', chosen: null, before: asked } }, asked, two).grows;
    expect([pinned.from, parentOf(pinned, null), pinned.before]).toEqual(['1', '2', undefined]);
    const linked = landedOn({ line, grows: { from: '1', chosen: 'ols', awaits: asked } }, asked, two).grows;
    expect([linked.from, parentOf(linked, null), linked.chosen, linked.awaits]).toEqual(['1', '2', 'ols', undefined]);
  });

  test('takes with it an estimator that waited once the model is of that one', () => {
    const met: Grows = { from: '1', chosen: 'ols', changes: 4 };
    expect(landedOn({ line, grows: met }, met, two).grows).toEqual({ from: '2', chosen: null });
  });

  test('is the run on screen for an equation the user hasn’t touched, and stays the one it was once they have', () => {
    const at = on([run('1', ['educ', 'exper']), two]);
    expect(landedOn({ grows: asked }, asked, two).grows.from).toBeNull();
    expect(ownRun(UNTOUCHED, at)).toBe(UNTOUCHED);
    expect(ownRun(add(UNTOUCHED, ['nr'], at), at).grows.from).toBe(at.run?.id);
    const waiting = add({ grows: asked }, ['nr'], at);
    expect(ownRun(waiting, at)).toBe(waiting);
    const inFlight = add(UNTOUCHED, ['nr'], at);
    expect(ownRun(inFlight, { ...at, estimating: inFlight.grows })).toBe(inFlight);
  });
});

describe('unlocking the locked model (4.3)', () => {
  const locked = run('1', ['educ', 'exper', 'tenure']);
  const at = on([locked]);
  const more = add(UNTOUCHED, ['nr'], at);
  test.each<[string, Draft, Draft, boolean]>([
    ['another term', UNTOUCHED, more, true],
    ['a term out', UNTOUCHED, remove(UNTOUCHED, ['exper'], at), true],
    ['the first instrument', openInstruments(UNTOUCHED, 'educ', at), withIv(UNTOUCHED, at, 'motheduc'), true],
    ['a term moved', UNTOUCHED, place(UNTOUCHED, 'tenure', 1, at), false],
    ['an instruments row opened', UNTOUCHED, openInstruments(UNTOUCHED, 'educ', at), false],
    ['an empty one closed', openInstruments(UNTOUCHED, 'educ', at), stopInstruments(UNTOUCHED, at), false],
    ['back to its own equation', more, remove(more, ['nr'], at), false],
  ])('%s', (_what, was, now, unlocked) => {
    expect(unlocks(locked, was, now, at)).toBe(unlocked);
  });

  test('a panel declared since changes no equation until an estimator is chosen (P2.2)', () => {
    const since = on([locked], { panel: PANEL });
    expect(changedFrom(locked, UNTOUCHED, since).equation).toBe(false);
    expect(changedFrom(locked, add(UNTOUCHED, ['nr'], since), since).equation).toBe(true);
    expect(changedFrom(locked, chooseEstimator(UNTOUCHED, { from: null, chosen: 'fe' }), since).equation).toBe(true);
  });

  test('instruments not yet estimated change the equation once a panel is declared, though 2SLS can’t take the run’s SEs, and the data only as they did (P2.2)', () => {
    const hc3 = run('1', ['educ', 'exper'], { se: 'HC3' });
    const since = on([hc3], { panel: PANEL });
    const draft: Draft = { instruments: { endogenous: col('educ'), instruments: [col('motheduc')] }, grows: FROM_SCREEN };
    expect(changedFrom(hc3, draft, since)).toEqual({ equation: true, data: false });
    const filtered = on([{ ...hc3, pipelineHash: 'q' }], { panel: PANEL });
    expect(changedFrom({ ...hc3, pipelineHash: 'q' }, draft, filtered)).toEqual({ equation: true, data: true });
  });
});
