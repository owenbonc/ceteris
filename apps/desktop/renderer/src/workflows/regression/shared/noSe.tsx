// A standard error the data can't give (section 8): a quiet marker in its cell, with the t, p and interval made from it
// left empty, and the engine's reason once near the table, as the overall F's is.
import type { NoSe } from '@ceteris/contracts';
import type { ReactNode } from 'react';
import { formatCount } from '../../../ui/format';
import { listed } from './hypothesis';
import './shared.css';

type Se = number | NoSe;

/** A term's name on screen: the engine's "const" is the constant. */
export const termLabel = (term: string) => (term === 'const' ? 'constant' : term);

/** The SE of a coefficient's column or a reading's, or why there is none. */
export const seIn = (column: { se: number } | NoSe): Se => ('unavailable' in column ? column : column.se);

export const NoSeMark = () => <span className="res-waits muted">can’t be given</span>;

/** An SE's cell: the number as the table draws it, or the marker in its place. */
export const seCell = (se: Se, draw: (se: number) => ReactNode): ReactNode => (typeof se === 'number' ? draw(se) : <NoSeMark />);

// Each cell is marked, so a reason that many rows share names the first few and counts the rest.
const NAMED = 3;
const few = (names: string[]) => (names.length <= NAMED + 1 ? listed(names) : `${names.slice(0, NAMED).join(', ')} and ${formatCount(names.length - NAMED)} more`);

/** Each reason once, after the rows it is about. ses: the SE columns the table shows of a row. */
export function NoSeReasons({ rows }: { rows: { name: string; ses: (Se | undefined)[] }[] }) {
  const reasons = new Map<string, Set<string>>();
  for (const { name, ses } of rows)
    for (const se of ses) if (typeof se === 'object') reasons.set(se.unavailable, (reasons.get(se.unavailable) ?? new Set()).add(name));
  if (reasons.size === 0) return null;
  return (
    <div className="no-se">
      {[...reasons].map(([why, names]) => (
        <p key={why} className="small muted">
          {few([...names])}: {why}
        </p>
      ))}
    </div>
  );
}
