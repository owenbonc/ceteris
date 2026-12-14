// The Estimand page's domain (5.4): when the page is complete, the terms built from the variable of interest it asks
// about, and how it says whether the estimand is planned or exploratory, worked out from log.jsonl alone, as the
// report's marking is.
import { variableRef, type CardState, type ColumnRecipe, type Dataset, type Estimand, type LogEntry, type Project, type Thread, type VariableRef } from '@ceteris/contracts';
import { columnName, estimandMarking, sameRef, variableName } from '@ceteris/project';
import { z } from 'zod';
import { formatPercent } from '../../ui/format';
import { groupText, recipeText, variablesOf } from '../../workflows/regression/model/terms/recipes';
import { builtText } from '../datasets/builtFrom';
import { datasetLabel } from '../tree';

/** Model opens once the outcome, the variable of interest, the reading and the expected sign are set (criterion 5). */
export const complete = (e: Estimand): boolean => e.outcome !== null && e.focus !== null && e.reading !== null && e.expected !== null;

/** A term the page lists as built from the variable of interest: its name in the frame, and why, where that is known. */
export type BuiltTerm = { name: string; ref: VariableRef; reason: string };

/**
 * What the app knows is built from the variable of interest (focus, its frame name), from rule 5's hidden set: terms
 * built in Ceteris first, then loaded columns in file order, each by its recorded recipe, else as the data showed it.
 */
export function builtTerms(dataset: Dataset, focus: string, hidden: ReadonlySet<string>): BuiltTerm[] {
  const variables = variablesOf(dataset).filter((v) => v.name !== focus && hidden.has(v.name));
  return [...variables.filter((v) => v.kind === 'built'), ...variables.filter((v) => v.kind !== 'built')].map((v) => ({ name: v.name, ref: v.ref, reason: reasonOf(dataset, v, hidden) }));
}

function reasonOf(dataset: Dataset, v: ReturnType<typeof variablesOf>[number], hidden: ReadonlySet<string>): string {
  if (v.recipe) {
    const { ref, recipe } = v;
    const dummy = recipe.kind === 'dummies' && 'dummy' in ref && recipe.params.dummies.find((d) => d.id === ref.dummy);
    return dummy ? groupText(recipe.inputs, dummy.values) : recipeText(recipe);
  }
  const column = 'column' in v.ref ? v.ref.column : v.name;
  const current = dataset.meta.columns.find((c) => c.name === column)?.recipe;
  const before = dataset.recipeHistory.filter((h) => h.column === column).map((h) => h.recipe).reverse();
  const recorded = [current, ...before].find((r) => r?.inputs.some((input) => hidden.has(columnName(input, dataset.clean))));
  if (!recorded) return 'found in the data';
  return recorded.kind === 'other' ? 'added by you' : builtText(recorded);
}

/** Another column built from the variable of interest, as Data's Other form of names it (5.1): its inputs gain input. */
export const addedRecipe = (recipe: ColumnRecipe | undefined, input: string): ColumnRecipe => ({ kind: 'other', inputs: [...new Set([...(recipe?.inputs ?? []), input])], params: {} });

const CONFIRMED = 'built-from';
const confirmation = z.object({ focus: variableRef, terms: z.array(variableRef) });

/** No others, kept with the estimand's reasoning answers: the variable of interest and the terms listed when it was pressed. */
export const confirmCard = (focus: VariableRef, terms: readonly BuiltTerm[]): CardState => ({ card: CONFIRMED, status: 'reasoned', answers: { focus, terms: terms.map((t) => t.ref) } });

/** Whether No others still holds: pressed for this variable of interest, and no term has joined the list since. */
export function confirmed(thread: Thread, terms: readonly BuiltTerm[]): boolean {
  const parsed = confirmation.safeParse(thread.cards.find((c) => c.card === CONFIRMED)?.answers);
  if (!parsed.success || !sameRef(parsed.data.focus, thread.estimand.focus)) return false;
  return terms.every((t) => parsed.data.terms.some((ref) => sameRef(ref, t.ref)));
}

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
