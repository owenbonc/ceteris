// The testable cards' Concise leads: words only, from the verdicts at 5 percent and the SEs the model uses.
import { describe, expect, test } from 'vitest';
import { testLead } from './notes';

describe('testLead', () => {
  test('waits for every test the card follows', () => {
    expect(testLead('mlr5', { breuschPagan: true }, 'robust')).toBeNull();
    expect(testLead('mlr1', {}, 'robust')).toBeNull();
  });

  test('MLR.5 names which test rejects, and a rejection reads handled when the SEs are robust', () => {
    expect(testLead('mlr5', { breuschPagan: true, white: false }, 'robust')).toEqual({ verdict: "Breusch-Pagan rejects equal spread; White doesn't.", then: 'Handled by robust SEs.' });
    expect(testLead('mlr5', { breuschPagan: true, white: true }, 'classical')?.then).toBe('Classical SEs assume it.');
    expect(testLead('mlr5', { breuschPagan: false, white: false }, 'classical')).toEqual({ verdict: 'Neither test rejects equal spread.', then: '' });
  });

  test('MLR.6 reads not needed under robust SEs, or classical SEs whose conclusion follows HC3; MLR.1 points at a missing nonlinearity', () => {
    expect(testLead('mlr6', { jarqueBera: true }, 'robust')?.then).toBe('Not needed: robust SEs.');
    expect(testLead('mlr6', { jarqueBera: true }, 'hc3')?.then).toBe('Not needed: the conclusion follows the HC3 SEs.');
    expect(testLead('mlr6', { jarqueBera: true }, 'classical')?.then).toBe('Matters for classical SEs in small samples.');
    expect(testLead('mlr6', { jarqueBera: false }, 'classical')?.verdict).toBe('No evidence against normal residuals.');
    expect(testLead('mlr1', { reset: true }, 'robust')?.verdict).toBe('RESET rejects the functional form.');
  });

  test('MLR.1 says what a rejection means and how strong the evidence is at this n; a pass says no more than it found', () => {
    expect(testLead('mlr1', { reset: true }, 'robust', 'p < 0.001, n = 517')).toEqual({
      verdict: 'RESET rejects the functional form (p < 0.001, n = 517).',
      then: 'A square, a log or an interaction may be missing; the model is still linear in its parameters.',
    });
    expect(testLead('mlr1', { reset: false }, 'robust', 'p = 0.412, n = 517')).toEqual({ verdict: 'RESET finds no missing nonlinearity (p = 0.412, n = 517).', then: '' });
  });
});
