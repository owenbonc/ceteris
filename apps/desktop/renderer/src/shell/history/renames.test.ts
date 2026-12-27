// What Compare, History and Model's "changed since" line say of two runs either side of a Rename (5.5, 5.10).
import type { CleanBlock, Dataset, ModelSpec, Project, Run, TermRecipe } from '@ceteris/contracts';
import { changedSince, findRunNow, nestedTest, runName } from '@ceteris/project';
import { describe, expect, test } from 'vitest';
import { difference } from './runs';

const [BEFORE, AFTER, NO_TERMS, TERMS] = ['b', 'c', 'd', 'e'].map((c) => c.repeat(64)) as [string, string, string, string];
const rename = (from: string, to: string): CleanBlock => ({ id: `${from}-${to}`, enabled: true, kind: 'rename', params: { from, to } });
const filter: CleanBlock = { id: 'f', enabled: true, kind: 'filter', params: { column: 'year', op: '>', value: 1980 } };
const square = (name: string): TermRecipe => ({ id: 'sq', name, kind: 'power', inputs: ['exper'], params: { power: 2 } });

type Model = { regressors: string[]; outcome?: string; estimator?: ModelSpec['estimator']; clusterBy?: string };
const specOf = ({ outcome = 'lwage', regressors, estimator = { kind: 'ols' }, clusterBy = 'firm' }: Model): ModelSpec => ({ outcome, regressors, estimator, se: 'cluster', clusterBy });

/** Run 1 before the names changed, then Run 2, which came from it, on the data as it now stands. */
function pair(first: ModelSpec, second: ModelSpec, clean: CleanBlock[], terms = square('expersq')) {
  const run = (id: string, spec: ModelSpec, pipelineHash: string, recipeHash: string): Run => ({ id, threadId: 't', createdAt: '2026-12-27T09:00:00.000Z', spec, pipelineHash, recipeHash, panel: { unit: 'nr', time: 'year' }, columnRecipes: {}, tests: [] });
  const runs: [Run, Run] = [run('1', first, BEFORE, NO_TERMS), { ...run('2', second, AFTER, TERMS), parentId: '1' }];
  const columns = ['lwage', 'educ', 'exper', 'tenure', 'nr', 'year', 'firm', 'motheduc'].map((name) => ({ name, kind: 'numeric' }));
  const dataset = { meta: { hash: 'a', columns }, clean, terms: [terms], recipeHistory: [], panel: { unit: 'nr', time: 'year' } } as unknown as Dataset;
  const project = { threads: [{ id: 't', dataset: 'a' }], datasets: [dataset], pipelines: { [BEFORE]: [], [AFTER]: clean }, recipes: { [NO_TERMS]: [square('expersq')], [TERMS]: [terms] }, runs } as unknown as Project;
  return { project, dataset, runs };
}

const SAME = 'The runs have the same terms: only';
const iv = (endogenous: string, instrument: string): ModelSpec['estimator'] => ({ kind: '2sls', endogenous, instruments: [instrument] });

const RENAMES: { what: string; from: string; to: string; model: (name: string) => Model; built?: true; unread?: true }[] = [
  { what: 'outcome', from: 'lwage', to: 'logwage', model: (outcome) => ({ outcome, regressors: ['educ'] }) },
  { what: 'term', from: 'educ', to: 'schooling', model: (name) => ({ regressors: [name] }) },
  { what: 'built variable', from: 'expersq', to: 'exper2', model: (name) => ({ regressors: ['educ', name] }), built: true },
  { what: 'unit', from: 'nr', to: 'person', model: (unit) => ({ regressors: ['educ'], estimator: { kind: 'fe', unit }, clusterBy: unit }) },
  { what: 'time', from: 'year', to: 'period', model: () => ({ regressors: ['educ'], estimator: { kind: 'fe', unit: 'nr' }, clusterBy: 'nr' }), unread: true },
  { what: 'cluster column', from: 'firm', to: 'company', model: (clusterBy) => ({ regressors: ['educ'], clusterBy }) },
  { what: 'instrument', from: 'motheduc', to: 'mother', model: (name) => ({ regressors: ['educ'], estimator: iv('educ', name) }) },
  { what: 'instrumented regressor', from: 'educ', to: 'schooling', model: (name) => ({ regressors: [name], estimator: iv(name, 'motheduc') }) },
];

