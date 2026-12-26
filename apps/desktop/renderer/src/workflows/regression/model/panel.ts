// What Model needs of a dataset declared as a panel (P2.2): its periods, whether the variable of interest can change
// within a unit, and its period dummies as one set, whether the file holds them, the builder made them, or both.
import type { Cell, Dataset, TermRecipe } from '@ceteris/contracts';
import { columnRecipes, panelNow, readAs } from '@ceteris/project';
import { useRequest } from '../../../shell/datasets/requests';
import { byValue, variablesOf } from './terms/recipes';

/** periods: in order, over the cleaned data, empty until the engine has said or without a time column. */
export function usePanelFacts(dataset: Dataset, focus: string): { periods: Cell[]; focusNeverChanges: boolean } {
  const panel = panelNow(dataset);
  const { hash } = dataset.meta;
  const frame = useRequest('applyPipeline', panel && { ...readAs(dataset.meta), clean: dataset.clean, terms: dataset.terms }).data;
  const variable = variablesOf(dataset).find((v) => v.name === focus);
  const kind = variable?.kind === 'built' ? (variable.dummy ? 'binary' : 'numeric') : (variable?.kind ?? 'numeric');
  const summary = useRequest(
    'summarize',
    panel &&
      frame && {
        key: { dataset: hash, pipeline: frame.pipelineHash, recipes: frame.recipeHash },
        columns: [{ name: focus, kind }, ...(panel.time === null ? [] : [{ name: panel.time, kind: 'categorical' as const }])],
        correlate: [],
        scatter: [],
        unit: panel.unit,
      },
  ).data;
  const [own, time] = summary?.columns ?? [];
  return { periods: time?.kind === 'categorical' ? time.frequencies.map((f) => f.value).sort(byValue) : [], focusNeverChanges: own?.unitConstant ?? false };
}

/** The period dummies as one set, in period order: the first period is the base. recipe: the one the builder made last, if any. */
export type PeriodSet = { name: string; recipe: string | null; dummies: { value: Cell; name: string; inFile: boolean }[] };

const same = (a: Cell | undefined, b: Cell | undefined) => a !== undefined && b !== undefined && String(a) === String(b);

/**
 * Null without a time column or while no period has a dummy. A period takes the file's dummy, else the one made last.
 * time: the one declared now, or the one a run records.
 */
export function periodSet(dataset: Dataset, periods: Cell[], time = panelNow(dataset)?.time): PeriodSet | null {
  if (!time) return null;
  const inFile = Object.entries(columnRecipes(dataset.meta.columns, dataset.clean)).flatMap(([name, recipe]) =>
    recipe.kind === 'dummies' && recipe.inputs.length === 1 && recipe.inputs[0] === time ? recipe.params.values.map((value) => ({ value, name, inFile: true })) : [],
  );
  const recipes = dataset.terms.filter((r: TermRecipe) => r.kind === 'dummies').filter((r) => r.inputs.length === 1 && r.inputs[0] === time).reverse();
  const [recipe] = recipes;
  const made = recipes.flatMap((r) => r.params.dummies).flatMap(({ name, values }) => values.slice(0, 1).map((value) => ({ value, name, inFile: false })));
  const all = [...inFile, ...made];
  const base = recipe?.params.base[0] ?? periods[0];
  // Until the periods are known, every dummy counts; then the base's own dummy and those of periods Clean dropped are no part.
  const dummies = periods.length === 0 ? all : periods.filter((period) => !same(period, base)).flatMap((period) => all.find((d) => same(d.value, period)) ?? []);
  const [first, ...rest] = dummies;
  // A lone dummy goes by its own name: the set's is often the time column's, which is in the tray too.
  return first ? { name: rest.length === 0 ? first.name : (recipe?.name ?? time), recipe: recipe?.id ?? null, dummies } : null;
}
