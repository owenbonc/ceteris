// The asks of Claude (P3.2, P3.10): what each job is sent, of the project and the engine's agentSummary, with a card's own
// wording from the screen it is asked from, and what its answer becomes on the project.
import {
  ASK_CARDS,
  ASK_COUNTS,
  ASK_LIMITS,
  columnRecipe,
  type AgentSummary,
  type AgentSummaryRequest,
  type AskAnswer,
  type AskCard,
  type AskEnd,
  type AskJob,
  type AskRequest,
  type AskTerm,
  type CardOf,
  type Cell,
  type ColumnKind,
  type ColumnMeta,
  type ColumnRecipe,
  type Dataset,
  type Panel,
  type Project,
  type Suggestion,
  type SuggestionKind,
  type SuggestionTarget,
  type TermRecipe,
  type VariableRef,
} from '@ceteris/contracts';
import { draftOf, panelNow, panelOf, type ModelDraft } from './panel';
import { confirmed, datasetOf, estimated, runOf, sameValue, threadOf, unchanged, type Change } from './project';
import { builtFrom, columnName, datasetColumns, frameOf, isNumberKind, refOf, termNames, variableName } from './variables';

/**
 * A card's question as the app words it. key: the field of the card's stored answers (thread.cards) that holds what the
 * user said and, when the card asks it of several things, a colon and which: "cut", "recorded:educ", "only:nearc4".
 */
export type AskedQuestion = { key: string; question: string };
/** choices: the app's words for the answers it offers, by the value stored; without them an answer reads as stored. */
export type ReviewedQuestion = AskedQuestion & { choices?: Record<string, string> };

/**
 * What an ask is about: where it is asked, and only what the project doesn't hold. draft: the model being built; runId:
 * the run on screen; controls: how the bad-control card groups the run's terms, under the names it was estimated with, by
 * the card's own key for each row; name and questions: a card's wording. A review's answers and "Why?" lines come from
 * thread.cards.
 */
export type AskSubject =
  | { job: 'columns' | 'findings'; dataset: string }
  | { job: 'estimand' | 'questions'; threadId: string }
  | { job: 'terms'; threadId: string; draft: ModelDraft }
  | { job: 'omitted'; threadId: string; card: CardOf<'omitted'>; runId: string }
  | { job: 'badControls'; threadId: string; card: CardOf<'badControls'>; runId: string; controls: { key: string; terms: string[] }[] }
  | { job: 'points'; threadId: string; card: CardOf<'points'>; runId: string; name: string; questions: AskedQuestion[] }
  | { job: 'review'; threadId: string; runId: string; cards: { card: AskCard; name: string; questions: ReviewedQuestion[] }[] };

const cut = (text: string, most: number) => Array.from(text).slice(0, most).join('');
/** A label or a code as an ask carries it. */
const cellText = (value: Cell) => cut(String(value), ASK_LIMITS.name);

function once<T>(items: T[], by: (item: T) => unknown = (item) => item): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = JSON.stringify(by(item));
    return !seen.has(key) && seen.add(key);
  });
}

/**
 * The dataset an ask is about, for a run as its snapshots built it, which names the model's variables. panel: the one the
 * model stands on, in the frame's names.
 */
type Data = { frame: Dataset; panel: Panel | null };

function threadData(project: Project, threadId: string): Data {
  const { dataset } = threadOf(project, threadId);
  if (dataset === null) throw new Error(`Estimand ${threadId} has no dataset to ask about.`);
  const frame = datasetOf(project, dataset);
  return { frame, panel: panelNow(frame) };
}

type DesignSubject = Extract<AskSubject, { draft: unknown } | { runId: unknown }>;
const isDesign = (subject: AskSubject): subject is DesignSubject => 'draft' in subject || 'runId' in subject;

/** The model a job is about: the draft, or the run's under the names it was estimated with. */
function designOf(project: Project, subject: DesignSubject): Data & { model: ModelDraft } {
  const data = threadData(project, subject.threadId);
  if (subject.job === 'terms') return { ...data, model: subject.draft };
  const run = runOf(project, subject.threadId, subject.runId);
  const frame = frameOf(project, data.frame, run);
  return { frame, panel: panelOf(frame, run.spec), model: draftOf(run.spec) };
}

function dataOf(project: Project, subject: AskSubject): Data & { model?: ModelDraft } {
  if ('dataset' in subject) {
    const frame = datasetOf(project, subject.dataset);
    return { frame, panel: panelNow(frame) };
  }
  return isDesign(subject) ? designOf(project, subject) : threadData(project, subject.threadId);
}

function refIn(frame: Dataset, name: string): VariableRef {
  const ref = refOf(name, frame.meta.columns, frame.clean, frame.terms);
  if (!ref) throw new Error(`The dataset has no variable ${name}.`);
  return ref;
}

const recipeIn = (frame: Dataset, ref: VariableRef): TermRecipe | undefined => ('term' in ref ? frame.terms.find((r) => r.id === ref.term) : undefined);

/** The loaded columns a variable names through every recipe inside it, one as often as it is named. */
const columnsIn = (frame: Dataset, ref: VariableRef): string[] =>
  'column' in ref ? [ref.column] : (recipeIn(frame, ref)?.inputs.flatMap((input) => columnsIn(frame, refIn(frame, input))) ?? []);

const ivOf = ({ estimator }: Pick<ModelDraft, 'estimator'>) => (typeof estimator === 'object' ? estimator : null);

const valuesOf = (recipe: TermRecipe, ref: VariableRef): Cell[] =>
  (recipe.kind === 'dummies' && 'term' in ref && recipe.params.dummies.find((d) => d.id === ref.dummy)?.values) || [];

