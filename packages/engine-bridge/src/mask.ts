// Rule 5's withholding, as pure functions from full results to the views the UI receives.
import type { CoefView, FitView, HelperRequest, HelperView, Project, Run, RunView, TermRecipe, TestRequest, TestView, Visibility } from '@ceteris/contracts';
import type { EstimateResult, HelperResult, NoSe, TestResult } from '@ceteris/contracts/engine';
import { sameModel } from '@ceteris/project';

export function visibility(project: Project, run: Run, revealed: Iterable<Run>): Visibility {
  let estimate = false;
  for (const seen of revealed) {
    if (seen.id === run.id) return 'revealed';
    estimate ||= sameModel(project, seen, run);
  }
  return estimate ? 'estimate' : 'hidden';
}

/** All a column may show before the lock: its standard error, or why the data can't give it. */
const seOnly = (column: { se: number } | NoSe) => ('unavailable' in column ? { unavailable: column.unavailable } : { se: column.se });

/** The rows each variable costs, a set of dummies' once under the columns it was built from: the same rows lack them all (5.2). */
function rowsLost(lost: EstimateResult['rowsLost'], recipes: TermRecipe[]): RunView['rowsLost'] {
  const builtOf = new Map(recipes.flatMap((r) => (r.kind === 'dummies' ? r.params.dummies.map((d) => [d.name, r.inputs.join(' or ')] as const) : [])));
  return Object.fromEntries(Object.entries(lost).map(([name, rows]) => [builtOf.get(name) ?? name, rows]));
}

/** recipes: the built terms in the run's snapshot. */
export function runView(run: Run, state: Visibility, result: EstimateResult, hidden: Set<string>, recipes: TermRecipe[]): RunView {
  const coefs = result.coefs.map((coef): CoefView => {
    if (state === 'revealed' || !hidden.has(coef.term)) return { state: 'shown', ...coef };
    const errors = { term: coef.term, ...seOnly(coef), classicalSe: coef.classicalSe, ...(coef.hc3 && { hc3: seOnly(coef.hc3) }) };
    return state === 'estimate' ? { state: 'estimate', ...errors, estimate: coef.estimate } : { state: 'hidden', ...errors };
  });
  const { r2, adjR2, f, panel, firstStage, reducedForm } = result;
  const numbers = { r2, adjR2, ...(panel && { panel: { r2: panel.r2, unitShare: panel.unitShare } }) };
  const fit: FitView = state === 'revealed' ? { state: 'shown', ...numbers, f } : state === 'estimate' ? { state: 'estimate', ...numbers } : { state: 'hidden' };
  return {
    runId: run.id,
    visibility: state,
    estimator: result.estimator,
    n: result.n,
    df: result.df,
    rowsLost: rowsLost(result.rowsLost, recipes),
    binary: result.binary,
    ...(result.gap && { gap: result.gap }),
    seType: result.seType,
    ...(result.clusterBy !== undefined && { clusterBy: result.clusterBy }),
    ...(result.clusters !== undefined && { clusters: result.clusters }),
    mde: result.mde,
    coefs,
    fit,
    ...(panel && { panel: { units: panel.units, rowsPerUnit: panel.rowsPerUnit, belowMost: panel.belowMost, singletons: panel.singletons, absorbed: panel.absorbed } }),
    ...(firstStage && { firstStage }),
    // With one instrument the estimate is the reduced form over the first stage, so even its shown terms wait.
    ...(state === 'revealed' && reducedForm && { reducedForm }),
  };
}

/** The terms a test is about, read from the request rather than trusted from the engine's answer. */
export function testTerms(run: Run, test: TestRequest): string[] {
  switch (test.kind) {
    case 'reset':
    case 'breuschPagan':
    case 'white':
    case 'jarqueBera':
    case 'hausman':
    case 'overid':
    case 'endogeneity':
      // Rule 5 shows the last three before the look: their statistics have no sign and name no coefficient.
      return [];
    case 'joint':
      return test.terms;
    case 'linear':
      return test.combination.map((c) => c.term);
    case 'restrictions':
      return test.restrictions.flatMap((r) => r.combination.map((c) => c.term));
    case 'nested': {
      // The terms one run has and the other lacks, so the test is withheld whichever of the two it is asked on.
      const { regressors } = run.spec;
      const against = test.against.spec.regressors;
      return [...regressors.filter((term) => !against.includes(term)), ...against.filter((term) => !regressors.includes(term))];
    }
    default: {
      const exhaustive: never = test;
      return exhaustive;
    }
  }
}

/** The terms a helper's numbers rest on, of the run's regressors. */
export function helperTerms(helper: HelperRequest, regressors: string[]): string[] {
  switch (helper.kind) {
    case 'logs':
    case 'gap':
      return [helper.term];
    case 'quadratic':
      return [helper.term, helper.square];
    case 'interaction':
      return [helper.term, helper.by, helper.interaction];
    case 'average':
      // It weighs every term built from its own, which the engine reads off the recipes: any of them can be hidden.
      return regressors;
    default: {
      const exhaustive: never = helper;
      return exhaustive;
    }
  }
}

/** Whether rule 5 keeps back everything about these terms, a refusal's reason included. */
export const withholds = (terms: string[], state: Visibility, hidden: Set<string>) => state !== 'revealed' && terms.some((term) => hidden.has(term));

export function testView(terms: string[], state: Visibility, result: TestResult, hidden: Set<string>): TestView {
  if (withholds(terms, state, hidden)) return { state: 'withheld', test: result.test, terms };
  return { state: 'shown', ...result, ...('unavailable' in result && { terms }) };
}

export function helperView(terms: string[], state: Visibility, result: HelperResult, hidden: Set<string>): HelperView {
  if (withholds(terms, state, hidden)) return { state: 'withheld', kind: result.kind, terms };
  return { state: 'shown', ...result };
}
