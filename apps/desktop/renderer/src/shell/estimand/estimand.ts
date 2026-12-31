// The Estimand page's domain (5.4): the terms built from the variable of interest it asks about, and how it says
// whether the estimand is planned or exploratory, worked out from log.jsonl alone, as the report's marking is.
import type { Dataset, LogEntry, Project, Thread, VariableRef } from '@ceteris/contracts';
import { columnName, copiedFrom, estimandMarking, retypedVariables, variableName } from '@ceteris/project';
import { formatPercent } from '../../ui/format';
import { groupWords, recipeWords, variablesOf, type Variable } from '../../workflows/regression/model/terms/recipes';
import type { Words } from '../../ui/name';
import { builtWords } from '../datasets/builtFrom';
import { datasetLabel } from '../tree';

/**
 * A term the page lists as built from the variable of interest: its name in the frame, and why, where that is known.
 * releasable: the data show it only by nesting, so the user may release it (5.1).
 */
export type BuiltTerm = { name: string; ref: VariableRef; reason: Words; releasable: boolean };

/** The releasable columns, each with null when its own release shows it, else the column it stays hidden with. */
export type Releasable = ReadonlyMap<string, string | null>;

/**
 * Which releasable columns a release of their own shows (hiddenWith: the hidden set after releasing one column). One
 * that stays hidden is hidden with a parent whose release shows it, else with another column like it, as a nested
 * rename pair is: it then offers no tick, which keeps both hidden (shortcut: no joint release, add one if Owen asks).
 */
export async function parents(releasable: readonly string[], hiddenWith: (column: string) => Promise<ReadonlySet<string>>): Promise<Releasable> {
  const after = new Map(await Promise.all(releasable.map(async (c) => [c, await hiddenWith(c)] as const)));
  const own = releasable.filter((c) => !after.get(c)?.has(c));
  const ownParent = (c: string) => own.find((p) => !after.get(p)?.has(c));
  const parent = (c: string) => ownParent(c) ?? releasable.find((p) => p !== c && !own.includes(p) && !ownParent(p));
  const found = new Map<string, string | null>();
  for (const c of releasable) {
    const p = own.includes(c) ? null : parent(c);
    // One with neither stays off the map, so it reads as found in the data, with no tick.
    if (p !== undefined) found.set(c, p);
  }
  return found;
}

/**
 * What the app knows is built from the variable of interest (focus, its frame name), from rule 5's hidden set: terms
 * built in Ceteris first, then loaded columns in file order, each by its recorded recipe, else as the data showed it.
 */
export function builtTerms(dataset: Dataset, focus: string, hidden: ReadonlySet<string>, releasable: Releasable = new Map()): BuiltTerm[] {
  const variables = variablesOf(dataset).filter((v) => v.name !== focus && hidden.has(v.name));
  return [...variables.filter((v) => v.kind === 'built'), ...variables.filter((v) => v.kind !== 'built')].map((v) => {
    const parent = releasable.get(v.name);
    if (parent === null) return { name: v.name, ref: v.ref, reason: ['every value falls inside one group of ', { name: focus }], releasable: true };
    return { name: v.name, ref: v.ref, reason: parent === undefined ? reasonOf(dataset, v, hidden) : ['hidden with ', { name: parent }], releasable: false };
  });
}

function reasonOf(dataset: Dataset, v: Variable, hidden: ReadonlySet<string>): Words {
  if (v.recipe) {
    const { ref, recipe } = v;
    const dummy = recipe.kind === 'dummies' && 'dummy' in ref && recipe.params.dummies.find((d) => d.id === ref.dummy);
    return dummy ? groupWords(recipe.inputs, dummy.values) : recipeWords(recipe);
  }
  const column = 'column' in v.ref ? v.ref.column : v.name;
  const current = dataset.meta.columns.find((c) => c.name === column)?.recipe;
  const before = dataset.recipeHistory.filter((h) => h.column === column).map((h) => h.recipe).reverse();
  const recorded = [current, ...before].find((r) => r?.inputs.some((input) => hidden.has(columnName(input, dataset.clean))));
  return recorded ? builtWords(recorded) : ['found in the data'];
}

export type MarkingNote = { exploratory: boolean; icon: 'compass' | 'copy' | 'check'; text: string };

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
 * The calm note until the first estimate fixes the estimand: planned or exploratory, and why. null while it has no
 * dataset, which the marking depends on.
 */
export function markingNote(project: Project, log: LogEntry[], thread: Thread): MarkingNote | null {
  const marking = estimandMarking(log, thread.id);
  const copy = copiedFrom(log, thread.id);
  const source = project.threads.find((t) => t.id === copy?.from);
  const from = copy && source && { ...source, dataset: copy.dataset };
  const carried = from ? copied(project, thread, from) : '';
  const here = datasetName(project, thread.dataset);
  const there = datasetName(project, from?.dataset ?? null);
  const after = (text: string) => [text, carried].filter(Boolean).join(' ');
  if (marking.kind === 'exploratory') {
    if ('after' in marking) {
      return { exploratory: true, icon: 'compass', text: after(`This estimand’s question, outcome, variable of interest and dataset weren’t all set for good before you saw the result of ${quoted(project, marking.after)}. The report will say so, and nothing is blocked.`) };
    }
    return {
      exploratory: true,
      icon: 'compass',
      text: after(
        `Copied from ${quoted(project, marking.overlap.from)} and asked on data that shares ${formatPercent(marking.overlap.share)} of its rows with ${there}, more than 10 percent, so it is no fresh test. The report will say so, and nothing is blocked.`,
      ),
    };
  }
  if ('uncompared' in marking) {
    return {
      exploratory: false,
      icon: 'copy',
      text: after(`Copied from ${quoted(project, marking.uncompared.from)} on ${there}. Their rows couldn't be compared, so this estimand counts as planned, and the report says so.`),
    };
  }
  if (thread.dataset === null) return null;
  if (!from || from.dataset === null) {
    // Estimated, the page shows this note only when the project lost the run, which settled it whatever was still missing.
    if (log.some((e) => e.type === 'run' && e.threadId === thread.id)) {
      return { exploratory: false, icon: 'check', text: 'This estimand counts as planned, going by the log: its first estimate and every change since.' };
    }
    const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
    const set = Boolean(thread.estimand.text && thread.estimand.outcome && thread.estimand.focus && dataset && retypedVariables(dataset, thread.estimand).length === 0);
    return {
      exploratory: false,
      icon: 'check',
      text: set
        ? `This estimand counts as planned: its question, outcome and variable of interest were set before the result of any other estimand on ${here} was seen.`
        : `This estimand counts as planned if you set its question, outcome and variable of interest before you see the result of another estimand on ${here}.`,
    };
  }
  const share = sharedRows(project, thread.dataset, from.dataset);
  const shares = typeof share === 'number' ? ` ${here} shares ${formatPercent(share)} of its rows with ${there}, so` : ' So';
  return { exploratory: false, icon: 'copy', text: after(`Copied from ${quoted(project, from.id)} on ${there}.${shares} this estimand counts as planned.`) };
}
