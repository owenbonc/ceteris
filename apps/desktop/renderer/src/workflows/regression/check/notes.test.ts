// The testable cards' Concise leads: words only, from the verdicts at 5 percent and the SEs the model uses.
import { describe, expect, test } from 'vitest';
import { testLead } from './notes';

describe('testLead', () => {
  test('waits for every test the card follows', () => {
    expect(testLead('mlr5', { breuschPagan: true }, true)).toBeNull();
    expect(testLead('mlr1', {}, true)).toBeNull();
  });

  test('MLR.5 names which test rejects, and a rejection reads handled when the SEs are robust', () => {
    expect(testLead('mlr5', { breuschPagan: true, white: false }, true)).toEqual({ verdict: "Breusch-Pagan rejects equal spread; White doesn't.", then: 'Handled by robust SEs.' });
    expect(testLead('mlr5', { breuschPagan: true, white: true }, false)?.then).toBe('Classical SEs assume it.');
    expect(testLead('mlr5', { breuschPagan: false, white: false }, false)).toEqual({ verdict: 'Neither test rejects equal spread.', then: '' });
  });

  test('MLR.6 reads not needed under robust SEs; MLR.1 points at a missing nonlinearity', () => {
    expect(testLead('mlr6', { jarqueBera: true }, true)?.then).toBe('Not needed: robust SEs.');
    expect(testLead('mlr6', { jarqueBera: false }, false)?.verdict).toBe('No evidence against normal residuals.');
    expect(testLead('mlr1', { reset: true }, true)?.verdict).toBe('RESET rejects the functional form.');
  });
});