/** What to ask agentSummary for: the job's level and its columns, 500 at most, in the order the ask numbers them. */
export function summaryRequest(project: Project, subject: AskSubject): AgentSummaryRequest {
  const { frame, panel, model } = dataOf(project, subject);
  const estimand = 'threadId' in subject ? threadOf(project, subject.threadId).estimand : null;
  const iv = model && ivOf(model);
  const names = [
    ...(panel ? [panel.unit, panel.time] : []),
    ...(subject.job === 'review' && model?.se.se === 'cluster' ? [model.se.clusterBy] : []),
    ...(iv ? [iv.endogenous, ...iv.instruments] : []),
    ...(model?.regressors ?? []),
  ].filter((name) => name !== null);
  // What the request itself names comes first, so a wide dataset doesn't leave it out.
  const own = [estimand?.outcome, estimand?.focus, ...names.map((name) => refIn(frame, name))].flatMap((ref) => (ref ? columnsIn(frame, ref) : []));
  const kinds = new Map(frame.meta.columns.map(({ name, kind }) => [name, kind]));
  const columns = [...new Set([...own, ...kinds.keys()])].flatMap((column) => {
    const kind = kinds.get(column);
    return kind ? [{ column, kind }] : [];
  });
  return { level: 'dataset' in subject ? 'summaries' : 'meaning', columns: columns.slice(0, ASK_LIMITS.columns) };
}

type Form<Part> =
  | { kind: 'log' | 'square' | 'cube' | 'rescale'; of: [Part] }
  | { kind: 'interaction'; of: [Part, Part] }
  | { kind: 'dummy'; where: { of: Part; is: string | null }[] };

/** A recipe as an ask words it, its inputs being parts; categories: a dummy's, one for each part. */
function formOf<Part>(recipe: ColumnRecipe | TermRecipe, parts: Part[], categories: (string | null)[]): Form<Part> | null {
  const [a, b] = parts;
  if (a === undefined) return null;
  switch (recipe.kind) {
    case 'power':
      return { kind: recipe.params.power === 2 ? 'square' : 'cube', of: [a] };
    case 'log':
    case 'rescale':
      return { kind: recipe.kind, of: [a] };
    case 'interaction':
      return b === undefined ? null : { kind: recipe.kind, of: [a, b] };
    case 'dummies':
      return { kind: 'dummy', where: parts.map((of, i) => ({ of, is: categories[i] ?? null })) };
    case 'other':
      return null;
  }
}

const HAS_LABELS: ColumnKind[] = ['categorical', 'text', 'binary'];
const HAS_MEAN: ColumnKind[] = ['numeric', 'log'];

/** The columns a request carries, and its ways of naming them; frame: as Data's. */
function carrier(frame: Dataset, summary: AgentSummary) {
  const ids = new Map(summary.columns.map(({ column }, i) => [column, `c${String(i + 1)}`]));
  const metas = new Map(frame.meta.columns.map((c) => [c.name, c]));
  const labels = new Map(summary.columns.map((c) => [c.column, HAS_LABELS.includes(metas.get(c.column)?.kind ?? 'numeric') ? c.labels : undefined]));
  // A category under 10 rows is no label, so it goes unnamed (rule 1).
  const category = (column: string | undefined, value: Cell | undefined): string | null =>
    column !== undefined && value !== undefined && labels.get(column)?.some((label) => String(label) === String(value)) ? cellText(value) : null;

  function madeFrom(recipe: ColumnRecipe | undefined) {
    const of = recipe?.inputs.flatMap((input) => ids.get(input) ?? []) ?? [];
    if (!recipe || of.length === 0) return {};
    const whole = of.length === recipe.inputs.length && of.length <= ASK_LIMITS.inputs;
    const values = recipe.kind === 'dummies' ? recipe.params.values : [];
    const form = whole ? formOf(recipe, of, recipe.inputs.map((input, i) => category(input, values[i]))) : null;
    return { builtFrom: form ?? { kind: 'other' as const, of } };
  }

  /** null: the variable names a column the request doesn't carry, or more of them than one term may. */
  function term(ref: VariableRef): AskTerm | null {
    if ('column' in ref) return ids.get(ref.column) ?? null;
    const recipe = recipeIn(frame, ref);
    const parts = recipe && partsOf(recipe, ref);
    if (!parts) return null;
    const values = valuesOf(recipe, ref);
    return formOf(recipe, parts, recipe.inputs.map((input, i) => {
      const of = refIn(frame, input);
      return category('column' in of ? of.column : undefined, values[i]);
    }));
  }
  function partsOf(recipe: TermRecipe, ref: VariableRef): AskTerm[] | null {
    const parts = recipe.inputs.flatMap((input) => term(refIn(frame, input)) ?? []);
    return parts.length === recipe.inputs.length && columnsIn(frame, ref).length <= ASK_LIMITS.inputs ? parts : null;
  }

  /** The frame's variables of these names, a whole set of dummies as one term, none twice. */
  function terms(names: string[], most: number): AskTerm[] {
    const sent = names.flatMap((name) => {
      const ref = refIn(frame, name);
      const recipe = recipeIn(frame, ref);
      if (recipe?.kind !== 'dummies' || !termNames(recipe).every((dummy) => names.includes(dummy))) return term(ref) ?? [];
      const of = partsOf(recipe, ref);
      return of ? [{ kind: recipe.kind, of }] : [];
    });
    return once(sent).slice(0, most);
  }

  const columns = summary.columns.map(({ column, name }, i) => {
    const meta = metas.get(column);
    if (!meta) throw new Error('The summary is of another dataset’s columns.');
    const held = labels.get(column);
    return {
      id: `c${String(i + 1)}`,
      name: cut(name, ASK_LIMITS.name),
      type: meta.kind,
      ...(meta.description !== undefined && { description: cut(meta.description, ASK_LIMITS.description) }),
      ...madeFrom(meta.recipe),
      ...(held && { labels: once(held.map(cellText)) }),
    };
  });
  const idOf = (name: string) => {
    const ref = refIn(frame, name);
    return 'column' in ref ? ids.get(ref.column) : undefined;
  };
  return { ids, columns, term, terms, idOf };
}
type Carrier = ReturnType<typeof carrier>;

