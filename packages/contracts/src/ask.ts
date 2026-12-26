// The asks of Claude (P3.0 to P3.11). A request's schema is the last check on what leaves the device: it has no field for a
// row or a result (rules 1 and 5), nor, outside `columns` and `findings`, for a number from the data but the row count (rule
// 4). It can't read what a name, a label or a question says: whoever builds the ask answers for that.
import { z } from 'zod';
import { columnKind, columnRecipe, dropDuplicates, estimand, estimatorKind, isoTime, markMissing, seType, sha256 } from './model';

const id = z.string().min(1);
const count = z.int().nonnegative();

/**
 * P3.2's lengths, in characters (code points) and items, and the most of each other list one ask carries. inputs: the
 * columns one term names, through every recipe inside it; terms: the equation's, the bad-control card's rows and one row's;
 * questions: one card's. The builder cuts to them; the schemas refuse what is over.
 */
export const ASK_LIMITS = { name: 80, description: 300, question: 500, columns: 500, labels: 50, codes: 500, terms: 200, inputs: 10, instruments: 50, cards: 16, questions: 400 } as const;
/** The most suggestions an answer's list may hold (P3.0); what is over is dropped when the answer is read (P3.10). */
export const ASK_COUNTS = { builtFromFocus: 5, questions: 5, terms: 8, candidates: 6, points: 5, concerns: 8 } as const;
/** The fewest rows a count, a share or a mean may stand for (rule 1). */
const MIN_ROWS = 10;

const text = (most: number) => z.string().refine((value) => Array.from(value).length <= most, `at most ${String(most)} characters`);
const label = text(ASK_LIMITS.name);
const shortName = label.min(1);

export const askJob = z.enum(['columns', 'findings', 'estimand', 'questions', 'terms', 'omitted', 'badControls', 'points', 'review']);
export type AskJob = z.infer<typeof askJob>;

export const askModel = z.enum(['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5']);
export type AskModel = z.infer<typeof askModel>;

/** The reasoning cards, by the ids their answers are stored under. A testable card is in no ask (P3.2). */
export const askCard = z.enum([
  'mlr2',
  'mlr4-omitted',
  'mlr4-measurement',
  'mlr4-proxy',
  'mlr4-bad',
  'fe1',
  'fe2',
  'fe4-omitted',
  'fe4-measurement',
  'fe4-bad',
  'fe4-feedback',
  'fe4-lagged',
  're4-unit',
  'iv1',
  'iv2',
  'iv4',
]);
export type AskCard = z.infer<typeof askCard>;
const omittedCard = askCard.extract(['mlr4-omitted', 'fe4-omitted']);
const badControlsCard = askCard.extract(['mlr4-bad', 'fe4-bad']);
const pointsCard = askCard.extract(['mlr2', 'mlr4-measurement', 'mlr4-proxy', 'fe2', 'fe4-measurement', 'fe4-feedback', 'fe4-lagged', 're4-unit', 'iv2', 'iv4']);
/** The cards each job that asks from one can be asked from (P3.0). */
export const ASK_CARDS = { omitted: omittedCard, badControls: badControlsCard, points: pointsCard } as const;
export type CardOf<Job extends keyof typeof ASK_CARDS> = z.infer<(typeof ASK_CARDS)[Job]>;

const numbered = (letter: 'c' | 'f' | 't' | 'q') => z.string().regex(new RegExp(`^${letter}[1-9][0-9]{0,2}$`), `an id such as ${letter}1`);
const columnId = numbered('c');
const inOrder = (items: { id: string }[]) => items.every(({ id }, i) => id.slice(1) === String(i + 1));
const IN_ORDER = 'ids that count up from 1';
const noRepeats = (items: unknown[]) => new Set(items.map((item) => JSON.stringify(item))).size === items.length;
const NO_REPEATS = 'nothing twice';

