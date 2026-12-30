import type { ColumnRecipe, Dataset, ModelSpec, Project, Run, TermRecipe } from '@ceteris/contracts';
import { rowWork } from './datasets';
import { draftOf, followsUnit, seStart, underUnit, unitChanged } from './panel';
import { datasetOf, sameValue, threadOf } from './project';
import { frameOf, refOf, specNow, termNames, variableName } from './variables';

export const recipeOf = (dataset: Dataset, name: string) => dataset.terms.find((r) => termNames(r).includes(name));

const inputKey = (dataset: Dataset, name: string) => JSON.stringify(refOf(name, dataset.meta.columns, dataset.clean, dataset.terms) ?? { name });

export const meaning = (dataset: Dataset, recipe: TermRecipe) => ({
  kind: recipe.kind,
  inputs: recipe.inputs.map((input) => inputKey(dataset, input)),
  params: recipe.kind === 'dummies' ? { base: recipe.params.base, dummies: recipe.params.dummies.map(({ id, values }) => ({ id, values })) } : recipe.params,
});

export const sortedRows = (spec: ModelSpec) => [...(spec.excludeRows ?? [])].sort((a, b) => a - b);
const asSet = (values: readonly (string | number)[] = []) => JSON.stringify([...values].sort());
export const seLabel = (spec: ModelSpec) => (spec.se === 'cluster' ? `clustered by ${spec.clusterBy}` : spec.se);

/** Whether two models have one estimator, 2SLS's instruments as a set. */
export const sameEstimator = (a: ModelSpec, b: ModelSpec): boolean => {
  const sorted = ({ estimator }: ModelSpec) => (estimator.kind === '2sls' ? { ...estimator, instruments: [...estimator.instruments].sort() } : estimator);
  return sameValue(sorted(a), sorted(b));
};
/** What a model reads as a variable: its outcome, its terms and its instruments. */
export const specVariables = ({ outcome, regressors, estimator }: ModelSpec) => [outcome, ...regressors, ...(estimator.kind === '2sls' ? estimator.instruments : [])];
/** Every name a model reads: its variables, then its cluster and unit columns. */
export const specNames = (spec: ModelSpec) => [...specVariables(spec), ...(spec.se === 'cluster' ? [spec.clusterBy] : []), ...('unit' in spec.estimator ? [spec.estimator.unit] : [])];

type ModelKey = Pick<Run, 'threadId' | 'spec' | 'pipelineHash' | 'recipeHash' | 'columnRecipes'>;

/** Same outcome, estimator, terms as a set, rows left out and SE type. */
export const sameSpec = (a: ModelSpec, b: ModelSpec): boolean =>
  a.outcome === b.outcome && sameEstimator(a, b) && asSet(a.regressors) === asSet(b.regressors) && asSet(a.excludeRows) === asSet(b.excludeRows) && seLabel(a) === seLabel(b);

/** Run identity (5.10, P2.5): an existing run of the same model under the same SE type, its variables read by the same recipes. */
export function findRun(project: Project, key: ModelKey): Run | undefined {
  const read = (of: ModelKey) => {
    const { dataset } = threadOf(project, key.threadId);
    return dataset !== null && recipesRead(frameOf(project, datasetOf(project, dataset), of), specVariables(key.spec));
  };
  return project.runs.find((r) => r.threadId === key.threadId && r.pipelineHash === key.pipelineHash && r.recipeHash === key.recipeHash && sameSpec(r.spec, key.spec) && sameValue(read(r), read(key)));
}

/** The enabled blocks that work on rows, without their ids, each column named as loaded. */
export const rowsWork = (dataset: Dataset) => rowWork(dataset, dataset.clean).flatMap(({ id: _id, ...block }) => (block.enabled ? [block] : []));

/** The forms a reading opens a loaded column by; bins and dummies change none (5.5). */
const READ: readonly ColumnRecipe['kind'][] = ['log', 'power', 'interaction', 'rescale'];

/**
 * What makes each recipe the named variables are built from, however indirectly, names and notes aside: a built term's
 * by its id, a loaded column's (5.1) by its name in the file.
 */
export function recipesRead(dataset: Dataset, names: string[]): Record<string, unknown> {
  const read: Record<string, unknown> = {};
  const loaded = new Map(dataset.meta.columns.map((c) => [c.name, c.recipe]));
  const visitColumn = (column: string) => {
    const [recipe, key] = [loaded.get(column), JSON.stringify({ column })];
    if (!recipe || !READ.includes(recipe.kind) || key in read) return;
    read[key] = recipe;
    recipe.inputs.forEach(visitColumn);
  };
  const visit = (name: string) => {
    const recipe = recipeOf(dataset, name);
    if (!recipe) {
      const ref = refOf(name, dataset.meta.columns, dataset.clean, dataset.terms);
      if (ref && 'column' in ref) visitColumn(ref.column);
      return;
    }
    if (recipe.id in read) return;
    read[recipe.id] = meaning(dataset, recipe);
    recipe.inputs.forEach(visit);
  };
  names.forEach(visit);
  return read;
}

