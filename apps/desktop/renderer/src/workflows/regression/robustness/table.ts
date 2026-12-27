// The robustness table (5.8), put together once for the Robustness step and the report, which says it in Robustness's
// own words (5.10). Each draws the lines in its own columns, HC3's included, which 5.8 has differ between the two.
import type { Dataset, ModelSpec, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { frameOf, panelOf } from '@ceteris/project';
import { unmatchedGrouping } from '../check/answers';
import { asTable, robustnessSummary, rowName, type Judged, type ShownCoef } from '../shared/robustness';
import type { Read } from '../shared/verdict';
import { leftOutLines, rowInputs, rowsLeftOut, stillRefused, type PanelAnswer } from './alternatives';

/** judged: null until it has an answer, and for a model without the variable of interest. */
type Row = { run: Run; view?: RunView | undefined; judged: Judged | null };
/** A row that couldn't be added. run: the one the user picked from History, which Retry adds; none for a row the app fills in. */
export type Refusal = { spec: ModelSpec; reason: string; run?: Run };

/**
 * One line of a row: it has one for each effect its reading gives (at: which), and one with no read when the engine
 * refused it or gave no answer, with why, or hasn't answered yet. where: what the table says of where it is read. holds: undefined on the
 * main result's lines and while there is no count.
 */
export type Line<R extends Row = Row> = { row: R; label: string; at: number; read: Read | undefined; where: string; why: string | undefined; holds: boolean | null | undefined };

/** focus: the variable of interest in the locked model's frame, or ''; panel: askPanel's answer; refusals: every one the screen knows of. */
export function robustnessTable<R extends Row>({ project, thread, dataset, locked, focus, rows, panel, refusals }: {
  project: Project;
  thread: Thread;
  dataset: Dataset;
  locked: R;
  focus: string;
  rows: R[];
  panel: PanelAnswer | undefined;
  refusals: Refusal[];
}) {
  const { run } = locked;
  const coef = locked.view?.coefs.find((c): c is ShownCoef => c.term === focus && c.state === 'shown') ?? null;
  const inputs = { ...rowInputs(project, thread, dataset, run, focus, coef), panel };
  const standsOn = panelOf(frameOf(project, dataset, run), run.spec);

  const judged = rows.flatMap((row) => row.judged ?? []);
  const summary = locked.judged && judged.length === rows.length ? robustnessSummary(locked.judged, judged) : null;
  const all = [locked, ...rows];
  const { models, whereOf } = asTable(all.map((row) => row.judged));
  const lines = all.flatMap((row, i): Line<R>[] => {
    const label = row === locked ? 'Main result (locked)' : rowName(project, row.run, run);
    const { reads = [], why } = models[i] ?? {};
    return (reads.length > 0 ? reads : [undefined]).map((read, at) => ({ row, label, at, read, where: read ? whereOf(read) : '', why, holds: summary?.holds?.[i - 1]?.[at] }));
  });

  const added = rows.map((row) => row.run.spec);
  return {
    /** What the rows the app fills in are made from. */
    inputs,
    /** The locked model's own coefficient on the variable of interest, once it shows. */
    coef,
    lines,
    summary,
    /** The estimator rows that can't be, each with why. */
    cannotExist: standsOn ? leftOutLines(rowsLeftOut(inputs), standsOn) : [],
    /** On a panel the unit is the grouping, and no card asks for a column. */
    unmatched: standsOn ? null : unmatchedGrouping(thread.cards, run.spec.estimator.kind),
    /** The rows still to name as not added, by what differs in each. */
    refused: refusals
      .filter((refusal) => (refusal.run ? rows.every((row) => row.run.id !== refusal.run?.id) : stillRefused(inputs, [refusal], added).length > 0))
      .map((refusal) => ({ ...refusal, label: rowName(project, refusal.run ?? { ...run, id: '', spec: refusal.spec }, run) })),
  };
}
