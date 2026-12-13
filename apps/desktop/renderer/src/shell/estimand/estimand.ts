// The Estimand page's domain (5.4): when the page is complete, and how it says whether the estimand is planned or
// exploratory, worked out from log.jsonl alone, as the report's marking is.
import type { Estimand, LogEntry, Project, Thread } from '@ceteris/contracts';
import { estimandMarking, variableName } from '@ceteris/project';
import { formatPercent } from '../../ui/format';
import { datasetLabel } from '../tree';

/** Model opens once the outcome, the variable of interest, the reading and the expected sign are set (criterion 5). */
export const complete = (e: Estimand): boolean => e.outcome !== null && e.focus !== null && e.reading !== null && e.expected !== null;

export type MarkingNote = { exploratory: boolean; text: string };

const quoted = (project: Project, threadId: string) => {
  const text = project.threads.find((t) => t.id === threadId)?.estimand.text.trim();
  return text ? `“${text}”` : 'another estimand';
};

function datasetName(project: Project, hash: string | null): string {
  const found = project.datasets.find((d) => d.meta.hash === hash);
  return found ? datasetLabel(found.meta) : 'its dataset';
}

/** The share of this dataset's rows found in the other, from whichever was added later. */
function sharedRows(project: Project, dataset: string, other: string): number | null | undefined {
  const own = project.datasets.find((d) => d.meta.hash === dataset)?.overlap.find((o) => o.with === other);
  if (own) return own.share;
  return project.datasets.find((d) => d.meta.hash === other)?.overlap.find((o) => o.with === dataset)?.reverse;
}

/** What a copy carried over by name, and what the new dataset lacks, so its page asks for it (5.4). */
function copied(project: Project, thread: Thread, from: Thread): string {
  const source = project.datasets.find((d) => d.meta.hash === from.dataset);
  if (!source) return '';
  const named = (['outcome', 'focus'] as const).flatMap((field) => {
    const ref = from.estimand[field];
    const name = ref && variableName(ref, source.clean, source.terms);
    return name ? [{ name, found: thread.estimand[field] !== null }] : [];
  });
  const matched = named.filter((n) => n.found).map((n) => n.name);
  const missing = named.filter((n) => !n.found).map((n) => n.name);
  const here = datasetName(project, thread.dataset);
  return [
    matched.length > 0 && `${matched.join(' and ')} matched by name.`,
    missing.length > 0 && `${here} has no ${missing.join(' or ')}: pick ${missing.length === 1 ? 'it' : 'them'} below.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The calm note while the page is written: exploratory and why, or how a copy counts. null for an estimand written
 * before any look on its dataset, which needs no note.
 */
export function markingNote(project: Project, log: LogEntry[], thread: Thread): MarkingNote | null {
  const marking = estimandMarking(log, thread.id);
  const created = log.find((e) => e.type === 'estimandCreated' && e.threadId === thread.id);
  const from = created?.type === 'estimandCreated' && created.from !== undefined ? project.threads.find((t) => t.id === created.from) : undefined;
  const carried = from ? copied(project, thread, from) : '';
  const here = datasetName(project, thread.dataset);
  const there = datasetName(project, from?.dataset ?? null);
  const after = (text: string) => [text, carried].filter(Boolean).join(' ');
  if (marking.kind === 'exploratory') {
    if ('after' in marking) {
      return { exploratory: true, text: after(`This estimand was started after seeing the result of ${quoted(project, marking.after)}. The report will say so, and nothing is blocked.`) };
    }
    return {
      exploratory: true,
      text: after(
        `Copied from ${quoted(project, marking.overlap.from)}: ${here} shares ${formatPercent(marking.overlap.share)} of its rows with ${there}, more than 10 percent, so it is no fresh test. The report will say so, and nothing is blocked.`,
      ),
    };
  }
  if ('uncompared' in marking) {
    return {
      exploratory: false,
      text: after(`Copied from ${quoted(project, marking.uncompared.from)} on ${there}. Their rows couldn't be compared, so this estimand counts as planned, and the report says so.`),
    };
  }
  if (!from || thread.dataset === null || from.dataset === null) return null;
  const share = sharedRows(project, thread.dataset, from.dataset);
  const shares = typeof share === 'number' ? ` ${here} shares ${formatPercent(share)} of its rows with ${there}, so` : ' So';
  return { exploratory: false, text: after(`Copied from ${quoted(project, from.id)} on ${there}.${shares} this estimand counts as planned.`) };
}