/**
 * What differs between the run on screen and the model as it now stands (5.5). equation: its outcome and terms, as a
 * set under today's names, its estimator, the rows it leaves out, or SE type; data: a name the run reads (its outcome, a
 * term, an instrument, its cluster or unit column) called otherwise now, the enabled Clean blocks that work on rows, in
 * order, each column named as loaded, what makes a recipe the run's outcome or terms are built from, a loaded column's
 * too, against the run's own, or a unit, its own or its SEs', other than the one declared now (P2.2). A Rename of another
 * column, a disabled block, a block's id or a recipe's note changes nothing the run reads.
 */
export function changedSince(project: Project, dataset: Dataset, run: Run, spec: ModelSpec): { equation: boolean; data: boolean } {
  const now = specNow(project, dataset, run);
  // The unit is the dataset's, so a model that only follows its new declaration has the same equation.
  const follows = (same: ModelSpec) => ({ equation: snapshotsSince(project, dataset, run, same).equation, data: true });
  if (unitChanged(project, dataset, run)) return follows(underUnit(spec, now));
  // A pooled model follows it in its SEs alone.
  if (followsUnit(project, dataset, run)) return follows(sameValue(draftOf(spec).se, seStart(dataset)) ? { ...spec, ...draftOf(now).se } : spec);
  return snapshotsSince(project, dataset, run, spec);
}

/** changedSince whatever panel is declared now, since a declaration never changes which model a run is (P2.2). */
export function snapshotsSince(project: Project, dataset: Dataset, run: Run, spec: ModelSpec): { equation: boolean; data: boolean } {
  const clean = project.pipelines[run.pipelineHash];
  const recipes = project.recipes[run.recipeHash];
  const now = specNow(project, dataset, run);
  const then = frameOf(project, dataset, run);
  return {
    equation: !sameSpec(spec, now),
    data:
      !clean ||
      !recipes ||
      !sameValue(now, run.spec) ||
      !sameValue(rowsWork(then), rowsWork(dataset)) ||
      !sameValue(recipesRead(then, specVariables(run.spec)), recipesRead(dataset, specVariables(now))),
  };
}

/** Whether names, as then calls them, still read the same data now: the same rows and what makes each recipe. A new name changes nothing. */
export function readsTheSame(then: Dataset, now: Dataset, names: string[]): boolean {
  const today = names.map((name) => {
    const ref = refOf(name, then.meta.columns, then.clean, then.terms);
    return (ref && variableName(ref, now.clean, now.terms)) ?? name;
  });
  return sameValue(rowsWork(then), rowsWork(now)) && sameValue(recipesRead(then, names), recipesRead(now, today));
}

/**
 * Whether two runs have one equation, their SE types aside, by 5.10's identity: the same estimand, estimator, outcome,
 * terms as a set and rows left out, on data that hasn't changed from seen's to run's as 5.5 compares it. A cluster column
 * can still cost one of them rows (rule 10). false when a snapshot, the estimand or its dataset is missing.
 */
export function sameEquation(project: Project, seen: Run, run: Run): boolean {
  const thread = project.threads.find((t) => t.id === run.threadId);
  const dataset = project.datasets.find((d) => d.meta.hash === thread?.dataset);
  if (seen.threadId !== run.threadId || !dataset || !project.pipelines[run.pipelineHash] || !project.recipes[run.recipeHash]) return false;
  const since = snapshotsSince(project, frameOf(project, dataset, run), seen, { ...run.spec, ...draftOf(seen.spec).se });
  return !since.equation && !since.data;
}

const clusterColumn = (spec: ModelSpec) => (spec.se === 'cluster' ? spec.clusterBy : null);

/** Whether run is seen's model, the SE type aside: one equation, and one cluster column, since clustering drops the rows missing it (rule 10). */
export const sameModel = (project: Project, seen: Run, run: Run): boolean => clusterColumn(seen.spec) === clusterColumn(run.spec) && sameEquation(project, seen, run);

/** The runs by equation, each group where its first run stands (5.10); compared both ways, since a cluster column renamed between two runs makes one way miss. */
export function byEquation<T extends { run: Run }>(project: Project, runs: T[]): T[][] {
  const groups: [T, ...T[]][] = [];
  for (const item of runs) {
    const group = groups.find(([{ run }]) => sameEquation(project, run, item.run) || sameEquation(project, item.run, run));
    if (group) group.push(item);
    else groups.push([item]);
  }
  return groups;
}

/**
 * Run identity on the data as it stands (5.10): the estimand's run whose data hasn't changed since (5.5), with the
 * same terms, estimator, SE type and rows left out, so estimating after a Rename of a column it doesn't read reopens it.
 */
export function findRunNow(project: Project, dataset: Dataset, threadId: string, spec: ModelSpec): Run | undefined {
  return project.runs.find((r) => {
    if (r.threadId !== threadId) return false;
    const since = snapshotsSince(project, dataset, r, spec);
    return !since.equation && !since.data;
  });
}