describe.each(RENAMES)('two runs either side of a Rename of the $what', ({ from, to, model, built, unread }) => {
  const clean = built ? [] : [rename(from, to)];
  const terms = square(built ? to : 'expersq');
  const [then, now] = [specOf(model(from)), specOf(model(to))];
  const renamed = unread ? [] : [`Renamed: ${from} → ${to}`];
  const classical: ModelSpec = { outcome: now.outcome, regressors: now.regressors, estimator: now.estimator, se: 'classical' };

  test.each([
    { differs: 'names alone', spec: now, clean, compare: `The runs are the same model${unread ? '' : ' under different names'}, so there is no difference to test.`, history: [], since: { equation: false, data: !unread } },
    { differs: 'a term', spec: { ...now, regressors: [...now.regressors, 'tenure'] }, clean, compare: null, history: ['+ tenure'], since: { equation: true, data: !unread } },
    { differs: 'the SE type', spec: classical, clean, compare: `${SAME} the SE type differs, so there is no difference to test.`, history: ['SE: classical'], since: { equation: true, data: !unread } },
    { differs: 'the rows', spec: now, clean: [filter, ...clean], compare: `${SAME} the data differs, so there are no extra terms to test.`, history: ['Clean changed'], since: { equation: false, data: true } },
    { differs: 'the rows and the SE type', spec: classical, clean: [filter, ...clean], compare: `${SAME} the data and the SE type differ, so there are no extra terms to test.`, history: ['SE: classical', 'Clean changed'], since: { equation: true, data: true } },
  ])('that differ in $differs', ({ spec, clean: after, compare, history, since }) => {
    const { project, dataset, runs: [one, two] } = pair(then, spec, after, terms);
    const said = compare === null ? { bigger: two, smaller: one } : { why: compare };
    expect(difference(project, one, two)).toEqual(said);
    expect(difference(project, two, one)).toEqual(said);
    expect(runName(project, two)).toBe([...history, ...renamed].join('; ') || spec.regressors.join(', '));
    expect(changedSince(project, dataset, one, spec)).toEqual(since);
    expect(findRunNow(project, dataset, 't', spec)).toBe(since.equation || since.data ? two : one);
  });
});

describe('the test of the difference asks for the terms the bigger run adds, under its own names (5.5)', () => {
  const clean = [rename('educ', 'schooling'), rename('firm', 'company')];
  const [small, big] = [specOf({ regressors: ['educ'] }), specOf({ regressors: ['schooling', 'tenure'], clusterBy: 'company' })];

  test('whichever of the two came first', () => {
    const up = pair(small, big, clean);
    expect(nestedTest(up.project, up.runs[1], up.runs[0])).toEqual({
      kind: 'nested',
      against: { runId: '1', spec: specOf({ regressors: ['schooling'], clusterBy: 'company' }), pipelineHash: BEFORE, recipeHash: NO_TERMS, renamed: [{ name: 'schooling', was: 'educ' }, { name: 'company', was: 'firm' }] },
    });
    const down = pair(specOf({ regressors: ['educ', 'tenure'] }), specOf({ regressors: ['schooling'], clusterBy: 'company' }), clean);
    expect(nestedTest(down.project, down.runs[0], down.runs[1])).toEqual({
      kind: 'nested',
      against: { runId: '2', spec: small, pipelineHash: AFTER, recipeHash: TERMS, renamed: [{ name: 'educ', was: 'schooling' }, { name: 'firm', was: 'company' }] },
    });
  });

  test('and so of a hidden term that took a control’s old name, which rule 5 withholds by its name', () => {
    const squared: TermRecipe = { id: 'sq', name: 'exper', kind: 'power', inputs: ['educ'], params: { power: 2 } };
    const { project, runs: [one, two] } = pair(specOf({ regressors: ['educ', 'exper'] }), specOf({ regressors: ['educ', 'years', 'exper'] }), [rename('exper', 'years')], squared);
    expect(difference(project, one, two)).toEqual({ bigger: two, smaller: one });
    expect(nestedTest(project, two, one)).toMatchObject({ against: { spec: { regressors: ['educ', 'years'] }, renamed: [{ name: 'years', was: 'exper' }] } });
  });

  test('with no names to follow when none the smaller run reads changed', () => {
    const { project, runs: [one, two] } = pair(small, specOf({ regressors: ['educ', 'tenure'] }), [rename('nr', 'person')]);
    expect(nestedTest(project, two, one)).toEqual({ kind: 'nested', against: { runId: '1', spec: small, pipelineHash: BEFORE, recipeHash: NO_TERMS } });
  });
});

