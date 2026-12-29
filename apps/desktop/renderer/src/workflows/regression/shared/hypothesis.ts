// The four kinds of test 5.5 and 5.7 build from plain questions, and how each reads: its question, its null as a
// formula with components, and the request it sends.
import type { SeType, TestRequest } from '@ceteris/contracts';

export type Weighted = { term: string; weight: number };
export type Restriction = { combination: Weighted[]; value: number };
export type TestOf = Extract<TestRequest, { kind: 'joint' | 'linear' | 'restrictions' }>;

/** What the builder asks first, in the user's words. */
export type Ask = 'value' | 'combination' | 'joint' | 'restrictions';

/** test: the test named in full; short: as the builder names it beside the question. */
export const ASKS: { ask: Ask; question: string; test: string; short: string }[] = [
  {
    ask: 'value',
    question: 'Is a coefficient different from a value?',
    test: 't test',
    short: 't',
  },
  {
    ask: 'combination',
    question: 'Are two coefficients equal, or does a combination equal a value?',
    test: 't test on the combination',
    short: 't',
  },
  {
    ask: 'joint',
    question: 'Do several terms matter together?',
    test: 'Wald F test',
    short: 'Wald F',
  },
  {
    ask: 'restrictions',
    question: 'Do several restrictions hold together?',
    test: 'Wald F test',
    short: 'Wald F',
  },
];

export const isRestrictionTest = (test: TestRequest): test is TestOf => test.kind === 'joint' || test.kind === 'linear' || test.kind === 'restrictions';

/** The null as restrictions: each a weighted sum of coefficients equal to a value. */
export function restrictionsOf(test: TestOf): Restriction[] {
  switch (test.kind) {
    case 'joint':
      return test.terms.map((term) => ({
        combination: [{ term, weight: 1 }],
        value: 0,
      }));
    case 'linear':
      return [{ combination: test.combination, value: test.value }];
    case 'restrictions':
      return test.restrictions;
  }
}

export const termsOf = (test: TestOf): string[] => [...new Set(restrictionsOf(test).flatMap((r) => r.combination.map((c) => c.term)))];

