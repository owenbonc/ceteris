// What the project itself says of the rows under a locked model, for Robustness and for the report's list of those the
// app couldn't add (5.8).
import type { Dataset, ModelSpec, Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { builtFrom, datasetColumns, frameOf, panelOf, sameValue, termNames, variableName } from '@ceteris/project';
import { debatableControls, groupingColumn } from '../check';
import type { ShownCoef } from '../shared';
import { automaticRows, type Inputs } from './alternatives';

/** A debatable control's terms in the run's frame: the variable, or every dummy of a set. */
function controlTerms(ref: VariableRef, clean: Dataset['clean'], recipes: Dataset['terms']): string[] {
  const name = variableName(ref, clean, recipes);
  if (name !== null) return [name];
  const recipe = 'term' in ref ? recipes.find((r) => r.id === ref.term) : undefined;
  return recipe ? termNames(recipe) : [];
}

/** What the project itself says of the rows; unit: the panel's that asks for the estimator rows (P2.2), null for a 2SLS model. */
type OwnInputs = Omit<Inputs, 'influential' | 'panel'> & { unit: string | null };

/** What the rows under the locked model are made from; focus: its variable of interest, whose shown coefficient is coef. */
export function rowInputs(project: Project, thread: Thread, dataset: Dataset, locked: Run, focus: string, coef: ShownCoef | null): OwnInputs {
  const frame = frameOf(project, dataset, locked);
  const { clean, terms: recipes } = frame;
  const built = datasetColumns(dataset, clean);
  const { kind } = locked.spec.estimator;
  return {
    main: locked.spec,
    hc3Shown: coef?.hc3 !== undefined,
    grouping: groupingColumn(thread.cards, kind),
    debatable: debatableControls(thread.cards, kind).map((ref) => controlTerms(ref, clean, recipes)),
    focusTerms: builtFrom(focus, recipes, built),
    builtFrom: (term) => builtFrom(term, recipes, built),
    unit: kind === '2sls' ? null : (panelOf(frame, locked.spec)?.unit ?? null),
  };
}

/** Whether the app would still fill the row in: its grouping column may have been cleared since, its control unmarked, its panel removed (5.8). */
export function stillAsked(inputs: OwnInputs, spec: ModelSpec): boolean {
  const { main, unit, grouping } = inputs;
  // Which terms a row under another panel estimator keeps is the engine's to say; that the panel asks for the row isn't.
  if (unit !== null && spec.estimator.kind !== main.estimator.kind) return spec.se === 'cluster' && spec.clusterBy === unit;
  return automaticRows({ ...inputs, grouping: unit ?? grouping, influential: spec.excludeRows ?? [] }, []).some((row) => sameValue(row.spec, spec));
}
