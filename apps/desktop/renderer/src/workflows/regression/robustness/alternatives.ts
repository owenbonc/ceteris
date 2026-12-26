// The rows the app fills in under the locked model (5.8), each the locked model with one choice changed. The standard
// rows: the other SE types, cluster-robust once the MLR.2 card names a grouping column, and without the influential
// points the engine names. Then, the user's own choice, without each control marked debatable in the Bad controls card.
import type { Dataset, ModelSpec, Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { builtFrom, datasetColumns, frameOf, sameValue, termNames, variableName } from '@ceteris/project';
import { debatableControls, groupingColumn } from '../check';
import type { ShownCoef } from '../shared';

export type Alternative = { spec: ModelSpec; standard: boolean };

const SE_TYPES = ['classical', 'HC0', 'HC1', 'HC2', 'HC3'] as const;

type Inputs = {
  main: ModelSpec;
  /** HC3's column already sits beside the main model (rule 10). */
  hc3Shown: boolean;
  grouping: string | null;
  /** The rows the engine's diagnose names as influential. */
  influential: number[];
  /** Each debatable control's terms in the model's frame: a control with its powers and logs, or a set of dummies. */
  debatable: string[][];
  /** The variable of interest and every term built from it. */
  focusTerms: Set<string>;
  /** The terms built from a term, the term included. */
  builtFrom: (term: string) => Set<string>;
};

/** A debatable control's terms in the run's frame: the variable, or every dummy of a set. */
function controlTerms(ref: VariableRef, clean: Dataset['clean'], recipes: Dataset['terms']): string[] {
  const name = variableName(ref, clean, recipes);
  if (name !== null) return [name];
  const recipe = 'term' in ref ? recipes.find((r) => r.id === ref.term) : undefined;
  return recipe ? termNames(recipe) : [];
}

/** What the rows under the locked model are made from; focus: its variable of interest, whose shown coefficient is coef. */
export function rowInputs(project: Project, thread: Thread, dataset: Dataset, locked: Run, focus: string, coef: ShownCoef | null): Omit<Inputs, 'influential'> {
  const { clean, terms: recipes } = frameOf(project, dataset, locked);
  const built = datasetColumns(dataset, clean);
  return {
    main: locked.spec,
    hc3Shown: coef?.hc3 !== undefined,
    grouping: groupingColumn(thread.cards, clean),
    debatable: debatableControls(thread.cards).map((ref) => controlTerms(ref, clean, recipes)),
    focusTerms: builtFrom(focus, recipes, built),
    builtFrom: (term) => builtFrom(term, recipes, built),
  };
}

/** Whether the app would still fill the row in: its grouping column may have been cleared since, its control unmarked (5.8). */
export const stillAsked = (inputs: Omit<Inputs, 'influential'>, spec: ModelSpec): boolean =>
  automaticRows({ ...inputs, influential: spec.excludeRows ?? [] }, []).some((row) => sameValue(row.spec, spec));

/** The rows to fill in, those already rows (taken) left out. */
export function automaticRows(inputs: Inputs, taken: ModelSpec[]): Alternative[] {
  return [...standardRows(inputs), ...debatableRows(inputs)].filter((row) => !taken.some((spec) => sameValue(spec, row.spec)));
}

function standardRows({ main, hc3Shown, grouping, influential }: Inputs): Alternative[] {
  const { outcome, regressors, excludeRows: excluded } = main;
  const base = { outcome, regressors, ...(excluded && { excludeRows: excluded }) };
  const types: ModelSpec[] = SE_TYPES.filter((se) => se !== main.se && !(se === 'HC3' && hc3Shown)).map((se) => ({ ...base, se }));
  if (grouping !== null && !(main.se === 'cluster' && main.clusterBy === grouping)) types.push({ ...base, se: 'cluster', clusterBy: grouping });
  const excludeRows = [...new Set([...(main.excludeRows ?? []), ...influential])].sort((a, b) => a - b);
  const points = influential.length > 0 ? [{ ...main, excludeRows }] : [];
  return [...types, ...points].map((spec) => ({ spec, standard: true }));
}

/**
 * The terms a row without the control leaves out: the control and the terms built from it (tenure takes tenursq). null
 * when a term built from the variable of interest uses it (educ × exper keeps exper), since leaving it out would change
 * the estimand, or when the model doesn't have it.
 */
export function leftOut({ main, focusTerms, builtFrom }: Pick<Inputs, 'main' | 'focusTerms' | 'builtFrom'>, control: string[]): string[] | null {
  const gone = main.regressors.filter((term) => control.some((name) => builtFrom(name).has(term)));
  return gone.length === 0 || gone.some((term) => focusTerms.has(term)) ? null : gone;
}

function debatableRows(inputs: Inputs): Alternative[] {
  const { main } = inputs;
  return inputs.debatable.flatMap((control) => {
    const gone = leftOut(inputs, control);
    return gone ? [{ spec: { ...main, regressors: main.regressors.filter((term) => !gone.includes(term)) }, standard: false }] : [];
  });
}
