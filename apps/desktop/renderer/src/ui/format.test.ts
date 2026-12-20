import { describe, expect, it } from 'vitest';
import { clock, dateAndTime, formatCount, formatExact, formatFull, formatP, formatPercent, formatPercentage, formatPercentageValue, formatR2, formatStat, formatValue } from './format';

describe('formatValue: estimates, SEs, confidence limits and summary statistics at 3 decimals (section 10)', () => {
  it.each([
    [0.03265, '0.033'],
    [-0.2576, '−0.258'],
    [0.4046, '0.405'],
    [12.66, '12.660'],
    [1, '1.000'],
    [0, '0.000'],
    [-0, '0.000'],
    [-3, '−3.000'],
    [1623.4, '1,623.400'],
    [-2584321.25, '−2,584,321.250'],
    [1.2345e20, '123,450,000,000,000,000,000.000'],
    [1e21, '1.000 × 10²¹'],
    [-4.56789e25, '−4.568 × 10²⁵'],
  ])('%d shows as %s', (value, shown) => {
    expect(formatValue(value)).toBe(shown);
  });

  it.each([
    [0.00009897, '0.000099'],
    [-0.0004, '−0.00040'],
    [0.000001234567, '0.0000012'],
    [3.949969625e-24, '3.9 × 10⁻²⁴'],
  ])('a nonzero %d that would show as 0.000 keeps 2 significant figures: %s', (value, shown) => {
    expect(formatValue(value)).toBe(shown);
  });

  it('lines up decimal points: every value in a column has 3 decimals', () => {
    const column = [0.07313, -0.0006514, 0.01646, -0.2576, 0.4046, 517.25].map(formatValue);
    expect(column.every((s) => /\.\d{3}$/.test(s))).toBe(true);
  });

  it('shows a missing or undefined value as a dash, never a made-up number', () => {
    expect(formatValue(Number.NaN)).toBe('—');
    expect(formatValue(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('formatStat: t, z, F, chi-squared and VIF at 2 decimals', () => {
  it.each([
    [7.031, '7.03'],
    [36.8, '36.80'],
    [-2.5, '−2.50'],
    [0, '0.00'],
    [1234.567, '1,234.57'],
    [Number.NaN, '—'],
  ])('%d shows as %s', (value, shown) => {
    expect(formatStat(value)).toBe(shown);
  });
});

describe('formatP: p values at 3 decimals', () => {
  it('shows a p value below 0.001 as "< 0.001"', () => {
    expect(formatP(3.949969625e-24)).toBe('< 0.001');
    expect(formatP(0.0000999)).toBe('< 0.001');
    expect(formatP(0.0009996)).toBe('< 0.001');
  });

  it.each([
    [0.001, '0.001'],
    [0.001686, '0.002'],
    [0.02767556501, '0.028'],
    [0.05, '0.050'],
    [0.2111, '0.211'],
    [1, '1.000'],
  ])('%d shows as %s', (p, shown) => {
    expect(formatP(p)).toBe(shown);
  });
});

describe('formatR2: R² and adjusted R² at 4 decimals', () => {
  it.each([
    [0.4606, '0.4606'],
    [0.44671, '0.4467'],
    [1, '1.0000'],
    [0, '0.0000'],
    [-0.0123, '−0.0123'],
  ])('%d shows as %s', (r2, shown) => {
    expect(formatR2(r2)).toBe(shown);
  });
});

describe('formatCount: counts stay whole and grouped', () => {
  it.each([
    [526, '526'],
    [9275, '9,275'],
    [0, '0'],
    [-0, '0'],
    [-3, '−3'],
  ])('%d shows as %s', (count, shown) => {
    expect(formatCount(count)).toBe(shown);
  });

  it('refuses a count that is not a whole number', () => {
    expect(() => formatCount(2.5)).toThrow(/whole number/);
  });
});

describe('formatPercent: a share as a percentage at 2 decimals', () => {
  it.each([
    [0.2813688213, '28.14%'],
    [0.02094, '2.09%'],
    [1, '100.00%'],
    [0, '0.00%'],
    [0.0000123, '0.0012%'],
    [Number.NaN, '—'],
  ])('%d shows as %s', (share, shown) => {
    expect(formatPercent(share)).toBe(shown);
  });
});

describe('formatPercentage: an effect in percent at 2 decimals', () => {
  it.each([
    [54.05, '54.05%'],
    [7.312702196335592, '7.31%'],
    [-12.5, '−12.50%'],
    [0.001, '0.0010%'],
    [Number.NaN, '—'],
  ])('%d shows as %s', (x, shown) => {
    expect(formatPercentage(x)).toBe(shown);
  });
});

describe('formatPercentageValue: a percentage in a table cell or a sentence that writes its own "%", at 2 decimals', () => {
  it.each([
    [11.47, '11.47'],
    [2.716, '2.72'],
    [-0.5, '−0.50'],
    [Number.NaN, '—'],
  ])('%d shows as %s', (x, shown) => {
    expect(formatPercentageValue(x)).toBe(shown);
  });
});

describe('formatFull: the expanded view at 8 significant digits, trailing zeros kept so decimal points line up', () => {
  it.each([
    [0.07891036451, '0.078910365'],
    [-0.0005400087959, '−0.00054000880'],
    [10.66296809, '10.662968'],
    [2.0883902871340178e-15, '2.0883903 × 10⁻¹⁵'],
    [12345678901.5, '12,345,679,000'],
    [0.5, '0.50000000'],
    [0.1 + 0.2, '0.30000000'],
    [1 / 3, '0.33333333'],
    [1e21, '1.0000000 × 10²¹'],
    [526, '526.00000'],
    [Number.NaN, '—'],
  ])('%d shows as %s', (value, shown) => {
    expect(formatFull(value)).toBe(shown);
  });
});

describe('formatExact: every digit the double carries, for the exported report', () => {
  it.each([
    [0.0789103645, '0.0789103645'],
    [-0.0005400087959, '−0.0005400087959'],
    [3.949969625e-24, '3.949969625 × 10⁻²⁴'],
    [12345678901.5, '12,345,678,901.5'],
    [0.1 + 0.2, '0.30000000000000004'],
    [1 / 3, '0.3333333333333333'],
    [526, '526'],
  ])('%d shows as %s', (value, shown) => {
    expect(formatExact(value)).toBe(shown);
  });
});

describe('clock and dateAndTime: when something happened, in local time', () => {
  // Built from local parts, so the tests hold in any time zone; the time reads as the app's locale writes it.
  const local = (day: number, hour: number, minute: number, year = 2026) => new Date(year, 11, day, hour, minute).toISOString();
  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const now = new Date(2026, 11, 14, 15, 0);

  it('today: the time alone', () => {
    expect(clock(local(14, 3, 26), now)).toBe(time(local(14, 3, 26)));
  });

  it('yesterday: the date and the time', () => {
    expect(clock(local(13, 23, 59), now)).toBe(`13 Dec 2026, ${time(local(13, 23, 59))}`);
  });

  it('another year: the date carries it', () => {
    expect(clock(local(14, 3, 26, 2025), now)).toBe(`14 Dec 2025, ${time(local(14, 3, 26, 2025))}`);
  });

  it('just before and just after local midnight fall on their own days', () => {
    const justAfter = new Date(2026, 11, 15, 0, 1);
    expect(clock(local(14, 23, 59), justAfter)).toBe(`14 Dec 2026, ${time(local(14, 23, 59))}`);
    expect(clock(local(15, 0, 0), justAfter)).toBe(time(local(15, 0, 0)));
    const justBefore = new Date(2026, 11, 14, 23, 59);
    expect(clock(local(14, 0, 0), justBefore)).toBe(time(local(14, 0, 0)));
  });

  it('the report always carries the date, even for today', () => {
    expect(dateAndTime(local(14, 3, 26))).toBe(`14 Dec 2026, ${time(local(14, 3, 26))}`);
  });
});