// is: the category a dummy is 1 for, null when its column's labels don't carry it. A rescale's factor can come from the
// data, so it isn't sent.
const forms = <Part extends z.ZodType>(part: Part) =>
  [
    z.strictObject({ kind: z.enum(['log', 'square', 'cube', 'rescale']), of: z.tuple([part]) }),
    z.strictObject({ kind: z.literal('interaction'), of: z.tuple([part, part]) }),
    z.strictObject({ kind: z.literal('dummy'), where: z.array(z.strictObject({ of: part, is: label.nullable() })).min(1).max(ASK_LIMITS.inputs) }),
  ] as const;

/** A variable of the model: a carried column by its id, or its recipe. dummies: a whole set, one item of the equation. */
export type AskTerm =
  | string
  | { kind: 'log' | 'square' | 'cube' | 'rescale'; of: [AskTerm] }
  | { kind: 'interaction'; of: [AskTerm, AskTerm] }
  | { kind: 'dummy'; where: { of: AskTerm; is: string | null }[] }
  | { kind: 'dummies'; of: AskTerm[] };
const askTerm: z.ZodType<AskTerm> = z.lazy(() =>
  z.union([columnId, z.discriminatedUnion('kind', [...forms(askTerm), z.strictObject({ kind: z.literal('dummies'), of: z.array(askTerm).min(1) })])]),
);
// A term twice could spell out rows, category by category; the builder drops a repeat.
const askTerms = z.array(askTerm).max(ASK_LIMITS.terms).refine(noRepeats, NO_REPEATS);

const carried = z.strictObject({
  id: columnId,
  name: shortName,
  type: columnKind,
  description: text(ASK_LIMITS.description).optional(),
  builtFrom: z.discriminatedUnion('kind', [...forms(columnId), z.strictObject({ kind: z.literal('other'), of: z.array(columnId).min(1).max(ASK_LIMITS.columns) })]).optional(),
  // Categories held by 10 rows or more, the most common first.
  labels: z.array(label).max(ASK_LIMITS.labels).refine(noRepeats, NO_REPEATS).optional(),
});

/** A share of rows to the nearest whole percent. */
export const percent = z.int().min(0).max(100);
const FEW_HOLD_A_VALUE = 'all but fewer than 10 rows';
const missingShare = z.union([z.enum(['none', 'fewer than 10 rows', FEW_HOLD_A_VALUE, 'all']), percent]);
/** A mean or standard deviation, which leaves the engine at 3 significant figures; a raw number is refused. */
const rounded = z.number().refine((value) => Number(value.toPrecision(3)) === value, 'at most 3 significant figures');
/** What a summary says of a column (P3.2), as numbersFit allows it. */
export const columnNumbers = { missing: missingShare, distinct: count.optional(), mean: rounded.optional(), sd: rounded.optional() };
type ColumnNumbers = { missing: z.infer<typeof missingShare>; distinct?: number | undefined; mean?: number | undefined; sd?: number | undefined };
/**
 * Whether a column's numbers describe 10 rows or more: no distinct count where fewer hold a value, 0 where none does, and
 * a mean only of 3 different values, since with two it gives away how many rows hold each.
 */
export const numbersFit = ({ missing, distinct, mean, sd }: ColumnNumbers) =>
  (missing === FEW_HOLD_A_VALUE) === (distinct === undefined) && (missing !== 'all' || distinct === 0) && ((mean === undefined && sd === undefined) || (distinct ?? 0) >= 3);
export const NUMBERS_FIT = 'numbers that describe 10 rows or more';
/** identifier: whether some column holds a different value on every row once each set of duplicate rows is counted once. */
export const duplicateRows = z.strictObject({ rows: z.int().min(MIN_ROWS), identifier: z.boolean() });

const columnList = <Column extends z.ZodType<{ id: string }>>(column: Column) => z.array(column).min(1).max(ASK_LIMITS.columns).refine(inOrder, IN_ORDER);

