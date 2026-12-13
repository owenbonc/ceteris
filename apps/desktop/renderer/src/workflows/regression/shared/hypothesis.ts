// The four kinds of test 5.5 and 5.7 build from plain questions, and how each reads: its question, its null as a
// formula with components, and the request it sends.
import type { SeType, TestRequest } from '@ceteris/contracts';

export type Weighted = { term: string; weight: number };
export type Restriction = { combination: Weighted[]; value: number };
export type TestOf = Extract<TestRequest, { kind: 'joint' | 'linear' | 'restrictions' }>;

/** What the builder asks first, in the user's words. */
export type Ask = 'value' | 'combination' | 'joint' | 'restrictions';

export const ASKS: { ask: Ask; question: string; test: string }[] = [
  {
    ask: 'value',
    question: 'Is a coefficient different from a value?',
    test: 't test',
  },
  {
    ask: 'combination',
    question: 'Are two coefficients equal, or does a combination equal a value?',
    test: 't test on the combination',
  },
  {
    ask: 'joint',
    question: 'Do several terms matter together?',
    test: 'Wald F test',
  },
  {
    ask: 'restrictions',
    question: 'Do several restrictions hold together?',
    test: 'Wald F test',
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

const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`);
const number = (x: number) => String(x).replace('-', '−');

/** Two coefficients equal, as a pair, when the restriction is exactly β_a − β_b = 0. */
function pair({ combination: [a, b, ...rest], value }: Restriction): [string, string] | null {
  if (!a || !b || rest.length > 0 || value !== 0 || a.weight + b.weight !== 0 || Math.abs(a.weight) !== 1) return null;
  return [a.term, b.term];
}

/** The plain question a test answers, worded from its request. */
export function questionOf(test: TestOf): string {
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
/** A formula's line: parts = value, or a chain of equal coefficients, β_a = β_b, that ends in "= 0" when zero. */
export type Line = { kind: 'sum'; parts: Part[]; value: number } | { kind: 'chain'; terms: string[]; zero: boolean };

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

/** The SE type as the results name it. */
export const seName = (se: SeType): string => (se === 'cluster' ? 'clustered' : se);

/** What the builder holds while the user fills it in. */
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