export const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`);
const number = (x: number) => String(x).replace('-', '−');

/** Two coefficients equal, as a pair, when the restriction is exactly β_a − β_b = 0. */
function pair({ combination: [a, b, ...rest], value }: Restriction): [string, string] | null {
  if (!a || !b || rest.length > 0 || value !== 0 || a.weight + b.weight !== 0 || Math.abs(a.weight) !== 1) return null;
  return [a.term, b.term];
}

type Diagnostic = Extract<TestRequest['kind'], 'reset' | 'breuschPagan' | 'white' | 'jarqueBera' | 'hausman' | 'overid' | 'endogeneity'>;

export const TEST_NAMES: Record<Diagnostic, string> = { reset: 'RESET', breuschPagan: 'Breusch-Pagan', white: 'White (special form)', jarqueBera: 'Jarque-Bera', hausman: 'The Hausman test', overid: 'The overidentification test', endogeneity: 'The endogeneity test' };

/** Check's diagnostics (5.6): the question, the statistic, the null with its components (5.12) and that null in words. */
const DIAGNOSTICS: Record<Diagnostic, { question: string; stat: string; null: Line; words: string }> = {
  reset: {
    question: 'Is the functional form right? (RESET)',
    stat: 'F',
    null: { kind: 'chain', terms: ['ŷ²', 'ŷ³'], zero: true },
    words: 'Adding the squares and cubes of the fitted values would explain nothing more.',
  },
  breuschPagan: {
    question: 'Is the error variance the same in every row? (Breusch-Pagan)',
    stat: 'LM',
    null: { kind: 'text', text: 'Var(u | x₁, …, xₖ) = Var(u)' },
    words: 'The spread of the errors doesn’t change with the regressors.',
  },
  white: {
    question: 'Is the error variance the same in every row? (White)',
    stat: 'LM',
    null: { kind: 'text', text: 'Var(u | ŷ, ŷ²) = Var(u)' },
    words: 'The spread of the errors doesn’t change with the fitted values.',
  },
  jarqueBera: {
    question: 'Are the errors normal? (Jarque-Bera)',
    stat: 'JB',
    null: { kind: 'text', text: 'skewness of u = 0, kurtosis of u = 3' },
    words: 'The errors are as symmetric and as heavy-tailed as a normal distribution.',
  },
  hausman: {
    question: 'Do the fixed and random effects estimates differ? (Hausman)',
    stat: 'F',
    null: { kind: 'text', text: 'fixed effects β = random effects β' },
    words: 'Fixed and random effects estimate the same slopes.',
  },
  overid: {
    question: 'Do the instruments agree with each other? (overidentification)',
    stat: 'χ²',
    null: { kind: 'text', text: 'Cov(z, u) = 0 for every instrument z' },
    words: 'Every instrument is unrelated to what the model leaves out.',
  },
  endogeneity: {
    question: 'Do OLS and 2SLS differ? (endogeneity)',
    stat: 'F',
    null: { kind: 'text', text: 'OLS β = 2SLS β' },
    words: 'OLS and 2SLS estimate the same slopes.',
  },
};

const isDiagnostic = (test: TestRequest): test is Extract<TestRequest, { kind: Diagnostic }> => test.kind in DIAGNOSTICS;

/** What stands for the textbook Hausman statistic when the engine can't compute it (P2.2). */
export const NO_TEXTBOOK = 'Can’t be computed here: the difference between the two estimates’ variances isn’t positive definite';

/** The name of a test that doesn't depend on the SE type, which its row has in place of one; null for one that does. */
export const freeOfSe = (test: TestRequest): string | null => (test.kind === 'breuschPagan' || test.kind === 'white' || test.kind === 'jarqueBera' ? TEST_NAMES[test.kind] : null);

/** The statistic a test reports: t for a linear test, F for joint, restrictions and nested, the diagnostics' own. */
export const statOf = (test: TestRequest): string => (isDiagnostic(test) ? DIAGNOSTICS[test.kind].stat : test.kind === 'linear' ? 't' : 'F');

/** The plain question a test answers, worded from its request; terms: a nested test's extra terms, from its result. */
export function questionOf(test: TestRequest, terms: string[] = []): string {
  if (isDiagnostic(test)) return DIAGNOSTICS[test.kind].question;
  if (test.kind === 'nested') return `Test the difference: ${terms.length === 1 ? `does ${terms[0] ?? ''} matter?` : `do ${listed(terms)} matter together?`}`;
  if (test.kind === 'joint') return test.terms.length === 1 ? `Does ${test.terms[0] ?? ''} matter?` : `Do ${listed(test.terms)} matter together?`;
  if (test.kind === 'restrictions')
    return test.restrictions.length === 1 ? 'Does this restriction hold?' : `Do these ${String(test.restrictions.length)} restrictions hold together?`;
  const [only, ...more] = test.combination;
  if (only && more.length === 0 && only.weight === 1) return `Is ${only.term} different from ${number(test.value)}?`;
  const equal = pair(test);
  if (equal) return `Are ${equal[0]} and ${equal[1]} equal?`;
  return `Does the combination equal ${number(test.value)}?`;
}

/** One side of a formula: a coefficient with its weight and sign, in the order written. */
export type Part = {
  sign: '' | '+' | '−';
  weight: number | null;
  term: string;
};
/** A formula's line: parts = value, a chain of equal coefficients, β_a = β_b, that ends in "= 0" when zero, or written out. */
export type Line = { kind: 'sum'; parts: Part[]; value: number } | { kind: 'chain'; terms: string[]; zero: boolean } | { kind: 'text'; text: string };

/** Any test's null as formula lines; terms: a nested test's extra terms, from its result. */
export function nullOf(test: TestRequest, terms: string[] = []): Line[] {
  if (isDiagnostic(test)) return [DIAGNOSTICS[test.kind].null];
  if (test.kind === 'nested') return [{ kind: 'chain', terms, zero: true }];
  return formulaOf(test);
}

/** The null in words, the line Detailed shows after each H₀ (5.12); binary: the run's 0/1 regressors, as the engine found them (RunView.binary). */
export function wordsOf(test: TestRequest, binary: ReadonlySet<string>, terms: string[] = []): string {
  if (isDiagnostic(test)) return DIAGNOSTICS[test.kind].words;
  switch (test.kind) {
    case 'nested':
      return `The terms the bigger run adds, ${listed(terms)}, explain nothing once the others are held fixed.`;
    case 'joint':
      return test.terms.length === 1
        ? `${test.terms[0] ?? ''} has no effect once the other terms are held fixed.`
        : `None of ${listed(test.terms)} has an effect once the other terms are held fixed.`;
    case 'restrictions':
      return 'Every one of these restrictions holds at the same time.';
    case 'linear': {
      const [only, ...more] = test.combination;
      if (only && more.length === 0 && only.weight === 1) {
        // A 0/1 term has no "one more" of it: its coefficient is the gap between its two groups (5.7).
        if (binary.has(only.term)) return `The difference between ${only.term} = 1 and ${only.term} = 0 is exactly ${number(test.value)}, other things equal.`;
        return `The effect of one more unit of ${only.term} is exactly ${number(test.value)}.`;
      }
      const equal = pair(test);
      if (equal) return `${equal[0]} and ${equal[1]} have the same effect, each with the others held fixed.`;
      return `This weighted sum of effects equals ${number(test.value)}.`;
    }
  }
}

export function formulaOf(test: TestOf): Line[] {
  if (test.kind === 'joint') return [{ kind: 'chain', terms: test.terms, zero: true }];
  return restrictionsOf(test).map((r) => {
    const equal = pair(r);
    if (equal) return { kind: 'chain', terms: equal, zero: false };
    return {
      kind: 'sum',
      value: r.value,
      parts: r.combination.map(({ term, weight }, i) => ({
        sign: weight < 0 ? '−' : i === 0 ? '' : '+',
        weight: Math.abs(weight) === 1 ? null : Math.abs(weight),
        term,
      })),
    };
  });
}

export const seName = (se: SeType): string => (se === 'cluster' ? 'clustered' : se);

/** The p a conclusion follows: HC3's where the engine sends one, the model's own otherwise (rule 10). */
export const decidingP = (of: { p: number; hc3?: { p: number } }) => of.hc3?.p ?? of.p;

/**
 * Rows by SE type, the model's own first. The engine sends the classical numbers beside every model and HC3's beside
 * every unclustered one in a small-sample estimand, so beside a classical or an HC3 model one of them is the model's
 * own again: it shows once (rule 10).
 */
export const oncePerSe = <T extends { se: string }>(rows: T[]): T[] => rows.filter((row, i) => rows.findIndex((r) => r.se === row.se) === i);

/** Several runs' SE types in the order of one model's: the leading run's own, then HC3, then classical, with any others after the leading one (section 10). */
export function inSeOrder<T extends { se: string }>([lead, ...rest]: T[]): T[] {
  const last = (se: string) => ['HC3', 'classical'].indexOf(se);
  return lead ? [lead, ...rest.sort((a, b) => last(a.se) - last(b.se))] : [];
}

export type Draft = {
  ask: Ask;
  term: string | null;
  value: string;
  combination: { term: string | null; weight: string }[];
  terms: string[];
  restrictions: {
    combination: { term: string | null; weight: string }[];
    value: string;
  }[];
};

export const blankDraft = (ask: Ask): Draft => ({
  ask,
  term: null,
  value: '0',
  combination: [
    { term: null, weight: '1' },
    { term: null, weight: '-1' },
  ],
  terms: [],
  restrictions: [
    {
      combination: [
        { term: null, weight: '1' },
        { term: null, weight: '-1' },
      ],
      value: '0',
    },
  ],
});

const parse = (text: string): number | null => {
  const trimmed = text.trim().replace('−', '-');
  if (trimmed === '') return null;
  const x = Number(trimmed);
  return Number.isFinite(x) ? x : null;
};

function combinationOf(rows: Draft['combination'], value: string): Restriction | string {
  const combination: Weighted[] = [];
  for (const row of rows) {
    if (row.term === null) continue;
    const weight = parse(row.weight);
    if (weight === null || weight === 0) return `Give ${row.term} a weight other than zero.`;
    combination.push({ term: row.term, weight });
  }
  if (combination.length === 0) return 'Pick at least one term.';
  if (new Set(combination.map((c) => c.term)).size < combination.length) return 'Use each term once in a combination.';
  const v = parse(value);
  if (v === null) return 'Give the value it should equal, as a number.';
  return { combination, value: v };
}

/**
 * The request a filled-in builder sends, or what is missing in the user's words. direction: the expected sign's, which
 * adds the one-sided p to a t test (5.7).
 */
export function requestOf(draft: Draft, direction?: '+' | '-'): TestOf | string {
  const directed = direction ? { direction } : {};
  switch (draft.ask) {
    case 'value': {
      if (draft.term === null) return 'Pick the coefficient to test.';
      const value = parse(draft.value);
      if (value === null) return 'Give the value to test it against, as a number.';
      return {
        kind: 'linear',
        combination: [{ term: draft.term, weight: 1 }],
        value,
        ...directed,
      };
    }
    case 'combination': {
      const r = combinationOf(draft.combination, draft.value);
      if (typeof r === 'string') return r;
      if (r.combination.length < 2) return 'Pick two coefficients, or more for a combination.';
      return { kind: 'linear', ...r, ...directed };
    }
    case 'joint':
      return draft.terms.length > 0 ? { kind: 'joint', terms: draft.terms } : 'Pick the terms to test together.';
    case 'restrictions': {
      const restrictions: Restriction[] = [];
      for (const [i, row] of draft.restrictions.entries()) {
        const r = combinationOf(row.combination, row.value);
        if (typeof r === 'string') return `Restriction ${String(i + 1)}: ${r}`;
        restrictions.push(r);
      }
      return { kind: 'restrictions', restrictions };
    }
  }
}