const dataset = z.strictObject({
  rows: count,
  source: text(ASK_LIMITS.description).optional(),
  panel: z.strictObject({ unit: columnId, time: columnId.nullable() }).optional(),
});
const meaning = { dataset, columns: columnList(carried) };
const summaries = {
  dataset,
  columns: columnList(carried.extend(columnNumbers).refine(numbersFit, NUMBERS_FIT)),
  codes: z
    .array(z.strictObject({ id: numbered('f'), column: columnId, code: label, share: percent }))
    .max(ASK_LIMITS.codes)
    .refine(inOrder, IN_ORDER)
    .refine((codes) => noRepeats(codes.map(({ column, code }) => [column, code])), NO_REPEATS),
  duplicates: duplicateRows.nullable(),
};

const asked = z.strictObject({
  question: text(ASK_LIMITS.question),
  outcome: askTerm.nullable(),
  focus: askTerm.nullable(),
  unit: shortName.nullable(),
  reading: estimand.shape.reading,
});
const estimator = z.discriminatedUnion('kind', [
  z.strictObject({ kind: estimatorKind.exclude(['2sls']) }),
  z.strictObject({ kind: estimatorKind.extract(['2sls']), endogenous: askTerm, instruments: askTerms.min(1).max(ASK_LIMITS.instruments) }),
]);
const equation = z.strictObject({ estimator, terms: askTerms });
const design = { ...meaning, estimand: asked, model: equation };

const cardQuestion = { id: numbered('q'), question: text(ASK_LIMITS.description) };
const reviewedCard = z.strictObject({
  card: askCard,
  name: shortName,
  questions: z
    .array(z.strictObject({ ...cardQuestion, answer: text(ASK_LIMITS.question).nullable(), why: text(ASK_LIMITS.question).optional() }))
    .max(ASK_LIMITS.questions)
    .refine(inOrder, IN_ORDER),
});

type Carrier = {
  dataset: z.infer<typeof dataset>;
  columns: (z.infer<typeof carried> & Partial<ColumnNumbers>)[];
  codes?: z.infer<typeof summaries.codes>;
  estimand?: { outcome: AskTerm | null; focus: AskTerm | null };
  model?: { estimator: z.infer<typeof estimator> | null; terms: AskTerm[] };
  controls?: { terms: AskTerm[] }[];
  se?: { type: string; by?: string };
};
type BuiltFrom = NonNullable<z.infer<typeof carried>['builtFrom']>;

/**
 * What no field shows alone, checked over a whole request: it names only columns it carries, and a category only by a
 * label its column carries; labels, a mean and a share stand only where P3.2 allows them.
 */
function holdsTogether({ dataset: { rows, panel }, columns, codes = [], estimand: about, model, controls = [], se }: Carrier, ctx: z.RefinementCtx): void {
  const refuse = (path: PropertyKey[], message: string) => {
    ctx.addIssue({ code: 'custom', path, message });
  };
  const labels = new Map(columns.map((column) => [column.id, column.labels ?? []]));
  // Whether a share, rounded to the nearest percent, could be 10 rows'.
  const enoughRows = (share: number) => (share + 0.5) * rows >= MIN_ROWS * 100;
  /** Checks each column and category a term names, and counts the columns. */
  const named = (path: PropertyKey[], term: AskTerm | BuiltFrom): number => {
    if (typeof term === 'string') {
      if (!labels.has(term)) refuse(path, 'a column the request carries');
      return 1;
    }
    if (term.kind === 'dummy' && term.where.some(({ of, is }) => is !== null && !(typeof of === 'string' && labels.get(of)?.includes(is)))) refuse(path, 'a category among its column’s labels');
    const parts: AskTerm[] = term.kind === 'dummy' ? term.where.map(({ of }) => of) : term.of;
    return parts.reduce((total, part) => total + named(path, part), 0);
  };

  columns.forEach((column, i) => {
    const path = ['columns', i];
    if (column.builtFrom) named([...path, 'builtFrom'], column.builtFrom);
    if (column.labels && !['categorical', 'text', 'binary'].includes(column.type)) refuse([...path, 'labels'], 'labels only of categories');
    if (column.labels && column.labels.length * MIN_ROWS > rows) refuse([...path, 'labels'], 'labels of 10 rows or more each');
    if (typeof column.missing === 'number' && !(enoughRows(column.missing) && enoughRows(100 - column.missing))) refuse([...path, 'missing'], 'a share that leaves 10 rows or more on each side');
    if ((column.mean !== undefined || column.sd !== undefined) && !(['numeric', 'log'].includes(column.type) && rows >= MIN_ROWS)) refuse(path, 'a mean only of a number column with 10 rows or more');
  });
  codes.forEach(({ column, share }, i) => {
    named(['codes', i, 'column'], column);
    if (!enoughRows(share)) refuse(['codes', i, 'share'], 'a share of 10 rows or more');
  });
  for (const [path, column] of [['unit', panel?.unit], ['time', panel?.time]] as const) if (typeof column === 'string') named(['dataset', 'panel', path], column);
  if (se?.by !== undefined) named(['se', 'by'], se.by);

  const iv = model?.estimator?.kind === '2sls' ? [model.estimator.endogenous, ...model.estimator.instruments] : [];
  const terms: [PropertyKey, (AskTerm | null)[]][] = [
    ['estimand', about ? [about.outcome, about.focus] : []],
    ['model', [...iv, ...(model?.terms ?? [])]],
    ['controls', controls.flatMap((control) => control.terms)],
  ];
  for (const [path, list] of terms) for (const term of list) if (term !== null && named([path], term) > ASK_LIMITS.inputs) refuse([path], `at most ${String(ASK_LIMITS.inputs)} columns in one term`);
}