/** The summary's codes an ask carries, in its order. */
const sentCodes = (summary: AgentSummary) =>
  summary.level === 'meaning'
    ? []
    : once(
        summary.codes.filter(({ column }) => summary.columns.some((c) => c.column === column)),
        ({ column, value }) => [column, cellText(value)],
      ).slice(0, ASK_LIMITS.codes);

// A built term's default name can hold what the request withholds of its recipe: a category, or a rescale's factor.
const isNameless = (term: AskTerm): boolean =>
  typeof term !== 'string' && (term.kind === 'rescale' || (term.kind === 'dummy' ? term.where.some(({ of, is }) => is === null || isNameless(of)) : term.of.some(isNameless)));

/**
 * The app's words with each variable they name as the request has it: a column whose name may be data by its place, one the
 * request doesn't carry as a column, since only the engine knows which names may be data, and a built term whose name may
 * hold either, or what the request withholds of its recipe, by its columns (rule 1).
 */
function worded(frame: Dataset, summary: AgentSummary, { term }: Carrier): (words: string) => string {
  const sent = new Map(summary.columns.map(({ column, name }) => [column, name]));
  const all = frame.meta.columns.map(({ name }) => ({ name, now: columnName(name, frame.clean), word: sent.get(name) ?? 'a column' }));
  const now = new Map(all.map((column) => [column.now, column.word]));
  const names = new Map([...all.map(({ name, word }): [string, string] => [name, word]), ...now]);
  for (const built of frame.terms.flatMap(termNames)) {
    const ref = refIn(frame, built);
    const carried = term(ref);
    const from = [...new Set(columnsIn(frame, ref))].map((column) => columnName(column, frame.clean));
    const asIs = carried !== null && !isNameless(carried) && from.every((column) => now.get(column) === column);
    names.set(built, asIs ? built : `a variable built from ${from.map((column) => now.get(column) ?? 'a column').join(' and ')}`);
  }
  const any = [...names.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${any.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  return (words) => words.replace(pattern, (name) => names.get(name) ?? name);
}

const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined);
const itemsOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const said = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** What the user said to a card's question, by its key, and their "Why?" line, from where that card keeps them. */
function storedAnswer({ frame, model }: { frame: Dataset; model: ModelDraft }, card: AskCard, answers: unknown, key: string): { answer: string | null; why: string | null } {
  const [field = '', ...rest] = key.split(':');
  const which = rest.join(':');
  const from = (holder: unknown) => ({ answer: said(fieldOf(holder, field)), why: said(fieldOf(holder, `${field}Why`)) });
  if (rest.length === 0) return from(answers);
  if (ASK_CARDS.omitted.safeParse(card).success) return from(itemsOf(fieldOf(answers, 'candidates')).find((c) => fieldOf(c, 'name') === which));
  if (ASK_CARDS.badControls.safeParse(card).success) return from(fieldOf(fieldOf(answers, 'controls'), which));
  const iv = ivOf(model);
  if (card === 'iv4' && iv) {
    const about = { instrument: refIn(frame, which), endogenous: refIn(frame, iv.endogenous) };
    return from(itemsOf(fieldOf(answers, 'instruments')).find((a) => sameValue({ instrument: fieldOf(a, 'instrument'), endogenous: fieldOf(a, 'endogenous') }, about)));
  }
  return { answer: said(fieldOf(fieldOf(answers, field), which)), why: null };
}

/** What a request can't go without. */
function needed<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('The model names more columns than Claude can be sent.');
  return value;
}

function estimatorOf(estimator: Exclude<ModelDraft['estimator'], null>, frame: Dataset, { term, terms }: Carrier) {
  if (typeof estimator === 'string') return { kind: estimator };
  const instruments = terms(estimator.instruments, ASK_LIMITS.instruments);
  needed(instruments[0]);
  return { kind: estimator.kind, endogenous: needed(term(refIn(frame, estimator.endogenous))), instruments };
}

