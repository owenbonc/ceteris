// Rule 5's withholding, as pure functions from full results to the views the UI receives.
import type { CoefView, FitView, HelperRequest, HelperView, Run, RunView, TermRecipe, TestRequest, TestView, Visibility } from '@ceteris/contracts';
import type { EstimateResult, HelperResult, TestResult } from '@ceteris/contracts/engine';

const outputs = (recipe: TermRecipe): string[] => (recipe.kind === 'dummies' ? recipe.params.dummies.map((d) => d.name) : [recipe.name]);

/**
 * The focus and every term built from it, however indirectly: powers, logs, rescales, interactions, dummies. A focus
 * that names a set of dummies hides each dummy in it.
 */
export function builtFrom(focus: string, recipes: TermRecipe[]): Set<string> {
  const hidden = new Set([focus]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const recipe of recipes) {
      if (hidden.has(recipe.name) || recipe.inputs.some((input) => hidden.has(input))) {
        for (const name of outputs(recipe)) {
          if (!hidden.has(name)) {
            hidden.add(name);
            grew = true;
          }
        }
      }
    }
  }
  return hidden;
}

const sorted = (values: readonly number[] | readonly string[] | undefined) => JSON.stringify([...(values ?? [])].sort());

/** Same estimand, data, terms and sample: only the SE type can differ. */
function sameModel(a: Run, b: Run): boolean {
  return (
    a.threadId === b.threadId &&
    a.pipelineHash === b.pipelineHash &&
    a.recipeHash === b.recipeHash &&
    a.spec.outcome === b.spec.outcome &&
    sorted(a.spec.regressors) === sorted(b.spec.regressors) &&
    sorted(a.spec.excludeRows) === sorted(b.spec.excludeRows)
  );
}

export function visibility(run: Run, revealed: Iterable<Run>): Visibility {
  let estimate = false;
  for (const seen of revealed) {
    if (seen.id === run.id) return 'revealed';
    estimate ||= sameModel(seen, run);
  }
  return estimate ? 'estimate' : 'hidden';
}

export function runView(run: Run, state: Visibility, result: EstimateResult, hidden: Set<string>): RunView {
  const coefs = result.coefs.map((coef): CoefView => {
    if (state === 'revealed' || !hidden.has(coef.term)) return { state: 'shown', ...coef };
    const errors = { term: coef.term, se: coef.se, classicalSe: coef.classicalSe, ...(coef.hc3 && { hc3: { se: coef.hc3.se } }) };
    return state === 'estimate' ? { state: 'estimate', ...errors, estimate: coef.estimate } : { state: 'hidden', ...errors };
  });
  const fit: FitView =
    state === 'revealed'
      ? { state: 'shown', r2: result.r2, adjR2: result.adjR2, f: result.f }
      : state === 'estimate'
        ? { state: 'estimate', r2: result.r2, adjR2: result.adjR2 }
        : { state: 'hidden' };
  return {
    runId: run.id,
    visibility: state,
    n: result.n,
    df: result.df,
    rowsLost: result.rowsLost,
    seType: result.seType,
    ...(result.clusterBy !== undefined && { clusterBy: result.clusterBy }),
    mde: result.mde,
    coefs,
    fit,
  };
}

/** The terms a test is about, read from the request rather than trusted from the engine's answer. */
export function testTerms(run: Run, test: TestRequest): string[] {
  switch (test.kind) {
    case 'reset':
    case 'breuschPagan':
    case 'white':
    case 'jarqueBera':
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

export function helperTerms(helper: HelperRequest): string[] {
  switch (helper.kind) {
    case 'logs':
      return [helper.term];
    case 'quadratic':
      return [helper.term, helper.square];
    case 'interaction':
      return [helper.term, helper.by, helper.interaction];
    default: {
      const exhaustive: never = helper;
      return exhaustive;
    }
  }
}

const involves = (terms: string[], hidden: Set<string>) => terms.some((term) => hidden.has(term));

export function testView(terms: string[], state: Visibility, result: TestResult, hidden: Set<string>): TestView {
  if (state === 'revealed' || !involves(terms, hidden)) return { state: 'shown', ...result };
  return { state: 'withheld', test: result.test, terms };
}

export function helperView(terms: string[], state: Visibility, result: HelperResult, hidden: Set<string>): HelperView {
  if (state === 'revealed' || !involves(terms, hidden)) return { state: 'shown', ...result };
  return { state: 'withheld', kind: result.kind, terms };
}