const confidence = z.enum(['low', 'medium', 'high']);
// Structured outputs take a limited JSON Schema: strict objects, arrays, strings, enums and null, with no lengths, counts
// or optional keys. The domain cuts and drops what is over (P3.10).
const because = { reason: z.string(), confidence };
const signGuess = z.enum(['+', '-', '?']);
const termForm = z.enum(['column', 'log', 'square', 'dummies']);
const builtForm = z.enum(['log', 'square', 'cube', 'interaction', 'rescale', 'dummy', 'other']);
const typeGuess = columnKind.exclude(['log']);
const codeVerdict = z.enum(['notRecorded', 'realValue']);
const duplicatesVerdict = z.enum(['sameRecord', 'differentRecords']);
const controlVerdict = z.enum(['fine', 'channel', 'causedByOutcome']);
const reading = z.enum(['causal', 'association']);
const step = z.enum(['model', 'estimand', 'clean']);

/**
 * Each job's request, as it leaves the device, and its answer, as structured outputs hold it. A column, code, control or
 * question in an answer is an id of the request's.
 */
export const askJobs = {
  columns: {
    request: z.strictObject({ job: z.literal('columns'), ...summaries }).superRefine(holdsTogether),
    answer: z.strictObject({
      descriptions: z.array(z.strictObject({ column: z.string(), description: z.string(), ...because })),
      // A log is a builtFrom: its type always names its column (5.1).
      types: z.array(z.strictObject({ column: z.string(), type: typeGuess, ...because })),
      // of: the columns it is built from. factor: a rescale's constant, as written. categories: a dummy's, one for each of `of`.
      builtFrom: z.array(z.strictObject({ column: z.string(), form: builtForm, of: z.array(z.string()), factor: z.string().nullable(), categories: z.array(z.string()), ...because })),
    }),
  },
  findings: {
    request: z.strictObject({ job: z.literal('findings'), ...summaries }).superRefine(holdsTogether),
    answer: z.strictObject({
      codes: z.array(z.strictObject({ code: z.string(), verdict: codeVerdict, ...because })),
      duplicates: z.strictObject({ verdict: duplicatesVerdict, ...because }).nullable(),
    }),
  },
  estimand: {
    request: z.strictObject({ job: z.literal('estimand'), ...meaning, estimand: asked }).superRefine(holdsTogether),
    answer: z.strictObject({
      outcome: z.strictObject({ column: z.string(), ...because }).nullable(),
      // One column, or the two whose interaction the question is about.
      focus: z.strictObject({ columns: z.array(z.string()), ...because }).nullable(),
      unit: z.strictObject({ unit: z.string(), ...because }).nullable(),
      reading: z.strictObject({ reading, ...because }).nullable(),
      builtFromFocus: z.array(z.strictObject({ column: z.string(), ...because })),
    }),
  },
  questions: {
    request: z.strictObject({ job: z.literal('questions'), ...meaning, estimand: asked.omit({ question: true }) }).superRefine(holdsTogether),
    answer: z.strictObject({ questions: z.array(z.strictObject({ question: z.string(), outcome: z.string(), focus: z.array(z.string()), ...because })) }),
  },
  terms: {
    // estimator null: a panel's model before the user has chosen one (P2.2).
    request: z.strictObject({ job: z.literal('terms'), ...design, model: equation.extend({ estimator: estimator.nullable() }) }).superRefine(holdsTogether),
    answer: z.strictObject({ terms: z.array(z.strictObject({ form: termForm, column: z.string(), ...because })) }),
  },
  omitted: {
    request: z.strictObject({ job: z.literal('omitted'), ...design }).superRefine(holdsTogether),
    answer: z.strictObject({
      // The two signs are the bias formula's (5.6), of beta 2 and of Cov(x1, x2). column: the candidate itself, when loaded; proxy: a loaded stand-in.
      candidates: z.array(z.strictObject({ name: z.string(), effectOnOutcome: signGuess, movesWithFocus: signGuess, column: z.string().nullable(), proxy: z.string().nullable(), ...because })),
    }),
  },
  badControls: {
    // controls: the card's rows, a variable with its powers and logs or a set of dummies.
    request: z
      .strictObject({
        job: z.literal('badControls'),
        ...design,
        controls: z.array(z.strictObject({ id: numbered('t'), terms: askTerms.min(1) })).min(1).max(ASK_LIMITS.terms).refine(inOrder, IN_ORDER),
      })
      .superRefine(holdsTogether),
    answer: z.strictObject({ controls: z.array(z.strictObject({ control: z.string(), verdict: controlVerdict, ...because })) }),
  },
  points: {
    request: z
      .strictObject({
        job: z.literal('points'),
        ...design,
        card: z.strictObject({ card: pointsCard, name: shortName, questions: z.array(z.strictObject(cardQuestion)).min(1).max(ASK_LIMITS.questions).refine(inOrder, IN_ORDER) }),
      })
      .superRefine(holdsTogether),
    answer: z.strictObject({ points: z.array(z.strictObject({ question: z.string(), point: z.string(), ...because })) }),
  },
  review: {
    request: z
      .strictObject({
        job: z.literal('review'),
        ...design,
        se: z.discriminatedUnion('type', [z.strictObject({ type: seType.exclude(['cluster']) }), z.strictObject({ type: z.literal('cluster'), by: columnId })]),
        cards: z.array(reviewedCard).max(ASK_LIMITS.cards),
      })
      .superRefine(holdsTogether),
    answer: z.strictObject({ concerns: z.array(z.strictObject({ concern: z.string(), about: z.enum([...askCard.options, ...step.options]), ...because })) }),
  },
} satisfies Record<AskJob, { request: z.ZodType; answer: z.ZodType }>;