/** The job's request; summary: agentSummary's answer to summaryRequest, whose nth column is `c<n>` and nth code `f<n>`. */
export function buildAsk(project: Project, { subject, summary }: { subject: AskSubject; summary: AgentSummary }): AskRequest {
  const { frame, panel } = dataOf(project, subject);
  const carried = carrier(frame, summary);
  const { ids, columns, term, terms, idOf } = carried;
  const unit = panel && idOf(panel.unit);
  const dataset = {
    rows: frame.meta.rows,
    ...(frame.meta.source !== undefined && { source: cut(frame.meta.source, ASK_LIMITS.description) }),
    ...(unit && { panel: { unit, time: (panel.time !== null && idOf(panel.time)) || null } }),
  };

  if ('dataset' in subject) {
    if (summary.level !== 'summaries') throw new Error(`${subject.job} is asked with summaries.`);
    const summarised = summary.columns.flatMap(({ missing, distinct, mean, sd }, i) => {
      const column = columns[i];
      if (!column) return [];
      const numbers = { missing, ...(distinct !== undefined && { distinct }) };
      return HAS_MEAN.includes(column.type) ? { ...column, ...numbers, ...(mean !== undefined && { mean }), ...(sd !== undefined && { sd }) } : { ...column, ...numbers };
    });
    const codes = sentCodes(summary).map(({ column, value, share }, i) => ({ id: `f${String(i + 1)}`, column: needed(ids.get(column)), code: cellText(value), share }));
    const sent = { dataset, columns: summarised, codes, duplicates: summary.duplicates };
    return subject.job === 'columns' ? { job: 'columns', ...sent } : { job: 'findings', ...sent };
  }

  // Rule 4: a modelling job is sent no number from the data.
  if (summary.level !== 'meaning') throw new Error(`${subject.job} is asked with no number from the data.`);
  const { estimand, cards } = threadOf(project, subject.threadId);
  const chosen = {
    outcome: estimand.outcome && term(estimand.outcome),
    focus: estimand.focus && term(estimand.focus),
    unit: cut(estimand.unit?.trim() ?? '', ASK_LIMITS.name) || null,
    reading: estimand.reading,
  };
  if (subject.job === 'questions') return { job: 'questions', dataset, columns, estimand: chosen };
  const about = { dataset, columns, estimand: { question: cut(estimand.text, ASK_LIMITS.question), ...chosen } };
  if (!isDesign(subject)) return { job: 'estimand', ...about };

  const { model } = designOf(project, subject);
  const equation = terms(model.regressors, ASK_LIMITS.terms);
  // Only a panel leaves its user an estimator to choose (P2.2).
  const estimator = model.estimator ?? (panel ? null : 'ols');
  if (subject.job === 'terms') return { job: 'terms', ...about, model: { estimator: estimator && estimatorOf(estimator, frame, carried), terms: equation } };
  const design = { ...about, model: { estimator: estimatorOf(needed(estimator), frame, carried), terms: equation } };

  const inWords = worded(frame, summary, carried);
  const asked = (questions: AskedQuestion[]) => questions.slice(0, ASK_LIMITS.questions).map(({ question }, i) => ({ id: `q${String(i + 1)}`, question: cut(inWords(question), ASK_LIMITS.description) }));
  switch (subject.job) {
    case 'omitted':
      return { job: 'omitted', ...design };
    case 'badControls': {
      const controls = subject.controls.slice(0, ASK_LIMITS.terms).map((control, i) => {
        const other = control.terms.find((name) => !model.regressors.includes(name));
        if (other !== undefined) throw new Error(`${other} is no term of the run.`);
        const own = terms(control.terms, ASK_LIMITS.terms);
        needed(own[0]);
        return { id: `t${String(i + 1)}`, terms: own };
      });
      return { job: 'badControls', ...design, controls };
    }
    case 'points':
      return { job: 'points', ...design, card: { card: subject.card, name: cut(subject.name, ASK_LIMITS.name), questions: asked(subject.questions) } };
    case 'review': {
      const { se } = model;
      const reviewed = subject.cards.slice(0, ASK_LIMITS.cards).map(({ card, name, questions }) => {
        const answers = cards.find((c) => c.card === card)?.answers;
        return {
          card,
          name: cut(name, ASK_LIMITS.name),
          questions: asked(questions).map((question, i) => {
            const { key = '', choices = {} } = questions[i] ?? {};
            const { answer, why } = storedAnswer({ frame, model }, card, answers, key);
            const text = answer !== null && inWords(Object.hasOwn(choices, answer) ? (choices[answer] ?? '') : answer);
            return { ...question, answer: text ? cut(text, ASK_LIMITS.question) : null, ...(why !== null && { why: cut(inWords(why), ASK_LIMITS.question) }) };
          }),
        };
      });
      return { job: 'review', ...design, se: se.se === 'cluster' ? { type: se.se, by: needed(idOf(se.clusterBy)) } : { type: se.se }, cards: reviewed };
    }
  }
}

/** An answer's suggestion before it has its ids. */
type Read<One = Suggestion> = One extends Suggestion ? Omit<One, 'id' | 'askId'> : never;
type AnswerTo<Job extends AskJob> = Extract<AskAnswer, { job: Job }>;
type Because = Pick<Suggestion, 'reason' | 'confidence'>;
const because = ({ reason, confidence }: Because): Because => ({ reason: words(reason, ASK_LIMITS.question), confidence });

/** Claude's text, cut to its length; it stays characters, whatever markup it holds (P3.10). */
const words = (text: string, most: number) => cut(text.trim(), most);

/** Every suggestion comes with its reason (P3.0). */
const reasoned = (read: Read[]) => read.filter(({ reason }) => reason !== '');
/** One suggestion for each place, the first Claude gave. */
const onePerPlace = (read: Read[]) => once(reasoned(read), ({ target }) => target);
/** A list's suggestions up to its job's count, the first Claude gave, no two alike. */
const upTo = (most: number, read: Read[]) => once(reasoned(read), ({ target, value }) => [target, value]).slice(0, most);

const itemAt = <T>(id: string, sent: { id: string }[], items: T[]): T | undefined => items[sent.findIndex((one) => one.id === id)];

/** The dataset's columns by the ids an ask gave them; undefined for an id it didn't carry. */
const columnsById =
  (dataset: Dataset, request: AskRequest, summary: AgentSummary) =>
  (id: string): ColumnMeta | undefined => {
    const name = itemAt(id, request.columns, summary.columns)?.column;
    return dataset.meta.columns.find((c) => c.name === name);
  };
type ColumnById = ReturnType<typeof columnsById>;

/** An id's column by its loaded name; null: the ask carried none, or the dataset no longer has it. */
const namesOf = (ids: string[], columnOf: ColumnById): string[] | null => {
  const names = ids.flatMap((id) => columnOf(id)?.name ?? []);
  return names.length === ids.length && new Set(names).size === names.length ? names : null;
};

type BuiltAnswer = AnswerTo<'columns'>['builtFrom'][number];

/** The recipe an answer names (5.1), or null when it makes none. */
function recipeOf({ form, of, factor, categories }: BuiltAnswer, columnOf: ColumnById, summary: AgentSummary): ColumnRecipe | null {
  const inputs = namesOf(of, columnOf);
  const recipe = (kind: ColumnRecipe['kind'], params: object) => columnRecipe.safeParse({ kind, inputs, params }).data ?? null;
  switch (form) {
    case 'square':
    case 'cube':
      return recipe('power', { power: form === 'square' ? 2 : 3 });
    case 'rescale':
      // By 1 it would be the column itself.
      return Number(factor) === 1 ? null : recipe(form, { factor: Number(factor) });
    case 'dummy': {
      const values = categories.map((category, i) => {
        const held = summary.columns.find((c) => c.column === inputs?.[i])?.labels?.filter((label) => cellText(label) === category) ?? [];
        return held.length === 1 ? held[0] : undefined;
      });
      return recipe('dummies', { values });
    }
    case 'log':
    case 'interaction':
    case 'other':
      return recipe(form, {});
  }
}

