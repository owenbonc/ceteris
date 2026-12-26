// The asks of Claude (P3.2, P3.10): what each job is sent, of the project and the engine's agentSummary, with a card's own
// wording from the screen it is asked from, and what its answer becomes on the project.
import {
  ASK_CARDS,
  ASK_LIMITS,
  type AgentSummary,
  type AgentSummaryRequest,
  type AskCard,
  type AskEnd,
  type AskRequest,
  type AskTerm,
  type CardOf,
  type Cell,
  type ColumnKind,
  type ColumnRecipe,
  type Dataset,
  type Panel,
  type Project,
  type TermRecipe,
  type VariableRef,
} from '@ceteris/contracts';
import { draftOf, panelNow, panelOf, type ModelDraft } from './panel';
import { datasetOf, runOf, sameValue, threadOf, type Change } from './project';
import { columnName, frameOf, refOf, termNames } from './variables';

/**
 * A card's question as the app words it. key: the field of the card's stored answers (thread.cards) that holds what the
 * user said and, when the card asks it of several things, a colon and which: "cut", "recorded:educ", "only:nearc4".
 */
export type AskedQuestion = { key: string; question: string };
/** choices: the app's words for the answers it offers, by the value stored; without them an answer reads as stored. */
export type ReviewedQuestion = AskedQuestion & { choices?: Record<string, string> };

/**
 * What an ask is about: where it is asked, and only what the project doesn't hold. draft: the model being built; runId:
 * the run on screen, read under the names now (specNow); controls: how the bad-control card groups the run's terms, by its
 * own key for each row; name and questions: a card's wording. A review's answers and "Why?" lines come from thread.cards.
 */
export type AskSubject =
  | { job: 'columns' | 'findings'; dataset: string }
  | { job: 'estimand' | 'questions'; threadId: string }
  | { job: 'terms'; threadId: string; draft: ModelDraft }
  | { job: 'omitted'; threadId: string; card: CardOf<'omitted'>; runId: string }
  | { job: 'badControls'; threadId: string; card: CardOf<'badControls'>; runId: string; controls: { key: string; terms: string[] }[] }
  | { job: 'points'; threadId: string; card: CardOf<'points'>; runId: string; name: string; questions: AskedQuestion[] }
  | { job: 'review'; threadId: string; runId: string; cards: { card: AskCard; name: string; questions: ReviewedQuestion[] }[] };

/** The text's first characters, counted as the contract counts them. */
const cut = (text: string, most: number) => Array.from(text).slice(0, most).join('');
/** A label or a code as an ask carries it. */
const cellText = (value: Cell) => cut(String(value), ASK_LIMITS.name);

/** The items without a repeat, the first of each kept. */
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

  function builtFrom(recipe: ColumnRecipe | undefined) {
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
    const values = recipe.kind === 'dummies' ? recipe.params.dummies.find((d) => d.id === ref.dummy)?.values : undefined;
    return formOf(recipe, parts, recipe.inputs.map((input, i) => {
      const of = refIn(frame, input);
      return category('column' in of ? of.column : undefined, values?.[i]);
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
      ...builtFrom(meta.recipe),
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

/** Whether a term is of a category the request doesn't name. */
const isNameless = (term: AskTerm): boolean =>
  typeof term !== 'string' && (term.kind === 'dummy' ? term.where.some(({ of, is }) => is === null || isNameless(of)) : term.of.some(isNameless));

/**
 * The app's words with each variable they name as the request has it: a column whose name may be data by its place, and a
 * built term whose name may hold such a name, or a category the request doesn't name, by its columns (rule 1).
 */
function worded(frame: Dataset, summary: AgentSummary, { term }: Carrier): (words: string) => string {
  const now = new Map(summary.columns.map(({ column, name }) => [columnName(column, frame.clean), name]));
  const names = new Map([...summary.columns.map(({ column, name }): [string, string] => [column, name]), ...now]);
  for (const built of frame.terms.flatMap(termNames)) {
    const ref = refIn(frame, built);
    const sent = term(ref);
    const from = [...new Set(columnsIn(frame, ref))].map((column) => columnName(column, frame.clean));
    const asIs = sent !== null && !isNameless(sent) && from.every((column) => now.get(column) === column);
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
            const text = answer !== null && (Object.hasOwn(choices, answer) ? choices[answer] : inWords(answer));
            return { ...question, answer: text ? cut(text, ASK_LIMITS.question) : null, ...(why !== null && { why: cut(why, ASK_LIMITS.question) }) };
          }),
        };
      });
      return { job: 'review', ...design, se: se.se === 'cluster' ? { type: se.se, by: needed(idOf(se.clusterBy)) } : { type: se.se }, cards: reviewed };
    }
  }
}

/**
 * An ask that ended, on the project: its log entry and, when it was answered, its suggestions in place of those still
 * waiting from the same job in the same place. request and summary: the ones it went with, which name its ids.
 */
export function readAnswer(
  _project: Project,
  _input: { subject: AskSubject; summary: AgentSummary; request: AskRequest; askId: string; end: AskEnd; newId: () => string; now: string },
): Change {
  throw new Error('not implemented: readAnswer');
}

/** Drops a suggestion the user dismissed, with its log entry; one already gone changes nothing. */
export function dismissSuggestion(_project: Project, _input: { suggestionId: string; now: string }): Change {
  throw new Error('not implemented: dismissSuggestion');
}
