// How every number and moment reads on screen (SPEC section 10, 5.7), in Stata's format: fixed decimals per kind of number, so a
// column's decimal points line up; counts whole; the expanded view at 8 significant digits, the exported report exact.
const MINUS = '−';
const SUPERSCRIPT: Record<string, string> = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const grouping = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const decimals = (d: number) => new Intl.NumberFormat('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
type Format = (x: number) => string;
const DECIMALS = { 1: decimals(1), 2: decimals(2), 3: decimals(3), 4: decimals(4) };

/** x to `digits` significant figures, digits grouped, with a true minus sign and "× 10ⁿ" for tiny values and from 10 to the power wholeBelow. */
function significant(x: number, digits: number, wholeBelow = 21): string {
  if (!Number.isFinite(x)) return '—';
  const [mantissa = '', exponent] = Math.abs(x).toPrecision(digits).split('e');
  const power = Number(exponent ?? 0);
  let shown: string;
  // From 10²¹ up, JavaScript stops writing whole numbers in full, so huge values take the same form as tiny ones.
  if (power < 0 || power >= wholeBelow) shown = `${mantissa} × 10${String(power).replace(/[-0-9]/g, (c) => SUPERSCRIPT[c] ?? c)}`;
  else if (exponent !== undefined) shown = grouping.format(Number(`${mantissa}e${String(power)}`));
  else {
    const [whole = '', fraction] = mantissa.split('.');
    shown = grouping.format(Number(whole)) + (fraction === undefined ? '' : `.${fraction}`);
  }
  return x < 0 ? MINUS + shown : shown;
}

/** x at 1 to 4 decimals, digits grouped, with a true minus sign; huge values as "× 10ⁿ". */
function fixed(x: number, places: 1 | 2 | 3 | 4): string {
  if (!Number.isFinite(x) || Math.abs(x) >= 1e21) return significant(x, 4);
  const shown = DECIMALS[places].format(Math.abs(x));
  return x < 0 ? MINUS + shown : shown;
}

/** Fixed decimals, except a nonzero value that would show as all zeros keeps 2 significant figures (0.000099). */
const fixedOrSmall = (x: number, places: 2 | 3) => (x !== 0 && Math.abs(x) < 0.5 * 10 ** -places ? significant(x, 2) : fixed(x, places));

/** An estimate, standard error, confidence limit or summary statistic: 3 decimals. */
export const formatValue = (x: number): string => fixedOrSmall(x, 3);

/** A t, z, F or chi-squared statistic, or a VIF: 2 decimals. */
export const formatStat = (x: number): string => fixed(x, 2);

/** 3 decimals, and "< 0.001" below that. */
export const formatP = (p: number): string => (p < 0.001 ? '< 0.001' : fixed(p, 3));

/** R² and adjusted R²: 4 decimals. */
export const formatR2 = (r2: number): string => fixed(r2, 4);

/** An average count, such as rows per unit: 1 decimal. */
export const formatAverage = (x: number): string => fixed(x, 1);

/** A percentage's number, for a table cell or a sentence that writes its own "%": 2 decimals. */
export const formatPercentageValue = (x: number): string => fixedOrSmall(x, 2);

/** A percentage, such as an effect read in percent: 2 decimals; a missing one is the plain dash. */
export const formatPercentage = (x: number): string => (Number.isFinite(x) ? `${formatPercentageValue(x)}%` : '—');

/** A share between 0 and 1, as a percentage. */
export const formatPercent = (share: number): string => formatPercentage(share * 100);

/** Rows, observations, categories and degrees of freedom. */
export function formatCount(n: number): string {
  if (!Number.isInteger(n)) throw new Error(`A count must be a whole number, not ${String(n)}.`);
  return (n < 0 ? MINUS : '') + grouping.format(Math.abs(n));
}

/** A chart axis's two ends, where long numbers would run into each other: from a million up, "× 10ⁿ" and 4 significant digits, or as many as tell them apart. */
export function formatTicks([lo, hi]: readonly [number, number], format: Format): [string, string] {
  const at = (digits: number): [string, string] => {
    const [low, high] = [lo, hi].map((x) => (Math.abs(x) < 1e6 ? format(x) : significant(x, digits, 6)));
    return [low ?? '', high ?? ''];
  };
  let digits = 4;
  while (lo !== hi && digits < 17 && at(digits)[0] === at(digits)[1]) digits += 1;
  return at(digits);
}

/** Every digit the double carries (up to 17), from its shortest exact form: the exported report's Full precision. */
export function formatExact(x: number): string {
  const [mantissa = ''] = String(Math.abs(x)).split('e');
  return significant(x, Math.max(1, mantissa.replace('.', '').replace(/^0+/, '').length));
}

/** The expanded card: 8 significant digits, trailing zeros kept so a column's decimal points line up, and never a zero in place of a digit of the whole part. */
export const formatFull = (x: number): string => significant(x, Math.abs(x) < 1e21 ? Math.max(8, String(Math.trunc(Math.abs(x))).length) : 8);

/** How a column's numbers read on Summary: whole ones without decimals where all of its values are whole, years without a separator. */
export function columnFormats(column: { whole: boolean; min: number | null; max: number | null }, format: Format): { value: Format; mean: Format } {
  const years = column.whole && column.min !== null && column.max !== null && column.min >= 1800 && column.max <= 2100;
  const mean: Format = years ? (x) => format(x).replaceAll(',', '') : format;
  if (!column.whole) return { value: format, mean };
  return { mean, value: (x) => (!Number.isInteger(x) || Math.abs(x) >= 1e21 ? mean(x) : years ? String(x) : formatCount(x)) };
}

const DAY = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short', year: 'numeric' });
const time = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A moment's local date and time, "14 Dec 2026, 03:26 AM": what the report prints, since it is read on other days. */
export function dateAndTime(iso: string): string {
  const at = new Date(iso);
  const part = (type: Intl.DateTimeFormatPartTypes) => DAY.formatToParts(at).find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')}, ${time(at)}`;
}

/** When something happened, in the app: the time alone if that was today in local time, otherwise the date and time. */
export function clock(iso: string, now = new Date()): string {
  return new Date(iso).toDateString() === now.toDateString() ? time(new Date(iso)) : dateAndTime(iso);
}