function readColumns({ meta }: Dataset, answer: AnswerTo<'columns'>, columnOf: ColumnById, summary: AgentSummary): Read[] {
  const on = <Kind extends 'description' | 'type' | 'builtFrom'>(kind: Kind, column: ColumnMeta) => ({ kind, dataset: meta.hash, column: column.name });
  // shortcut: numbers held as text show only by a label or the column's type; the engine would say it of every column.
  const holdsNumbers = ({ name, kind }: ColumnMeta) => isNumberKind(kind) || (summary.columns.find((c) => c.column === name)?.labels?.some((label) => typeof label === 'number') ?? false);
  return onePerPlace([
    ...answer.descriptions.flatMap((said): Read[] => {
      const column = columnOf(said.column);
      const value = words(said.description, ASK_LIMITS.description);
      return column && !column.description?.trim() && value ? [{ target: on('description', column), value, ...because(said) }] : [];
    }),
    ...answer.types.flatMap((said): Read[] => {
      const column = columnOf(said.column);
      // A log column's type is its recipe's, which the user named.
      if (!column || column.kind === 'log' || column.kind === said.type || (isNumberKind(said.type) && !holdsNumbers(column))) return [];
      return [{ target: on('type', column), value: said.type, ...because(said) }];
    }),
    ...answer.builtFrom.flatMap((said): Read[] => {
      const column = columnOf(said.column);
      const recipe = recipeOf(said, columnOf, summary);
      if (!column || column.recipe || !recipe || recipe.inputs.includes(column.name) || (recipe.kind === 'log' && !holdsNumbers(column))) return [];
      return [{ target: on('builtFrom', column), value: recipe, ...because(said) }];
    }),
  ]);
}

function readFindings({ meta, clean }: Dataset, answer: AnswerTo<'findings'>, request: Extract<AskRequest, { job: 'findings' }>, summary: AgentSummary, newId: () => string): Read[] {
  const on = { dataset: meta.hash };
  const block = () => ({ id: newId(), enabled: true });
  const handled = (column: string, value: Cell) =>
    clean.some((b, i) => b.enabled && b.kind === 'markMissing' && b.params.columns.includes(columnName(column, clean.slice(0, i))) && b.params.values.includes(value));
  const codes = once(answer.codes, ({ code }) => code).flatMap((said): Read[] => {
    const code = itemAt(said.code, request.codes, sentCodes(summary));
    if (!code || !meta.columns.some((c) => c.name === code.column) || handled(code.column, code.value)) return [];
    // The key the health check gives the finding.
    const finding = `code:${code.column}:${String(code.value)}`;
    const verdict: Read = { target: { kind: 'finding', ...on, finding }, value: said.verdict, ...because(said) };
    if (said.verdict === 'realValue') return [verdict];
    const params = { columns: [columnName(code.column, clean)], values: [code.value] };
    return [verdict, { target: { kind: 'block', ...on, finding }, value: { ...block(), kind: 'markMissing', params }, ...because(said) }];
  });
  const rows = answer.duplicates;
  if (!rows || !request.duplicates || clean.some((b) => b.enabled && b.kind === 'dropDuplicates')) return reasoned(codes);
  const finding = 'duplicates';
  const verdict: Read = { target: { kind: 'finding', ...on, finding }, value: rows.verdict, ...because(rows) };
  const drop: Read = { target: { kind: 'block', ...on, finding }, value: { ...block(), kind: 'dropDuplicates', params: {} }, ...because(rows) };
  return reasoned([...codes, verdict, ...(rows.verdict === 'sameRecord' ? [drop] : [])]);
}

/** The number column an id stands for, by its loaded name: the only columns the Estimand page offers (5.4). */
const numberColumn = (id: string, columnOf: ColumnById): string | undefined => {
  const column = columnOf(id);
  return column && isNumberKind(column.kind) ? column.name : undefined;
};

type Focus = { column: string } | { interaction: [string, string] };

/** The variable of interest an answer names: a number column, or the interaction of two; never the outcome's own columns. */
function focusOf(ids: string[], columnOf: ColumnById, outcome: string[]): Focus | null {
  const names = [...new Set(ids.map((id) => numberColumn(id, columnOf)))];
  const [a, b] = names;
  if (a === undefined || names.length !== ids.length || names.length > 2 || names.some((name) => name === undefined || outcome.includes(name))) return null;
  return b === undefined ? { column: a } : { interaction: [a, b] };
}

