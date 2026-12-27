// The testable cards' Concise leads: words only, from the verdicts at 5 percent and the SEs the model uses.
import { describe, expect, test } from 'vitest';
import { ivNotes, panelNotes, testLead, type Note } from './notes';

describe('testLead', () => {
  test('says nothing while no test the card follows has a verdict', () => {
    expect(testLead('mlr5', { breuschPagan: 'cant-test' }, 'robust', 526)).toBeNull();
    expect(testLead('mlr1', {}, 'robust', 526)).toBeNull();
  });

  test('MLR.5 names which test rejects, and a rejection reads handled when the SEs are robust', () => {
    expect(testLead('mlr5', { breuschPagan: true, white: false }, 'robust', 526)).toEqual({ verdict: "Breusch-Pagan rejects equal spread; White doesn't.", then: 'Handled by robust SEs.' });
    expect(testLead('mlr5', { breuschPagan: true, white: true }, 'classical', 526)?.then).toBe('Classical SEs assume it.');
    expect(testLead('mlr5', { breuschPagan: false, white: false }, 'classical', 526)).toEqual({ verdict: 'Neither test rejects equal spread.', then: '' });
    expect(testLead('mlr5', { breuschPagan: false, white: true }, 'hc3', 120)).toEqual({ verdict: "White rejects equal spread; Breusch-Pagan doesn't.", then: 'Handled by the HC3 SEs.' });
  });

  test('MLR.5 with one test leads with what that one found, naming it and claiming nothing for the other', () => {
    for (const none of ['cant-test', undefined] as const) {
      expect(testLead('mlr5', { breuschPagan: true, white: none }, 'robust', 526)).toEqual({ verdict: 'Breusch-Pagan rejects equal spread.', then: 'Handled by robust SEs.' });
      expect(testLead('mlr5', { breuschPagan: false, white: none }, 'robust', 526)).toEqual({ verdict: "Breusch-Pagan doesn't reject equal spread.", then: '' });
      expect(testLead('mlr5', { breuschPagan: none, white: true }, 'classical', 526)).toEqual({ verdict: 'White rejects equal spread.', then: 'Classical SEs assume it.' });
    }
  });

  test('MLR.6 reads not needed under robust SEs, classical SEs whose conclusion follows HC3, or classical SEs in a large sample; MLR.1 points at a missing nonlinearity', () => {
    expect(testLead('mlr6', { jarqueBera: true }, 'robust', 526)?.then).toBe('Not needed: robust SEs.');
    expect(testLead('mlr6', { jarqueBera: true }, 'hc3', 120)?.then).toBe('Not needed: the conclusion follows the HC3 SEs.');
    expect(testLead('mlr6', { jarqueBera: true }, 'classical', 1260)?.then).toBe('Not needed: with 1,260 rows the tests rest on large-sample results.');
    // From 250 rows on (P2-1).
    expect(testLead('mlr6', { jarqueBera: true }, 'classical', 250)?.then).toBe('Not needed: with 250 rows the tests rest on large-sample results.');
    expect(testLead('mlr6', { jarqueBera: true }, 'classical', 249)?.then).toBe('With classical SEs and 249 rows, the t and F tests rest on it.');
    expect(testLead('mlr6', { jarqueBera: false }, 'classical', 250)).toEqual({ verdict: 'No evidence against normal residuals.', then: 'Not needed: with 250 rows the tests rest on large-sample results.' });
    expect(testLead('mlr6', { jarqueBera: false }, 'classical', 249)).toEqual({ verdict: 'No evidence against normal residuals.', then: '' });
    expect(testLead('mlr1', { reset: true }, 'robust', 526)?.verdict).toBe('RESET rejects the functional form.');
  });

  test('MLR.1 says what a rejection means and how strong the evidence is at this n; a pass says no more than it found', () => {
    expect(testLead('mlr1', { reset: true }, 'robust', 517, 'p < 0.001, n = 517')).toEqual({
      verdict: 'RESET rejects the functional form (p < 0.001, n = 517).',
      then: 'A square, a log or an interaction may be missing; the model is still linear in its parameters.',
    });
    expect(testLead('mlr1', { reset: false }, 'robust', 517, 'p = 0.412, n = 517')).toEqual({ verdict: 'RESET finds no missing nonlinearity (p = 0.412, n = 517).', then: '' });
  });
});

test('rule 5: the Hausman and endogeneity cards’ notes say the standard errors can give the size of the gap before the lock', () => {
  const said = (notes: Note[]) => notes.find(([lead]) => lead === 'Before the lock')?.[1];
  const names = { focus: 'educ', outcome: 'lwage' };
  expect(said(panelNotes({ ...names, unit: 'nr', kind: 'fe', clusterBy: 'nr' }).hausman)).toMatch(/With the standard errors on screen it can give the size of the gap/);
  expect(said(ivNotes({ ...names, endogenous: 'educ' }).endogeneity)).toMatch(/With the standard errors on screen it can give the exact size of the gap/);
});
