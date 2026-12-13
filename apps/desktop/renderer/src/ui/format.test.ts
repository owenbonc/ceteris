import { describe, expect, it } from 'vitest';
import { formatCount, formatFull, formatP, formatPercent, formatValue } from './format';

describe('formatValue: 4 significant figures (section 10)', () => {
  it.each([
    [0.0789103645, '0.07891'],
    [0.0074004127, '0.007400'],
    [10.66296809, '10.66'],
    [-0.0005400087959, '−0.0005400'],
    [0.4609132847, '0.4609'],
    [1, '1.000'],
    [0, '0.000'],
    [24.98, '24.98'],
    [1623.4, '1,623'],
    [9999.6, '10,000'],
    [123456.7, '123,500'],
    [-2584321, '−2,584,000'],
    [0.000001234567, '0.000001235'],
    [3.949969625e-24, '3.950 × 10⁻²⁴'],
  ])('%d shows as %s', (value, shown) => {
    expect(formatValue(value)).toBe(shown);
  });

  it('shows a missing or undefined value as a dash, never a made-up number', () => {
    expect(formatValue(Number.NaN)).toBe('—');
    expect(formatValue(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('formatP: p values', () => {
  it('shows a p value below 0.0001 as "< 0.0001"', () => {
    expect(formatP(3.949969625e-24)).toBe('< 0.0001');
    expect(formatP(0.0000999)).toBe('< 0.0001');
  });

  it('shows other p values to 4 significant figures', () => {
    expect(formatP(0.0001)).toBe('0.0001000');
    expect(formatP(0.0002070196)).toBe('0.0002070');
    expect(formatP(0.02767556501)).toBe('0.02768');
    expect(formatP(0.2111)).toBe('0.2111');
    expect(formatP(1)).toBe('1.000');
  });
});

describe('formatCount: counts stay whole', () => {
  it.each([
    [526, '526'],
    [9275, '9,275'],
    [0, '0'],
  ])('%d shows as %s', (count, shown) => {
    expect(formatCount(count)).toBe(shown);
  });

  it('refuses a count that is not a whole number', () => {
    expect(() => formatCount(2.5)).toThrow(/whole number/);
  });
});

describe('formatPercent', () => {
  it('shows a share as a percentage to 4 significant figures', () => {
    expect(formatPercent(0.2813688213)).toBe('28.14%');
    expect(formatPercent(0.02094)).toBe('2.094%');
    expect(formatPercent(1)).toBe('100.0%');
  });
});

describe('formatFull: the expanded view at full precision', () => {
  it.each([
    [0.0789103645, '0.07891036450'],
    [-0.0005400087959, '−0.0005400087959'],
    [10.66296809, '10.66296809'],
    [3.949969625e-24, '3.949969625 × 10⁻²⁴'],
  ])('%d shows as %s', (value, shown) => {
    expect(formatFull(value)).toBe(shown);
  });
});
