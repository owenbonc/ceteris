// The robustness table's opening line (5.8): how many rows keep the main result's sign and its significance at 5 percent.
// A comparison of signs and of p against 0.05 on values the revealed views carry, not a statistic.
import { conclusionOf, type ShownCoef } from '../result/reading';

/** The row keeps the main result's sign and its significance at 5 percent, each read under rule 10. */
export function holds(main: ShownCoef, row: ShownCoef): boolean {
  const [a, b] = [conclusionOf(main), conclusionOf(row)];
  return a.sign === b.sign && a.significant === b.significant;
}

/** "Holds in 7 of 8 alternatives:" and "same sign, significant at 5%", or null with no rows yet. */
export function summaryOf(main: ShownCoef, rows: ShownCoef[]): { lead: string; rest: string } | null {
  if (rows.length === 0) return null;
  const held = rows.filter((row) => holds(main, row)).length;
  return {
    lead: `Holds in ${String(held)} of ${String(rows.length)} alternative${rows.length === 1 ? '' : 's'}:`,
    rest: `same sign, ${conclusionOf(main).significant ? '' : 'not '}significant at 5%`,
  };
}