describe('a name another variable has taken since', () => {
  const swapped = (a: string, b: string) => [rename(a, 'held'), rename(b, a), rename('held', b)];

  test('is no variable the two runs share', () => {
    const swap = swapped('exper', 'tenure');
    const { project, runs: [one, two] } = pair(specOf({ regressors: ['educ', 'exper'] }), specOf({ regressors: ['educ', 'exper'] }), swap);
    const neither = { why: 'Neither run has every term of the other: an F test compares a model with one it contains.' };
    expect(difference(project, one, two)).toEqual(neither);
    const more = pair(specOf({ regressors: ['educ', 'exper'] }), specOf({ regressors: ['educ', 'exper', 'nr'] }), swap);
    expect(difference(more.project, ...more.runs)).toEqual(neither);
  });

  test('is not shared by a robustness row that came later on the data as it was', () => {
    const terms: TermRecipe = { id: 'sq', name: 'exper', kind: 'power', inputs: ['years'], params: { power: 2 } };
    for (const extra of [[], ['nr']]) {
      const { project, runs: [one, two] } = pair(specOf({ regressors: ['educ', 'exper'] }), specOf({ regressors: ['educ', 'exper', ...extra] }), [rename('exper', 'years')], terms);
      const row: Run = { ...one, id: '3', spec: { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'classical' }, parentId: '1' };
      const later = { ...project, recipes: { ...project.recipes, [NO_TERMS]: [] }, runs: [one, two, row] };
      expect(difference(later, two, row)).toEqual({ why: 'Neither run has every term of the other: an F test compares a model with one it contains.' });
    }
  });

  test('leaves two runs of all of them one model under different names', () => {
    const all = specOf({ regressors: ['educ', 'exper', 'tenure'] });
    const { project, runs } = pair(all, all, swapped('exper', 'tenure'));
    expect(difference(project, ...runs)).toEqual({ why: 'The runs are the same model under different names, so there is no difference to test.' });
  });

  test('is told apart in the reason, by the names they have now', () => {
    const fe = (unit: string) => specOf({ regressors: ['educ'], estimator: { kind: 'fe', unit }, clusterBy: unit });
    const units = pair(fe('nr'), fe('nr'), swapped('nr', 'firm'));
    expect(difference(units.project, ...units.runs)).toEqual({ why: 'The runs have different units (firm and nr), so no F test compares them.' });
    const ivs = pair(specOf({ regressors: ['educ'], estimator: iv('educ', 'motheduc') }), specOf({ regressors: ['educ'], estimator: iv('educ', 'motheduc') }), swapped('motheduc', 'tenure'));
    expect(difference(ivs.project, ...ivs.runs)).toEqual({ why: 'The runs use different instruments (tenure for educ; motheduc for educ), so no F test compares them.' });
    const outcomes = pair(specOf({ regressors: ['educ'] }), specOf({ regressors: ['educ'] }), swapped('lwage', 'tenure'));
    expect(difference(outcomes.project, ...outcomes.runs)).toEqual({ why: 'The runs explain different outcomes (tenure and lwage), so no F test compares them.' });
  });
});
