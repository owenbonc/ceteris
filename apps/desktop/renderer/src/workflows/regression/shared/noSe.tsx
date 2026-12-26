// A standard error the data can't give (section 8): a quiet marker in its cell, with the t, p and interval made from it
// left empty, and the engine's reason once near the table, as the overall F's is.
import type { NoSe } from '@ceteris/contracts';
import type { ReactNode } from 'react';
import { formatCount } from '../../../ui/format';
import { Sentence } from '../../../ui/name';
import { listed } from './hypothesis';
import './shared.css';

type Se = number | NoSe;

export const termLabel = (term: string) => (term === 'const' ? 'constant' : term);

export const seIn = (column: { se: number } | NoSe): Se => ('unavailable' in column ? column : column.se);

export const NoSeMark = () => <span className="res-waits muted">can’t be given</span>;

export const seCell = (se: Se, draw: (se: number) => ReactNode): ReactNode => (typeof se === 'number' ? draw(se) : <NoSeMark />);

// Each cell is marked, so a reason that many rows share names the first few and counts the rest.
const NAMED = 3;
const few = (names: string[]) => (names.length <= NAMED + 1 ? listed(names) : `${names.slice(0, NAMED).join(', ')} and ${formatCount(names.length - NAMED)} more`);

/** The aria-describedby of a cell marked for want of an SE: its reason, the one drawn with the id `${id}-n`, n its place in whys. */
export const describedBy =
  (id: string, whys: string[]) =>
  (se: Se | undefined): string | undefined => {
    const at = typeof se === 'object' ? whys.indexOf(se.unavailable) : -1;
    return at < 0 ? undefined : `${id}-${String(at)}`;
  };

/**
 * Each reason once, after the rows it is about, and what links a marked cell to its own. id: unique in the page; ses:
 * the SE columns the table shows of a row; among: the column names a row's own name can hold.
 */
export function noSeReasons(id: string, rows: { name: string; ses: (Se | undefined)[] }[], among = rows.map(({ name }) => name)): { reasons: ReactNode; whyOf: ReturnType<typeof describedBy> } {
  const reasons = new Map<string, Set<string>>();
  for (const { name, ses } of rows)
    for (const se of ses) if (typeof se === 'object') reasons.set(se.unavailable, (reasons.get(se.unavailable) ?? new Set()).add(name));
  return {
    whyOf: describedBy(id, [...reasons.keys()]),
    reasons: reasons.size > 0 && (
      <div className="no-se">
        {[...reasons].map(([why, names], i) => (
          <p key={why} id={`${id}-${String(i)}`} className="small muted">
            <Sentence text={few([...names])} names={among} />: {why}
          </p>
        ))}
      </div>
    ),
  };
}
