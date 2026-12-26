// The user's own in a waiting suggestion's place (P3.3): the by-hand operations drop the suggestions they fill.
import type { Cell, CleanBlock, Dataset, LogEntry, Project, Suggestion, SuggestionKind, Thread } from '@ceteris/contracts';
import { confirmed, datasetOf, sameValue, threadOf, unchanged, type Change } from './project';
import { waysToHave } from './term-forms';
import { builtFrom, columnName, datasetColumns, variableName } from './variables';

export type SuggestionOf<Kind extends SuggestionKind> = Extract<Suggestion, { target: { kind: Kind } }>;
type FieldName = SuggestionOf<'estimandField'>['target']['field'];
// The kind sits inside target, so a check of it alone doesn't narrow the value.
export const isKind = <Kind extends SuggestionKind>(one: Suggestion, kind: Kind): one is SuggestionOf<Kind> => one.target.kind === kind;
export const isField = <Field extends FieldName>(one: Suggestion, field: Field): one is Extract<SuggestionOf<'estimandField'>, { target: { field: Field } }> =>
  isKind(one, 'estimandField') && one.target.field === field;

export const became = ({ id, askId, target }: Suggestion, how: Extract<LogEntry, { type: 'suggestion' }>['became'], now: string): LogEntry => ({
  type: 'suggestion',
  at: now,
  suggestionId: id,
  askId,
  kind: target.kind,
  became: how,
});

/** Drops the suggestions, each logged as replaced by the user's own. */
function drop({ project, entries }: Change, gone: Suggestion[], now: string): Change {
  if (gone.length === 0) return { project, entries };
  return {
    project: { ...project, suggestions: project.suggestions.filter((s) => !gone.includes(s)) },
    entries: [...entries, ...gone.map((s) => became(s, 'replaced', now))],
  };
}

/** A by-hand change with every waiting suggestion whose place it filled dropped; before: the project it was made on. */
export const replacing = (before: Project, change: Change, now: string): Change =>
  drop(change, change.project.suggestions.filter((s) => fills(before, change.project, s)), now);

function fills(before: Project, after: Project, one: Suggestion): boolean {
  const { target } = one;
  switch (target.kind) {
    case 'description':
    case 'type':
    case 'builtFrom': {
      const field = ({ description: 'description', type: 'kind', builtFrom: 'recipe' } as const)[target.kind];
      const [was, is] = [before, after].map((p) => datasetOf(p, target.dataset).meta.columns.find((c) => c.name === target.column)?.[field]);
      return is !== undefined && !sameValue(was, is);
    }
    case 'finding':
    case 'block':
      return !handles(datasetOf(before, target.dataset), target.finding) && handles(datasetOf(after, target.dataset), target.finding);
    case 'estimandField': {
      const [was, is] = [threadOf(before, target.threadId), threadOf(after, target.threadId)];
      if (isField(one, 'builtFromFocus')) {
        const { column } = one.value;
        return (!confirmed(was) && confirmed(is)) || (!recorded(before, is, column) && recorded(after, is, column));
      }
      return target.field !== 'builtFromFocus' && is.estimand[target.field] !== null && !sameValue(was.estimand[target.field], is.estimand[target.field]);
    }
    case 'question':
      return !threadOf(before, target.threadId).estimand.text.trim() && threadOf(after, target.threadId).estimand.text.trim() !== '';
    case 'candidate': {
      const named = (project: Project) => isKind(one, 'candidate') && candidateNames(threadOf(project, target.threadId), target.card).includes(nameKey(one.value.name));
      return !named(before) && named(after);
    }
    // A term's place is the equation, which only the screen and a run hold: see replacedInEquation. By hand a card is
    // answered or a design changed, never a point or a concern written (rule 7).
    case 'term':
    case 'point':
    case 'concern':
      return false;
  }
}

/** The health finding's key for a code in a loaded column. */
export const codeKey = (column: string, value: Cell): string => `code:${column}:${String(value)}`;

/** Whether an enabled block does what the finding's own would. */
function handles({ meta, clean }: Dataset, finding: string): boolean {
  const marks = (block: CleanBlock, i: number) => {
    if (!block.enabled || block.kind !== 'markMissing') return false;
    const marked = meta.columns.filter((c) => block.params.columns.includes(columnName(c.name, clean.slice(0, i))));
    return marked.some(({ name }) => block.params.values.some((value) => codeKey(name, value) === finding));
  };
  return finding === 'duplicates' ? clean.some((b) => b.enabled && b.kind === 'dropDuplicates') : clean.some(marks);
}

/** Whether the column is recorded as built from the estimand's variable of interest. */
function recorded(project: Project, { dataset, estimand }: Thread, column: string): boolean {
  const own = dataset === null ? undefined : datasetOf(project, dataset);
  const focus = own && estimand.focus && variableName(estimand.focus, own.clean, own.terms);
  return focus ? builtFrom(focus, own.terms, datasetColumns(own, own.clean)).has(columnName(column, own.clean)) : false;
}

export const nameKey = (name: string) => name.trim().toLowerCase();

/** The candidates an omitted variables card names, as nameKey writes them. */
export function candidateNames({ cards }: Thread, card: string): string[] {
  const candidates = cards.find((c) => c.card === card)?.answers.candidates;
  return Array.isArray(candidates) ? candidates.flatMap((c: unknown) => (typeof c === 'object' && c !== null && 'name' in c && typeof c.name === 'string' ? [nameKey(c.name)] : [])) : [];
}

/**
 * Drops the suggested terms the user has put in the equation themselves. terms: the equation's, which only the screen holds
 * until it is estimated; recordRun and claimRun call it with the run's own and the frame that names them.
 */
export function replacedInEquation(
  project: Project,
  { threadId, terms, now, frame }: { threadId: string; terms: string[]; now: string; frame?: Pick<Dataset, 'clean' | 'terms'> },
): Change {
  const hash = threadOf(project, threadId).dataset;
  if (hash === null) return unchanged(project);
  const dataset = { ...datasetOf(project, hash), ...frame };
  const placed = project.suggestions.filter(
    (one) => isKind(one, 'term') && one.target.threadId === threadId && waysToHave(dataset, one.value).some((names) => names.every((name) => terms.includes(name))),
  );
  return drop(unchanged(project), placed, now);
}
