// How every number reads on screen (SPEC section 10): values to 4 significant figures, p values below 0.0001 as
// "< 0.0001", counts whole, and the expanded view at full precision.
const MINUS = '−';
const SUPERSCRIPT: Record<string, string> = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const grouping = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

/** x to `digits` significant figures, digits grouped, with a true minus sign and "× 10ⁿ" for tiny and huge values. */
function significant(x: number, digits: number): string {
  if (!Number.isFinite(x)) return '—';
  const [mantissa = '', exponent] = Math.abs(x).toPrecision(digits).split('e');
  const power = Number(exponent ?? 0);
  let shown: string;
  // From 10²¹ up, JavaScript stops writing whole numbers in full, so huge values take the same form as tiny ones.
  if (power < 0 || power >= 21) shown = `${mantissa} × 10${String(power).replace(/[-0-9]/g, (c) => SUPERSCRIPT[c] ?? c)}`;
  else if (exponent !== undefined) shown = grouping.format(Number(`${mantissa}e${String(power)}`));
  else {
    const [whole = '', fraction] = mantissa.split('.');
    shown = grouping.format(Number(whole)) + (fraction === undefined ? '' : `.${fraction}`);
  }
  return x < 0 ? MINUS + shown : shown;
}

/** An estimate, standard error, statistic, confidence limit or R². */
export const formatValue = (x: number): string => significant(x, 4);

export const formatP = (p: number): string => (p < 0.0001 ? '< 0.0001' : significant(p, 4));

/** A share between 0 and 1, as a percentage. */
export const formatPercent = (share: number): string => `${significant(share * 100, 4)}%`;

/** Rows, observations, categories and degrees of freedom. */
export function formatCount(n: number): string {
  if (!Number.isInteger(n)) throw new Error(`A count must be a whole number, not ${String(n)}.`);
  return (n < 0 ? MINUS : '') + grouping.format(Math.abs(n));
}

/** The expanded card's full precision: every digit the double carries (up to 17), from its shortest exact form. */
export function formatFull(x: number): string {
  const [mantissa = ''] = String(Math.abs(x)).split('e');
  return significant(x, Math.max(1, mantissa.replace('.', '').replace(/^0+/, '').length));
}