export const askRequest = z.discriminatedUnion('job', [
  askJobs.columns.request,
  askJobs.findings.request,
  askJobs.estimand.request,
  askJobs.questions.request,
  askJobs.terms.request,
  askJobs.omitted.request,
  askJobs.badControls.request,
  askJobs.points.request,
  askJobs.review.request,
]);
export type AskRequest = z.infer<typeof askRequest>;

const answerOf = <J extends AskJob, Shape extends z.ZodRawShape>(job: J, answer: z.ZodObject<Shape, z.core.$strict>) => z.strictObject({ job: z.literal(job), ...answer.shape });
/** A validated answer beside the job it answers, which is what the record and the renderer hold. */
export const askAnswer = z.discriminatedUnion('job', [
  answerOf('columns', askJobs.columns.answer),
  answerOf('findings', askJobs.findings.answer),
  answerOf('estimand', askJobs.estimand.answer),
  answerOf('questions', askJobs.questions.answer),
  answerOf('terms', askJobs.terms.answer),
  answerOf('omitted', askJobs.omitted.answer),
  answerOf('badControls', askJobs.badControls.answer),
  answerOf('points', askJobs.points.answer),
  answerOf('review', askJobs.review.answer),
]);
export type AskAnswer = z.infer<typeof askAnswer>;

