// The runs that differ only in SE type, as the report's blocks (5.10): which runs form one, which run its shared numbers
// come from, and its lines, one per SE type. All from masked views, and the shared numbers from a run looked at (rule 5).
import type { CoefView, Project, RunView } from '@ceteris/contracts';
import { byEquation, sameValue } from '@ceteris/project';
import { hc3Column, inSeOrder, seChoiceLabel } from '../../workflows/regression/shared';
import type { RunData } from './load';

export type Viewed = Extract<RunData, { view: RunView }>;
/** Runs of one equation on the same rows, at least two of them with an answer from the engine; failed: those with none. */
export type RunBlock = { runs: [Viewed, ...Viewed[]]; failed: Exclude<RunData, Viewed>[] };

const isViewed = (row: RunData): row is Viewed => row.view !== undefined;
const lost = ({ view }: Viewed) => Object.fromEntries(Object.entries(view.rowsLost).filter(([, rows]) => rows > 0));

/** The report's runs in its order: each block where its first run stands, and every other run alone. */
export function blocksOf(project: Project, rows: RunData[]): (RunBlock | RunData)[] {
  const blocks = byEquation(project, rows).flatMap((same): (RunBlock | RunData)[] => {
    const bySample: [Viewed, ...Viewed[]][] = [];
    for (const row of same.filter(isViewed)) {
      // A cluster column's missing values can cost a run rows, and then its estimates are of another sample (rule 10).
      const group = bySample.find(([first]) => sameValue(lost(first), lost(row)));
      if (group) group.push(row);
      else bySample.push([row]);
    }
    const failed = same.filter((row) => !isViewed(row));
    const host = bySample.find((group) => group.length > 1);
    return [...bySample.map((runs) => (runs.length > 1 ? { runs, failed: runs === host ? failed : [] } : runs[0])), ...(host ? [] : failed)];
  });
  const first = (item: RunBlock | RunData) => ('runs' in item ? Math.min(...[...item.runs, ...item.failed].map(({ number }) => number)) : item.number);
  return blocks.sort((a, b) => first(a) - first(b));
}

const SHOWS: RunView['visibility'][] = ['hidden', 'estimate', 'revealed'];
const shows = ({ view }: Viewed) => SHOWS.indexOf(view.visibility);
const most = (runs: [Viewed, ...Viewed[]]) => runs.reduce((best, run) => (shows(run) > shows(best) ? run : best));

/** The run a block's shared numbers come from: one looked at, wherever there is one (rule 5). */
export const anchorOf = ({ runs }: RunBlock): Viewed => most(runs);

/** beside: the SE type is the HC3 column beside the run's own (rule 10). */
export type SeLine = { se: string; row: Viewed; beside: boolean };

/** A line per SE type, the reported model's own first, or the first run's where the block is another equation's. */
export function linesOf({ runs }: RunBlock, lockedId: string | null): SeLine[] {
  const own = runs.map((row): SeLine => ({ se: seChoiceLabel(row.run.spec), row, beside: false })).sort((a, b) => Number(b.row.run.id === lockedId) - Number(a.row.run.id === lockedId));
  const [first, ...rest] = runs.filter(({ view }) => hc3Column(view));
  const small = first && most([first, ...rest]);
  // A run of its own under HC3 gives the same numbers, unless it isn't looked at and so doesn't show them.
  const shown = small && own.some(({ se, row }) => se === 'HC3' && shows(row) >= shows(small));
  return inSeOrder([...own, ...(small && !shown ? [{ se: 'HC3', row: small, beside: true }] : [])]);
}

type Statistics = { se: number; t: number; p: number; ci: [number, number] };
/** What a line has of a term or an effect: all of it, its SE alone (rule 5), or why the data can't give it. */
export type LineCell = Statistics | { se: number } | { unavailable: string } | undefined;
type Has = CoefView | (Statistics & { hc3?: LineCell }) | { unavailable: string; hc3?: LineCell };
export const cellOf = ({ beside }: SeLine, of: Has | undefined): LineCell => (beside ? of?.hc3 : of);
