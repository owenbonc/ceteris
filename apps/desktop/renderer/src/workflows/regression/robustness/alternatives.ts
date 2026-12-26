// The rows the app fills in under the locked model (5.8), each the locked model with one choice changed. The standard
// rows: the other SE types, cluster-robust by a declared panel's unit or the grouping column the random sampling card names, and
// without the influential points the engine names; on a panel, the other estimators, and for a fixed or random effects
// model its other SEs and those alone (P2.2); for a 2SLS model, its other SE types and OLS on the same equation (P2.3).
// Then, the user's own choice, without each control marked debatable in the Bad controls card.
import type { CoefView, Dataset, Estimator, FixedEffectsTerms, FrameKey, ModelSpec, Panel, PanelShape, Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { builtFrom, datasetColumns, frameOf, panelNow, panelOf, sameSpec, sameValue, termNames, unitOf, variableName } from '@ceteris/project';
import { formatCount } from '../../../ui/format';
import { debatableControls, groupingColumn } from '../check/answers';
import { listed } from '../shared/hypothesis';

export type Alternative = { spec: ModelSpec; standard: boolean };

const SE_TYPES = ['classical', 'HC0', 'HC1', 'HC2', 'HC3'] as const;
const IV_SE_TYPES = ['classical', 'HC1'] as const;

type Inputs = {
  main: ModelSpec;
  /** HC3's column already sits beside the main model (rule 10). */
  hc3Shown: boolean;
  /** The declared panel's unit, which answers the grouping question (P2.2), or the column the card names. */
  grouping: string | null;
  /** The rows the engine's diagnose names as influential. */
  influential: number[];
  /** Each debatable control's terms in the model's frame: a control with its powers and logs, or a set of dummies. */
  debatable: string[][];
  /** The variable of interest and every term built from it. */
  focusTerms: Set<string>;
  /** The terms built from a term, the term included. */
  builtFrom: (term: string) => Set<string>;
  /** askPanel's answer. */
  panel?: PanelAnswer;
};

/** A debatable control's terms in the run's frame: the variable, or every dummy of a set. */
function controlTerms(ref: VariableRef, clean: Dataset['clean'], recipes: Dataset['terms']): string[] {
  const name = variableName(ref, clean, recipes);
  if (name !== null) return [name];
  const recipe = 'term' in ref ? recipes.find((r) => r.id === ref.term) : undefined;
  return recipe ? termNames(recipe) : [];
}

/** What the rows under the locked model are made from; focus: its variable of interest, whose shown coefficient is coef. */
export function rowInputs(project: Project, thread: Thread, dataset: Dataset, locked: Run, focus: string, coef: Extract<CoefView, { state: 'shown' }> | null): Omit<Inputs, 'influential' | 'panel'> {
  const frame = frameOf(project, dataset, locked);
  const { clean, terms: recipes } = frame;
  const built = datasetColumns(dataset, clean);
  const { kind } = locked.spec.estimator;
  return {
    main: locked.spec,
    hc3Shown: coef?.hc3 !== undefined,
    grouping: panelNow(frame)?.unit ?? groupingColumn(thread.cards, kind, clean),
    debatable: debatableControls(thread.cards, kind).map((ref) => controlTerms(ref, clean, recipes)),
    focusTerms: builtFrom(focus, recipes, built),
    builtFrom: (term) => builtFrom(term, recipes, built),
  };
}

/** Whether the app would still fill the row in: its grouping column may have been cleared since, its control unmarked (5.8). */
const stillAsked = (inputs: Omit<Inputs, 'influential'>, spec: ModelSpec): boolean =>
  automaticRows({ ...inputs, influential: spec.excludeRows ?? [] }, []).some((row) => sameValue(row.spec, spec));

/** The refused rows to name: those still asked for that haven't been added since. */
export const stillRefused = <R extends { spec: ModelSpec }>(inputs: Omit<Inputs, 'influential'>, refusals: R[], added: ModelSpec[]): R[] =>
  refusals.filter(({ spec }) => stillAsked(inputs, spec) && !added.some((row) => sameSpec(row, spec)));

/**
 * What the estimator rows need of the panel, in the model's frame. fixedTerms: what the equation's fixed effects model
 * can't hold, or the engine's reason when neither panel estimator can use these units or this outcome. repeats: the rows
 * that repeat a unit and period, while which neither estimates.
 */
export type PanelAnswer = { unit: string; fixedTerms: FixedEffectsTerms | { refused: string }; repeats: number };

type Engine = {
  request(type: 'panelShape', payload: { key: FrameKey; panel: Panel }): Promise<PanelShape>;
  request(type: 'fixedEffectsTerms', payload: { key: FrameKey; spec: ModelSpec; time: string | null }): Promise<FixedEffectsTerms>;
};

/** declared: the dataset's panel in the model's frame, which key names; undefined for an OLS model without one, and for 2SLS, which has no fixed or random effects row. */
export async function askPanel(engine: Engine, key: FrameKey, main: ModelSpec, declared: Panel | null): Promise<PanelAnswer | undefined> {
  const panel = panelOf({ panel: declared, clean: [] }, main);
  if (!panel || main.estimator.kind === '2sls') return undefined;
  const { unit, time } = panel;
  const spec: ModelSpec = { outcome: main.outcome, regressors: main.regressors, estimator: { kind: 'fe', unit }, se: 'cluster', clusterBy: unit };
  const refused = (error: unknown) => {
    if (error instanceof EngineError && error.failure.kind === 'bad-request') return { refused: error.message };
    throw error;
  };
  const [{ periods }, fixedTerms] = await Promise.all([engine.request('panelShape', { key, panel }), engine.request('fixedEffectsTerms', { key, spec, time }).catch(refused)]);
  return { unit, fixedTerms, repeats: periods?.repeats.count ?? 0 };
}

/**
 * A standard row that can't exist, and why. refused: the engine's reason, as when every unit has one row. For fixed
 * effects, focus-never-changes and focus-held: the variable of interest, or a term built from it, never changes within a
 * unit, or the period dummies already hold it. collinear: the sets the unit effects make collinear, where which term to
 * leave out is the user's choice.
 */
export type LeftOutRow =
  | { estimator: 'fe' | 're'; why: 'repeated-periods'; rows: number }
  | { estimator: 'fe' | 're'; why: 'refused'; reason: string }
  | { estimator: 'fe'; why: 'focus-never-changes' | 'focus-held'; terms: string[] }
  | { estimator: 'fe'; why: 'collinear'; sets: string[][] };

/** The rows to fill in, those already rows (taken) left out. */
export function automaticRows(inputs: Inputs, taken: ModelSpec[]): Alternative[] {
  return [...standardRows(inputs), ...debatableRows(inputs)].filter((row) => !taken.some((spec) => sameValue(spec, row.spec)));
}

function standardRows(inputs: Inputs): Alternative[] {
  const { main, hc3Shown, grouping, influential } = inputs;
  const estimators = estimatorRows(inputs).rows;
  const unit = unitOf(main);
  if (unit !== null) return [...otherSes(main, unit), ...estimators].map((spec) => ({ spec, standard: true }));
  const { outcome, regressors, estimator, excludeRows: excluded } = main;
  const base = { outcome, regressors, estimator, ...(excluded && { excludeRows: excluded }) };
  const iv = estimator.kind === '2sls';
  const types: ModelSpec[] = (iv ? IV_SE_TYPES : SE_TYPES).filter((se) => se !== main.se && !(se === 'HC3' && hc3Shown)).map((se) => ({ ...base, se }));
  if (grouping !== null && !(main.se === 'cluster' && main.clusterBy === grouping)) types.push({ ...base, se: 'cluster', clusterBy: grouping });
  const excludeRows = [...new Set([...(main.excludeRows ?? []), ...influential])].sort((a, b) => a - b);
  const points = influential.length > 0 ? [{ ...main, excludeRows }] : [];
  const ols: ModelSpec[] = iv ? [{ ...main, estimator: { kind: 'ols' } }] : [];
  return [...types, ...points, ...ols, ...estimators].map((spec) => ({ spec, standard: true }));
}

/** Classical SEs and SEs clustered by unit, without the panel model's own. */
function otherSes(main: ModelSpec, unit: string): ModelSpec[] {
  const { outcome, regressors, estimator } = main;
  const base = { outcome, regressors, estimator };
  const byUnit = main.se === 'cluster' && main.clusterBy === unit;
  return [...(main.se === 'classical' ? [] : [{ ...base, se: 'classical' as const }]), ...(byUnit ? [] : [{ ...base, se: 'cluster' as const, clusterBy: unit }])];
}

/** The locked equation under each other estimator, clustered by unit (P2.2), and those that can't be, with why. */
function estimatorRows({ main, panel, focusTerms }: Pick<Inputs, 'main' | 'panel' | 'focusTerms'>): { rows: ModelSpec[]; leftOut: LeftOutRow[] } {
  const unit = unitOf(main) ?? panel?.unit;
  if (unit === undefined || main.estimator.kind === '2sls') return { rows: [], leftOut: [] };
  const rows: ModelSpec[] = [];
  const leftOut: LeftOutRow[] = [];
  const fixedTerms = panel?.fixedTerms;
  const under = (estimator: Estimator, regressors = main.regressors) => {
    rows.push({ outcome: main.outcome, regressors, estimator, se: 'cluster', clusterBy: unit });
  };
  for (const kind of ['fe', 're'] as const) {
    if (kind === main.estimator.kind) continue;
    if (panel && panel.repeats > 0) leftOut.push({ estimator: kind, why: 'repeated-periods', rows: panel.repeats });
    else if (fixedTerms && 'refused' in fixedTerms) leftOut.push({ estimator: kind, why: 'refused', reason: fixedTerms.refused });
    else if (kind === 're' || !fixedTerms) under({ kind, unit });
    else {
      const held = withoutUnheld(main.regressors, fixedTerms, focusTerms);
      if ('why' in held) leftOut.push(held);
      else under({ kind, unit }, held.regressors);
    }
  }
  if (main.estimator.kind !== 'ols') under({ kind: 'ols' });
  return { rows, leftOut };
}

/** The regressors a fixed effects row keeps, or why it can't exist. */
function withoutUnheld(regressors: string[], { neverChange, collinear }: FixedEffectsTerms, focusTerms: Set<string>): { regressors: string[] } | LeftOutRow {
  const never = neverChange.filter((term) => focusTerms.has(term));
  if (never.length > 0) return { estimator: 'fe', why: 'focus-never-changes', terms: never };
  const sets = collinear.filter((set) => set.leaveOut === null).map((set) => set.terms);
  if (sets.length > 0) return { estimator: 'fe', why: 'collinear', sets };
  const heldByPeriods = collinear.flatMap((set) => set.leaveOut ?? []);
  const held = heldByPeriods.filter((term) => focusTerms.has(term));
  if (held.length > 0) return { estimator: 'fe', why: 'focus-held', terms: held };
  const gone = new Set([...neverChange, ...heldByPeriods]);
  return { regressors: regressors.filter((term) => !gone.has(term)) };
}

/** The estimator rows P2.2 asks for that can't be filled in, each with its reason (P2-10). */
export const rowsLeftOut = (inputs: Pick<Inputs, 'main' | 'panel' | 'focusTerms'>): LeftOutRow[] => estimatorRows(inputs).leftOut;

const ROWS_OF = { fe: 'fixed effects', re: 'random effects' };

/** Those rows as the lines under the table; the two estimators share one when they share a reason. */
export function leftOutLines(rows: LeftOutRow[], { unit, time }: Panel): string[] {
  const why = (row: LeftOutRow): string => {
    switch (row.why) {
      case 'repeated-periods':
        return `${row.rows === 1 ? '1 row repeats' : `${formatCount(row.rows)} rows repeat`} a pair of ${unit} and ${time ?? 'period'}, which neither estimator can use.`;
      case 'refused':
        return row.reason;
      case 'focus-never-changes':
        return `${listed(row.terms)} never ${row.terms.length === 1 ? 'changes' : 'change'} within ${unit}, so fixed effects can’t estimate ${row.terms.length === 1 ? 'it' : 'them'}.`;
      case 'focus-held':
        return `the period dummies already hold ${listed(row.terms)} once each ${unit} has its own effect, so fixed effects can’t estimate ${row.terms.length === 1 ? 'it' : 'them'}.`;
      case 'collinear':
        return `once each ${unit} has its own effect, ${row.sets.map(listed).join('; and ')} are collinear, and which to leave out is your choice.`;
    }
  };
  const byReason = new Map<string, string[]>();
  for (const row of rows) byReason.set(why(row), [...(byReason.get(why(row)) ?? []), ROWS_OF[row.estimator]]);
  return [...byReason].map(([reason, names]) => `No ${names.join(' or ')} row: ${reason}`);
}

/** What stands in the estimator rows' place while askPanel has no answer, before the reason. */
export const panelUnread = 'Couldn’t read what the panel allows, so the rows under other panel estimators are missing.';

/**
 * The terms a row without the control leaves out: the control and the terms built from it (tenure takes tenursq). null
 * when a term built from the variable of interest uses it (educ × exper keeps exper), since leaving it out would change
 * the estimand, when it holds a 2SLS model's endogenous regressor, or when the model doesn't have it.
 */
export function leftOut({ main, focusTerms, builtFrom }: Pick<Inputs, 'main' | 'focusTerms' | 'builtFrom'>, control: string[]): string[] | null {
  const gone = main.regressors.filter((term) => control.some((name) => builtFrom(name).has(term)));
  const kept = main.estimator.kind === '2sls' ? new Set([...focusTerms, main.estimator.endogenous]) : focusTerms;
  return gone.length === 0 || gone.some((term) => kept.has(term)) ? null : gone;
}

function debatableRows(inputs: Inputs): Alternative[] {
  const { main } = inputs;
  return inputs.debatable.flatMap((control) => {
    const gone = leftOut(inputs, control);
    return gone ? [{ spec: { ...main, regressors: main.regressors.filter((term) => !gone.includes(term)) }, standard: false }] : [];
  });
}