/**
 * Why an ask failed (P3.10's table): the key is no longer valid, the model isn't available to it, billing or a spending
 * limit, Anthropic busy or failing, no connection, out of time, or a request Anthropic refused as malformed, a fault of the app's.
 */
export const askFailure = z.enum(['key', 'model', 'billing', 'busy', 'offline', 'timeout', 'fault']);
export type AskFailure = z.infer<typeof askFailure>;

const tokens = z.strictObject({ in: count, out: count });
const ended = { at: isoTime };
/** How an ask ended. unreadable: the answer was cut off, or didn't fit its schema. */
export const askEnd = z.discriminatedUnion('how', [
  z.strictObject({ ...ended, how: z.literal('answered'), answer: askAnswer, tokens }),
  z.strictObject({ ...ended, how: z.literal('declined'), tokens }),
  z.strictObject({ ...ended, how: z.literal('unreadable'), reason: z.enum(['cutOff', 'schema']), tokens }),
  z.strictObject({ ...ended, how: z.literal('failed'), reason: askFailure }),
  z.strictObject({ ...ended, how: z.literal('stopped') }),
]);
export type AskEnd = z.infer<typeof askEnd>;
export const askEnding = z.enum(askEnd.options.map((end) => end.shape.how.value));
export type AskEnding = AskEnd['how'];

/** What answers a request to ask. notSent: nothing left the device and nothing was recorded; stopped: while it waited its turn. */
export const askOutcome = z.discriminatedUnion('how', [
  ...askEnd.options,
  z.strictObject({ how: z.literal('notSent'), why: z.enum(['off', 'noKey', 'dailyLimit', 'stopped']) }),
]);
export type AskOutcome = z.infer<typeof askOutcome>;

/** Where an ask comes from: its dataset's hash, and the estimand and card, by the ids the project stores. */
export const askPlace = { dataset: sha256, threadId: id.optional(), card: askCard.optional() };
type Placed = { automatic: boolean; threadId?: string | undefined; card?: AskCard | undefined };
const automaticJob = askJob.extract(['columns', 'findings', 'estimand']);
/**
 * Whether a job's ask comes from where that job is asked (P3.0): a dataset, an estimand, or one of the job's cards; and by
 * itself only when the job is asked so.
 */
export function askedFrom(request: AskRequest, { automatic, threadId, card }: Placed): boolean {
  if (automatic && !automaticJob.safeParse(request.job).success) return false;
  switch (request.job) {
    case 'columns':
    case 'findings':
      return threadId === undefined && card === undefined;
    case 'estimand':
    case 'questions':
    case 'terms':
    case 'review':
      return threadId !== undefined && card === undefined;
    case 'omitted':
    case 'badControls':
      return threadId !== undefined && ASK_CARDS[request.job].safeParse(card).success;
    case 'points':
      return threadId !== undefined && request.card.card === card;
  }
}

const sent = { id, at: isoTime, job: askJob, automatic: z.boolean(), model: id, ...askPlace, sent: askRequest };
const fits = (ask: Placed & { job: AskJob; sent: AskRequest }) => ask.job === ask.sent.job && askedFrom(ask.sent, ask);
const FITS = 'the job of what was sent, asked as that job is';

/** The two lines asks.jsonl holds of an ask (P3.9): what is sent, written before it goes, and how it ended. */
export const askLine = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('sent'), ...sent }).refine(fits, FITS),
  // Alone it can't show that its answer is for its ask's job: whoever merges the two lines checks the result with `ask`.
  z.strictObject({ type: z.literal('ended'), id, ended: askEnd }),
]);
export type AskLine = z.infer<typeof askLine>;

