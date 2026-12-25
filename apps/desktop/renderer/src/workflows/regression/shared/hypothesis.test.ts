import type { ColumnRecipe, TermRecipe, TestRequest } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { helperRequests } from './helperRequests';
import { blankDraft, formulaOf, questionOf, requestOf, termsOf, wordsOf } from './hypothesis';

describe('the test builder', () => {
  test('asks each of the four kinds as its request', () => {
    expect(requestOf({ ...blankDraft('value'), term: 'exper', value: '0.5' }, '+')).toEqual({
      kind: 'linear',
      combination: [{ term: 'exper', weight: 1 }],
      value: 0.5,
      direction: '+',
    });
    const equal = {
      ...blankDraft('combination'),
      combination: [
        { term: 'exper', weight: '1' },
        { term: 'tenure', weight: '−1' },
      ],
    };
    expect(requestOf(equal)).toEqual({
      kind: 'linear',
      combination: [
        { term: 'exper', weight: 1 },
        { term: 'tenure', weight: -1 },
      ],
      value: 0,
    });
    expect(requestOf({ ...blankDraft('joint'), terms: ['exper', 'expersq'] })).toEqual({ kind: 'joint', terms: ['exper', 'expersq'] });
    const restrictions = {
      ...blankDraft('restrictions'),
      restrictions: [
        {
          combination: [
            { term: 'exper', weight: '1' },
            { term: null, weight: '-1' },
          ],
          value: '0',
        },
        {
          combination: [
            { term: 'tenure', weight: '1' },
            { term: 'exper', weight: '1' },
          ],
          value: '1',
        },
      ],
    };
    expect(requestOf(restrictions)).toEqual({
      kind: 'restrictions',
      restrictions: [
        { combination: [{ term: 'exper', weight: 1 }], value: 0 },
        {
          combination: [
            { term: 'tenure', weight: 1 },
            { term: 'exper', weight: 1 },
          ],
          value: 1,
        },
      ],
    });
  });

  test('says what is missing instead of sending a request it can not', () => {
    expect(requestOf(blankDraft('value'))).toBe('Pick the coefficient to test.');
    expect(requestOf({ ...blankDraft('value'), term: 'exper', value: 'x' })).toBe('Give the value to test it against, as a number.');
    expect(
      requestOf({
        ...blankDraft('combination'),
        combination: [
          { term: 'exper', weight: '1' },
          { term: 'exper', weight: '-1' },
        ],
      }),
    ).toBe('Use each term once in a combination.');
    expect(requestOf(blankDraft('joint'))).toBe('Pick the terms to test together.');
  });
});

describe('a test reads', () => {
  test('as its plain question and its null with components', () => {
    expect(questionOf({ kind: 'joint', terms: ['exper', 'expersq'] })).toBe('Do exper and expersq matter together?');
    expect(
      questionOf({
        kind: 'linear',
        combination: [{ term: 'exper', weight: 1 }],
        value: 0,
      }),
    ).toBe('Is exper different from 0?');
    const equal = {
      kind: 'linear' as const,
      combination: [
        { term: 'exper', weight: 1 },
        { term: 'tenure', weight: -1 },
      ],
      value: 0,
    };
    expect(questionOf(equal)).toBe('Are exper and tenure equal?');
    expect(formulaOf(equal)).toEqual([{ kind: 'chain', terms: ['exper', 'tenure'], zero: false }]);
    expect(formulaOf({ kind: 'joint', terms: ['a', 'b'] })).toEqual([{ kind: 'chain', terms: ['a', 'b'], zero: true }]);
    expect(
      formulaOf({
        kind: 'linear',
        combination: [
          { term: 'a', weight: 1 },
          { term: 'b', weight: 2 },
        ],
        value: 1,
      }),
    ).toEqual([
      {
        kind: 'sum',
        value: 1,
        parts: [
          { sign: '', weight: null, term: 'a' },
          { sign: '+', weight: 2, term: 'b' },
        ],
      },
    ]);
    expect(
      termsOf({
        kind: 'restrictions',
        restrictions: [
          { combination: [{ term: 'a', weight: 1 }], value: 0 },
          {
            combination: [
              { term: 'a', weight: 1 },
              { term: 'b', weight: 1 },
            ],
            value: 1,
          },
        ],
      }),
    ).toEqual(['a', 'b']);
  });
});