function readEstimand(project: Project, threadId: string, frame: Dataset, answer: AnswerTo<'estimand'>, columnOf: ColumnById, found: string[]): Read[] {
  const thread = threadOf(project, threadId);
  const { estimand } = thread;
  // The first estimate fixes the outcome, the variable of interest and the reading (5.4).
  const open = !estimated(project, threadId);
  const on = <Field extends string>(field: Field) => ({ kind: 'estimandField' as const, threadId, field });
  const fields: Read[] = [];

  const named = answer.outcome && numberColumn(answer.outcome.column, columnOf);
  const own = estimand.focus && columnsIn(frame, estimand.focus);
  if (answer.outcome && named && open && !estimand.outcome && !own?.includes(named)) fields.push({ target: on('outcome'), value: { column: named }, ...because(answer.outcome) });
  const outcome = estimand.outcome ? columnsIn(frame, estimand.outcome) : named ? [named] : [];
  const focus = answer.focus && open && !estimand.focus ? focusOf(answer.focus.columns, columnOf, outcome) : null;
  if (answer.focus && focus) fields.push({ target: on('focus'), value: focus, ...because(answer.focus) });
  const unit = words(answer.unit?.unit ?? '', ASK_LIMITS.name);
  if (answer.unit && unit && !estimand.unit?.trim()) fields.push({ target: on('unit'), value: unit, ...because(answer.unit) });
  if (answer.reading && open && !estimand.reading) fields.push({ target: on('reading'), value: answer.reading.reading, ...because(answer.reading) });

  const interest = own ?? (focus && ('column' in focus ? [focus.column] : focus.interaction));
  // No others is the user's own confirmation that there are none (P3.6).
  if (!interest || confirmed(thread)) return reasoned(fields);
  const name = variableName(estimand.focus ?? { column: interest[0] ?? '' }, frame.clean, frame.terms);
  const recorded = name === null || interest.length > 1 ? null : builtFrom(name, frame.terms, datasetColumns(frame, frame.clean));
  const others = answer.builtFromFocus.flatMap((said): Read[] => {
    const column = columnOf(said.column)?.name;
    if (column === undefined || outcome.includes(column) || interest.includes(column)) return [];
    const now = columnName(column, frame.clean);
    if (recorded?.has(now) || found.includes(now)) return [];
    return [{ target: on('builtFromFocus'), value: { column }, ...because(said) }];
  });
  return [...reasoned(fields), ...upTo(ASK_COUNTS.builtFromFocus, others)];
}

function readQuestions(project: Project, threadId: string, answer: AnswerTo<'questions'>, columnOf: ColumnById): Read[] {
  if (estimated(project, threadId) || threadOf(project, threadId).estimand.text.trim()) return [];
  const read = answer.questions.flatMap((said): Read[] => {
    const text = words(said.question, ASK_LIMITS.question);
    const outcome = numberColumn(said.outcome, columnOf);
    const focus = focusOf(said.focus, columnOf, outcome === undefined ? [] : [outcome]);
    return text && outcome !== undefined && focus ? [{ target: { kind: 'question', threadId }, value: { text, outcome: { column: outcome }, focus }, ...because(said) }] : [];
  });
  return upTo(ASK_COUNTS.questions, once(reasoned(read), ({ value }) => fieldOf(value, 'text')));
}

type DesignRequest = Extract<AskRequest, { model: unknown }>;

const columnsOf = (term: AskTerm): string[] => (typeof term === 'string' ? [term] : term.kind === 'dummy' ? term.where.flatMap(({ of }) => columnsOf(of)) : term.of.flatMap(columnsOf));

/**
 * The term with each of its columns read as `read` says, in the one shape every term that comes to the same has: a rescaled
 * variable is the variable, and a product's parts and a dummy's conditions have one order.
 */
function shaped(term: AskTerm, read: (column: string) => AskTerm): AskTerm {
  if (typeof term === 'string') return read(term);
  const inOrder = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  switch (term.kind) {
    case 'rescale':
      return shaped(term.of[0], read);
    case 'interaction': {
      const [a, b] = [shaped(term.of[0], read), shaped(term.of[1], read)];
      return { kind: term.kind, of: inOrder(a, b) < 0 ? [a, b] : [b, a] };
    }
    case 'dummy':
      return { kind: term.kind, where: term.where.map(({ of, is }) => ({ of: shaped(of, read), is })).sort(inOrder) };
    case 'dummies':
      return { kind: term.kind, of: term.of.map((of) => shaped(of, read)).sort(inOrder) };
    default:
      return { kind: term.kind, of: [shaped(term.of[0], read)] };
  }
}

/** The frame's variable of this name as a term of loaded columns, its categories the data's own; null: it has none. */
function termNamed(frame: Dataset, name: string): AskTerm | null {
  const ref = refOf(name, frame.meta.columns, frame.clean, frame.terms);
  if (!ref) return null;
  if ('column' in ref) return ref.column;
  const recipe = recipeIn(frame, ref);
  const parts = recipe?.inputs.flatMap((input) => termNamed(frame, input) ?? []) ?? [];
  return recipe && parts.length === recipe.inputs.length ? formOf(recipe, parts, valuesOf(recipe, ref).map(String)) : null;
}

/** These variables of the frame as terms, and each set of dummies that is whole among them. */
function termsNamed(frame: Dataset, names: string[]): AskTerm[] {
  const sets = frame.terms.flatMap((recipe): AskTerm[] => {
    if (recipe.kind !== 'dummies' || !termNames(recipe).every((dummy) => names.includes(dummy))) return [];
    return [{ kind: recipe.kind, of: recipe.inputs.flatMap((input) => termNamed(frame, input) ?? []) }];
  });
  return [...names.flatMap((name) => termNamed(frame, name) ?? []), ...sets];
}

/**
 * What the design leaves to add, by loaded names. offLimits: whether a column is one no control may be (P3.7, P2.3): the
 * outcome, the variable of interest, an instrument, the endogenous regressor or a column that is built from, or a column
 * built from one; an outcome or instrument that is another column's log, power or rescale stands for that column too.
 * found: as readAnswer's. holds: whether the design has the term already, built in Model or loaded.
 */