/** An ask as its lines together tell it; without ended, it is under way or the app stopped before it ended. */
export const ask = z
  .strictObject({ ...sent, ended: askEnd.optional() })
  .refine(fits, FITS)
  .refine(({ job, ended }) => ended?.how !== 'answered' || ended.answer.job === job, 'an answer to its own job');
export type Ask = z.infer<typeof ask>;

const suggested = { id, askId: id, ...because };
const loaded = z.strictObject({ column: id });
// A loaded column, or the interaction of two, which accepting builds as Build a term does (P3.6).
const focus = z.union([loaded, z.strictObject({ interaction: z.tuple([id, id]) })]);
const kept = z.literal(true).optional();
const target = <K extends string, Shape extends z.ZodRawShape>(kind: K, shape: Shape) => z.strictObject({ kind: z.literal(kind), ...shape });
const onDataset = { dataset: sha256 };
const inThread = { threadId: id };
const field = <F extends string, V extends z.ZodType>(name: F, value: V) =>
  z.strictObject({ ...suggested, target: target('estimandField', { ...inThread, field: z.literal(name) }), value });

/**
 * One suggestion waiting for the user (P3.3), columns by their loaded-file names. finding: the health finding's key,
 * "duplicates" or "code:<column>:<value>"; control: the bad-control card's own key for the row; question: the card's own
 * key for its question. kept: a point or a concern pinned where it shows.
 */
export const suggestion = z.union([
  z.strictObject({ ...suggested, target: target('description', { ...onDataset, column: id }), value: z.string() }),
  z.strictObject({ ...suggested, target: target('type', { ...onDataset, column: id }), value: typeGuess }),
  z.strictObject({ ...suggested, target: target('builtFrom', { ...onDataset, column: id }), value: columnRecipe }),
  z.strictObject({ ...suggested, target: target('finding', { ...onDataset, finding: z.string().regex(/^code:.+:.+$/s) }), value: codeVerdict }),
  z.strictObject({ ...suggested, target: target('finding', { ...onDataset, finding: z.literal('duplicates') }), value: duplicatesVerdict }),
  // Only these two: no answer can ready a Filter or a Drop missing block (rule 3).
  z.strictObject({ ...suggested, target: target('block', { ...onDataset, finding: id }), value: z.discriminatedUnion('kind', [markMissing, dropDuplicates]) }),
  field('outcome', loaded),
  field('focus', focus),
  field('unit', z.string()),
  field('reading', reading),
  field('builtFromFocus', loaded),
  z.strictObject({ ...suggested, target: target('question', inThread), value: z.strictObject({ text: z.string(), outcome: loaded, focus }) }),
  z.strictObject({ ...suggested, target: target('term', inThread), value: z.strictObject({ form: termForm, column: id }) }),
  z.strictObject({
    ...suggested,
    target: target('candidate', { ...inThread, card: omittedCard }),
    value: z.strictObject({ name: id, effectOnOutcome: signGuess, movesWithFocus: signGuess, column: id.nullable(), proxy: id.nullable() }),
  }),
  z.strictObject({ ...suggested, target: target('point', { ...inThread, card: badControlsCard, control: id }), value: controlVerdict, kept }),
  z.strictObject({ ...suggested, target: target('point', { ...inThread, card: pointsCard, question: id }), value: z.string(), kept }),
  z.strictObject({
    ...suggested,
    target: target('concern', { ...inThread, about: z.union([z.strictObject({ card: askCard }), z.strictObject({ step })]) }),
    value: z.string(),
    kept,
  }),
]);
export type Suggestion = z.infer<typeof suggestion>;
export type SuggestionTarget = Suggestion['target'];

export const suggestionKind = z.enum(suggestion.options.map((one) => one.shape.target.shape.kind.value));
export type SuggestionKind = SuggestionTarget['kind'];