describe('helperRequests', () => {
  const recipes: TermRecipe[] = [
    {
      id: 'q',
      name: 'educsq',
      kind: 'power',
      inputs: ['educ'],
      params: { power: 2 },
    },
    {
      id: 'c',
      name: 'expercu',
      kind: 'power',
      inputs: ['exper'],
      params: { power: 3 },
    },
    {
      id: 'i',
      name: 'female_educ',
      kind: 'interaction',
      inputs: ['female', 'educ'],
      params: {},
    },
    {
      id: 'l',
      name: 'lsales',
      kind: 'log',
      inputs: ['sales'],
      params: { dropNonPositive: false },
    },
  ];

  test('reads a square or an interaction with the variable of interest first, and with a logged outcome every regressor nothing else is built from', () => {
    const loaded = { lwage: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } };
    expect(helperRequests({ outcome: 'lwage', regressors: ['educ', 'educsq', 'expercu', 'lsales', 'exper'] }, recipes, loaded, 'educ')).toEqual([
      { kind: 'logs', term: 'lsales' },
      { kind: 'quadratic', term: 'educ', square: 'educsq' },
    ]);
    expect(helperRequests({ outcome: 'lwage', regressors: ['educ', 'female', 'female_educ', 'exper'] }, recipes, loaded, 'educ')).toEqual([
      { kind: 'logs', term: 'exper' },
      { kind: 'interaction', term: 'educ', by: 'female', interaction: 'female_educ' },
    ]);
  });

  test('with an outcome in levels, only a logged regressor gets a log reading', () => {
    expect(helperRequests({ outcome: 'wage', regressors: ['educ', 'lsales'] }, recipes, {}, 'educ')).toEqual([{ kind: 'logs', term: 'lsales' }]);
  });

  test('skips a square or interaction whose inputs are not in the model', () => {
    expect(helperRequests({ outcome: 'wage', regressors: ['exper', 'educsq', 'female_educ'] }, recipes, {}, 'exper')).toEqual([]);
  });
});

describe('helperRequests on loaded columns', () => {
  const loaded: Record<string, ColumnRecipe> = {
    lwage: { kind: 'log', inputs: ['wage'], params: {} },
    expersq: { kind: 'power', inputs: ['exper'], params: { power: 2 } },
    educfem: { kind: 'interaction', inputs: ['female', 'educ'], params: {} },
    tenbins: { kind: 'other', inputs: ['tenure'], params: {} },
  };

  test('reads a loaded square, product and log exactly as the same recipe built in Model; "other" gets no reading of its own', () => {
    const spec = { outcome: 'lwage', regressors: ['educ', 'exper', 'expersq', 'female', 'educfem', 'tenure', 'tenbins'] };
    expect(helperRequests(spec, [], loaded, 'exper')).toEqual([
      { kind: 'logs', term: 'tenure' },
      { kind: 'logs', term: 'tenbins' },
      { kind: 'quadratic', term: 'exper', square: 'expersq' },
      { kind: 'interaction', term: 'female', by: 'educ', interaction: 'educfem' },
    ]);
    expect(helperRequests({ outcome: 'wage', regressors: ['tenure', 'tenbins'] }, [], loaded, 'tenure')).toEqual([]);
  });
});

describe('the null in words (5.12)', () => {
  const value = (term: string, v = 0): TestRequest => ({ kind: 'linear', combination: [{ term, weight: 1 }], value: v });
  test('a 0/1 term, as the engine reports it, compares its two groups; any other term is one more of it (5.7)', () => {
    const binary = new Set(['female']);
    expect(wordsOf(value('female'), binary)).toBe('The difference between female = 1 and female = 0 is exactly 0, other things equal.');
    expect(wordsOf(value('female', -0.1), binary)).toBe('The difference between female = 1 and female = 0 is exactly −0.1, other things equal.');
    expect(wordsOf(value('educ'), binary)).toBe('The effect of one more unit of educ is exactly 0.');
    expect(wordsOf(value('female'), new Set())).toBe('The effect of one more unit of female is exactly 0.');
  });
});