function designIn(project: Project, subject: DesignSubject, request: DesignRequest, columnOf: ColumnById, found: string[]) {
  const dataset = threadData(project, subject.threadId).frame;
  const { frame, model } = designOf(project, subject);
  const iv = ivOf(model);
  const sentIv = request.model.estimator?.kind === '2sls' ? request.model.estimator : null;
  // The model holds what the request had to cut; the request, what was renamed since the draft was asked about.
  const both = (sent: (AskTerm | null | undefined)[], names: string[]) => [
    ...sent.flatMap((term) => (term ? [shaped(term, (id) => columnOf(id)?.name ?? id)] : [])),
    ...termsNamed(frame, names).map((term) => shaped(term, (name) => name)),
  ];
  const outcome = both([request.estimand.outcome], [model.outcome]);
  const focus = both([request.estimand.focus], []);
  const endogenous = both([sentIv?.endogenous], iv ? [iv.endogenous] : []);
  const instruments = both(sentIv?.instruments ?? [], iv?.instruments ?? []);
  const terms = both(request.model.terms, model.regressors);

  const metas = new Map(dataset.meta.columns.map((c) => [c.name, c]));
  const built = datasetColumns(dataset, []);
  const rootOf = (name: string): string => {
    const recipe = metas.get(name)?.recipe;
    return recipe && ['log', 'power', 'rescale'].includes(recipe.kind) ? recipe.inputs[0] : name;
  };
  const onlyColumn = (term: AskTerm): string[] => {
    const names = columnsOf(term);
    return names.length === 1 ? names : [];
  };
  const isOwn = (term: AskTerm) => typeof term === 'string' || term.kind === 'dummy' || term.kind === 'dummies';
  const sources = new Set(endogenous.flatMap(columnsOf));
  // A set's loop reaches what joins it on the way.
  for (const source of sources) for (const { name, inputs } of built) if (name === source) for (const input of inputs) sources.add(input);
  const roots = [
    // A term built from the variable of interest's own column, such as its square, may stand beside it.
    ...focus.filter(isOwn).flatMap(onlyColumn),
    ...[...outcome, ...instruments].flatMap(onlyColumn).map(rootOf),
    ...sources,
    ...[...metas.keys()].filter((name) => found.includes(columnName(name, dataset.clean))),
  ];
  const barred = new Set(roots.flatMap((root) => [...builtFrom(root, [], built)]));

  // A loaded column that is another's log or product is the same term as the one built in Model. inside: the columns
  // being read, since two can be recorded as built from each other.
  const readColumn = (name: string, inside: string[] = []): AskTerm => {
    const recipe = inside.includes(name) ? undefined : metas.get(name)?.recipe;
    const form = recipe && formOf(recipe, recipe.inputs, recipe.kind === 'dummies' ? recipe.params.values.map(String) : []);
    return form ? shaped(form, (input) => readColumn(input, [...inside, name])) : name;
  };
  const inFull = (term: AskTerm): AskTerm => {
    const full = shaped(term, (name) => readColumn(name));
    const [name = '', ...more] = columnsOf(full);
    // A binary column is its own dummy.
    return isOwn(full) && more.length === 0 && metas.get(name)?.kind === 'binary' ? name : full;
  };
  const held = [...outcome, ...focus, ...endogenous, ...instruments, ...terms].map(inFull);
  return { offLimits: (column: string) => barred.has(column), holds: (term: AskTerm) => held.some((one) => sameValue(one, inFull(term))) };
}
type Design = ReturnType<typeof designIn>;

type TermForm = AnswerTo<'terms'>['terms'][number]['form'];

/** Whether the builder makes this form of the column (5.5). time: the panel's time column, in loaded names. */
function takes({ name, kind }: ColumnMeta, form: TermForm, time: string | undefined): boolean {
  switch (form) {
    case 'column':
      return isNumberKind(kind);
    case 'log':
    case 'square':
      return kind === 'numeric' || kind === 'log';
    case 'dummies':
      // A binary column is its own dummy.
      return kind === 'categorical' || name === time;
  }
}

function readTerms(threadId: string, { panel }: Dataset, answer: AnswerTo<'terms'>, columnOf: ColumnById, { offLimits, holds }: Design): Read[] {
  const read = answer.terms.flatMap((said): Read[] => {
    const { form } = said;
    const column = columnOf(said.column);
    if (!column || !takes(column, form, panel?.time ?? undefined) || offLimits(column.name)) return [];
    const { name } = column;
    const term: AskTerm = form === 'column' ? name : form === 'dummies' ? { kind: form, of: [name] } : { kind: form, of: [name] };
    return holds(term) ? [] : [{ target: { kind: 'term', threadId }, value: { form, column: name }, ...because(said) }];
  });
  return upTo(ASK_COUNTS.terms, read);
}

function readOmitted(project: Project, { panel }: Dataset, { threadId, card }: Extract<AskSubject, { job: 'omitted' }>, answer: AnswerTo<'omitted'>, columnOf: ColumnById, { offLimits, holds }: Design): Read[] {
  const named = new Set(itemsOf(threadOf(project, threadId).cards.find((c) => c.card === card)?.answers.candidates).map((c) => said(fieldOf(c, 'name'))?.trim().toLowerCase()));
  const columnFor = (id: string | null): ColumnMeta | null | undefined => (id === null ? null : columnOf(id));
  const inModel = ({ name }: ColumnMeta) => holds(name) || holds({ kind: 'dummies', of: [name] });
  /** The column's name while it can still join the equation, as itself or as its dummies. */
  const addable = (column: ColumnMeta | null): string | null => {
    const fits = column && (['column', 'dummies'] as const).some((form) => takes(column, form, panel?.time ?? undefined));
    return fits && !offLimits(column.name) && !inModel(column) ? column.name : null;
  };
  const read = answer.candidates.flatMap((candidate): Read[] => {
    const name = words(candidate.name, ASK_LIMITS.name);
    const column = columnFor(candidate.column);
    const proxy = columnFor(candidate.proxy);
    if (!name || named.has(name.toLowerCase()) || column === undefined || proxy === undefined || (column && inModel(column))) return [];
    const { effectOnOutcome, movesWithFocus } = candidate;
    return [{ target: { kind: 'candidate', threadId, card }, value: { name, effectOnOutcome, movesWithFocus, column: addable(column), proxy: addable(proxy) }, ...because(candidate) }];
  });
  return upTo(ASK_COUNTS.candidates, once(reasoned(read), ({ value }) => String(fieldOf(value, 'name')).toLowerCase()));
}

