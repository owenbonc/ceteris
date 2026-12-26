// What Claude did in a project (P3.9, P3.3): the report's one line, what the asks cost and the day's automatic ones.
// Every "today" is the device's own date, of the clock the caller passes in.
import { askModel, type Ask, type AskModel, type LogEntry, type Suggestion, type SuggestionKind } from '@ceteris/contracts';

type Price = { in: number; out: number };
/** longPrompt: the price of a whole ask whose prompt is over that many tokens. */
type ClaudeModel = { name: string; price: Price; longPrompt?: Price & { over: number } };

/** Each model's name and Anthropic's list price in US dollars per million tokens, as of December 26, 2026. */
export const CLAUDE_MODELS: Record<AskModel, ClaudeModel> = {
  'claude-sonnet-5-6': { name: 'Claude Sonnet 5.6', price: { in: 2, out: 10 } },
  'claude-opus-5-6': { name: 'Claude Opus 5.6', price: { in: 4, out: 20 } },
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', price: { in: 0.1, out: 0.5 }, longPrompt: { over: 100_000, in: 0.5, out: 2.5 } },
};

/** The words for each kind of suggestion, in the order the report names them. */
const KIND_WORDS: Record<SuggestionKind, string> = {
  description: 'column descriptions',
  type: 'column types',
  builtFrom: 'what columns are built from',
  finding: 'readings of data check findings',
  block: 'cleaning steps',
  question: 'research questions',
  estimandField: 'parts of the estimand',
  term: 'controls',
  candidate: 'possible omitted variables',
  point: 'points to consider',
  concern: 'concerns about the design',
};

const list = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const modelName = (model: string) => {
  const known = askModel.safeParse(model);
  return known.success ? CLAUDE_MODELS[known.data].name : model;
};

/** The line the report's project context carries, null when no call was answered. A kept point or concern counts as accepted. */
export function assistanceLine({ asks, log, suggestions }: { asks: Ask[]; log: LogEntry[]; suggestions: Suggestion[] }): string | null {
  const answered = asks.filter((ask) => ask.ended?.how === 'answered');
  if (answered.length === 0) return null;
  const accepted = new Set<SuggestionKind>([
    ...log.flatMap((entry) => (entry.type === 'suggestion' && entry.became === 'accepted' ? [entry.kind] : [])),
    ...suggestions.flatMap(({ target, ...one }) => ('kept' in one && one.kept ? [target.kind] : [])),
  ]);
  if (accepted.size === 0) return 'Claude was called; no suggestion was accepted.';

  const order: string[] = askModel.options;
  const rank = (model: string) => (order.includes(model) ? order.indexOf(model) : order.length);
  const models = [...new Set(answered.map((ask) => ask.model))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const kinds = Object.entries(KIND_WORDS).flatMap(([kind, words]) => (accepted.has(kind as SuggestionKind) ? [words] : []));
  const reviewed = answered.some((ask) => ask.job === 'review') ? ', and reviewed the design' : '';
  return `AI assistance: ${list.format(models.map(modelName))} suggested ${list.format(kinds)}, each accepted by the author${reviewed}. Every call is in the project file.`;
}

/** The approximate cost of one ask in US dollars: nothing for one with no tokens, or of a model with no list price here. */
export function askCost({ model, ended }: Pick<Ask, 'model' | 'ended'>): number {
  const known = askModel.safeParse(model);
  if (!known.success || !ended || !('tokens' in ended)) return 0;
  const { price, longPrompt } = CLAUDE_MODELS[known.data];
  const { tokens } = ended;
  const perMillion = longPrompt && tokens.in > longPrompt.over ? longPrompt : price;
  return (tokens.in * perMillion.in + tokens.out * perMillion.out) / 1_000_000;
}

/** A project's total. */
export const totalCost = (asks: Pick<Ask, 'model' | 'ended'>[]): number => asks.reduce((total, ask) => total + askCost(ask), 0);

const sentOn = (today: Date) => (ask: Pick<Ask, 'at'>) => new Date(ask.at).toDateString() === today.toDateString();

/** Today's total across the projects' lists, an ask counting on the day it was sent. */
export const costToday = (projects: Pick<Ask, 'at' | 'model' | 'ended'>[][], today: Date): number => totalCost(projects.flat().filter(sentOn(today)));

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export function wordCost(cost: number): string {
  if (cost === 0) return dollars.format(0);
  return cost < 0.01 ? 'under $0.01' : `about ${dollars.format(cost)}`;
}

/** The most automatic asks a project makes a day (P3.3). */
export const AUTOMATIC_A_DAY = 30;

/** How many automatic asks a project has sent today, however each ended. */
export const automaticToday = (asks: Pick<Ask, 'at' | 'automatic'>[], today: Date): number => asks.filter(sentOn(today)).filter((ask) => ask.automatic).length;