/** What an answered ask suggests, less what the project no longer has a place for. */
function readSuggestions(project: Project, { subject, summary, request, found, answer, newId }: { subject: AskSubject; summary: AgentSummary; request: AskRequest; found: string[]; answer: AskAnswer; newId: () => string }): Read[] {
  const frame = 'dataset' in subject ? datasetOf(project, subject.dataset) : threadData(project, subject.threadId).frame;
  const columnOf = columnsById(frame, request, summary);
  if (subject.job === 'columns' && answer.job === 'columns') return readColumns(frame, answer, columnOf, summary);
  if (subject.job === 'findings' && answer.job === 'findings' && request.job === 'findings') return readFindings(frame, answer, request, summary, newId);
  if (subject.job === 'estimand' && answer.job === 'estimand') return readEstimand(project, subject.threadId, frame, answer, columnOf, found);
  if (subject.job === 'questions' && answer.job === 'questions') return readQuestions(project, subject.threadId, answer, columnOf);
  if (subject.job === 'terms' && answer.job === 'terms' && request.job === 'terms') return readTerms(subject.threadId, frame, answer, columnOf, designIn(project, subject, request, columnOf, found));
  if (subject.job === 'omitted' && answer.job === 'omitted' && request.job === 'omitted') return readOmitted(project, frame, subject, answer, columnOf, designIn(project, subject, request, columnOf, found));
  if (subject.job === 'badControls' && answer.job === 'badControls' && request.job === 'badControls') {
    const { threadId, card, controls } = subject;
    const read = answer.controls.flatMap((said): Read[] => {
      const control = itemAt(said.control, request.controls, controls)?.key;
      return control === undefined ? [] : [{ target: { kind: 'point', threadId, card, control }, value: said.verdict, ...because(said) }];
    });
    return onePerPlace(read);
  }
  if (subject.job === 'points' && answer.job === 'points' && request.job === 'points') {
    const { threadId, card, questions } = subject;
    const read = answer.points.flatMap((said): Read[] => {
      const question = itemAt(said.question, request.card.questions, questions)?.key;
      const value = words(said.point, ASK_LIMITS.question);
      return question === undefined || !value ? [] : [{ target: { kind: 'point', threadId, card, question }, value, ...because(said) }];
    });
    return upTo(ASK_COUNTS.points, read);
  }
  if (subject.job === 'review' && answer.job === 'review' && request.job === 'review') {
    const { threadId } = subject;
    const read = answer.concerns.flatMap(({ about, ...said }): Read[] => {
      const place = about === 'model' || about === 'estimand' || about === 'clean' ? { step: about } : { card: about };
      const value = words(said.concern, ASK_LIMITS.question);
      if (!value || ('card' in place && !request.cards.some((c) => c.card === place.card))) return [];
      return [{ target: { kind: 'concern', threadId, about: place }, value, ...because(said) }];
    });
    return upTo(ASK_COUNTS.concerns, read);
  }
  throw new Error(`The answer to ${answer.job} isn’t to the ask it came with.`);
}

const KINDS: Record<AskJob, SuggestionKind[]> = {
  columns: ['description', 'type', 'builtFrom'],
  findings: ['finding', 'block'],
  estimand: ['estimandField'],
  questions: ['question'],
  terms: ['term'],
  omitted: ['candidate'],
  badControls: ['point'],
  points: ['point'],
  review: ['concern'],
};

/** The suggestions waiting at a place, as much of it as is given: a column's, a card's, one field's. */
export const suggestionsAt = (project: Project, place: Partial<SuggestionTarget>): Suggestion[] => project.suggestions.filter(({ target }) => sameValue({ ...target, ...place }, target));

/**
 * An ask that ended, on the project: its log entry and, when it was answered, its suggestions in place of those still
 * waiting from the same job in the same place. request and summary: the ones it went with, which name its ids. dataset: the
 * hash of the one it was built on; an answer about data the estimand has left says nothing. found: the columns the data
 * show are built from the variable of interest (5.4), as hiddenFrom gives them under the dataset's names now; [] for a job
 * without one.
 */
export function readAnswer(
  project: Project,
  { subject, summary, request, dataset, found, askId, end, newId, now }: { subject: AskSubject; summary: AgentSummary; request: AskRequest; dataset: string; found: string[]; askId: string; end: AskEnd; newId: () => string; now: string },
): Change {
  const entries: Change['entries'] = [{ type: 'ask', at: now, askId, job: subject.job, how: end.how }];
  const stands = 'dataset' in subject ? subject.dataset : threadOf(project, subject.threadId).dataset;
  if (end.how !== 'answered' || stands !== dataset) return { project, entries };
  const place = 'dataset' in subject ? { dataset: subject.dataset } : { threadId: subject.threadId, ...('card' in subject && { card: subject.card }) };
  const isKept = (s: Suggestion) => 'kept' in s && s.kept === true;
  const before = suggestionsAt(project, place).filter((s) => KINDS[subject.job].includes(s.target.kind) && !isKept(s));
  const kept = project.suggestions.filter(isKept);
  const read = readSuggestions(project, { subject, summary, request, found, answer: end.answer, newId }).filter((s) => !kept.some((k) => sameValue([k.target, k.value], [s.target, s.value])));
  const added = read.map((s): Suggestion => ({ ...s, id: newId(), askId }));
  return { project: { ...project, suggestions: [...project.suggestions.filter((s) => !before.includes(s)), ...added] }, entries };
}

/** Drops a suggestion the user dismissed, with its log entry; one already gone changes nothing. */
export function dismissSuggestion(project: Project, { suggestionId, now }: { suggestionId: string; now: string }): Change {
  const gone = project.suggestions.find((s) => s.id === suggestionId);
  if (!gone) return unchanged(project);
  return {
    project: { ...project, suggestions: project.suggestions.filter((s) => s !== gone) },
    entries: [{ type: 'suggestion', at: now, suggestionId, askId: gone.askId, kind: gone.target.kind, became: 'dismissed' }],
  };
}
