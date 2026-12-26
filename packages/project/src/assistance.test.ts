import { ask, logEntry, suggestion, type Ask, type AskEnd, type AskJob, type AskModel, type LogEntry, type SuggestionKind } from '@ceteris/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askCost, assistanceLine, automaticToday, AUTOMATIC_A_DAY, costToday, totalCost, wordCost } from './index';

const at = '2026-12-26T12:00:00.000Z';

// Only what these functions read; the contracts' own tests hold a whole ask to its schema.
const asked = (job: AskJob, { model = 'claude-sonnet-5-6', how = 'answered', tokens = { in: 1000, out: 100 }, when = at, automatic = false }: {
  model?: AskModel;
  how?: AskEnd['how'] | 'underway';
  tokens?: { in: number; out: number };
  when?: string;
  automatic?: boolean;
} = {}): Ask => {
  const ended = how === 'underway' ? undefined : how === 'failed' ? { how, reason: 'busy' } : how === 'stopped' ? { how } : { how, tokens };
  return { job, model, automatic, at: when, ended: ended && { ...ended, at: when } } as Ask;
};
const became = (kind: SuggestionKind, what: 'accepted' | 'replaced' | 'dismissed' = 'accepted'): LogEntry =>
  logEntry.parse({ type: 'suggestion', at, suggestionId: `s-${kind}`, askId: 'a1', kind, became: what });
const concern = (kept: boolean) =>
  suggestion.parse({ id: 'k1', askId: 'a1', reason: 'r', confidence: 'low', target: { kind: 'concern', threadId: 't1', about: { step: 'model' } }, value: 'v', ...(kept && { kept: true }) });

const line = (asks: Ask[], log: LogEntry[] = [], suggestions = [] as ReturnType<typeof concern>[]) => assistanceLine({ asks, log, suggestions });
const LINE = (middle: string) => `AI assistance: ${middle}. Every call is in the project file.`;
const NONE = 'Claude was called; no suggestion was accepted.';

describe('the report’s AI assistance line', () => {
  it('names the kinds accepted in a fixed order, and the review', () => {
    expect(line([asked('columns'), asked('review')], [became('term'), became('block'), became('description'), became('term')])).toBe(
      LINE('Claude Sonnet 5.6 suggested column descriptions, cleaning steps and controls, each accepted by the author, and reviewed the design'),
    );
  });

  it('reads with one and two kinds, and without a review', () => {
    expect(line([asked('terms')], [became('term')])).toBe(LINE('Claude Sonnet 5.6 suggested controls, each accepted by the author'));
    expect(line([asked('estimand')], [became('question'), became('estimandField')])).toBe(
      LINE('Claude Sonnet 5.6 suggested research questions and parts of the estimand, each accepted by the author'),
    );
  });

  it('names every model that answered, in a fixed order, and none that didn’t', () => {
    const asks = [asked('terms', { model: 'claude-haiku-5-5' }), asked('terms', { model: 'claude-sonnet-5-6' }), asked('terms', { model: 'claude-haiku-5-5' }), asked('review', { model: 'claude-opus-5-6', how: 'declined' })];
    expect(line(asks, [became('term')])).toBe(LINE('Claude Sonnet 5.6 and Claude Haiku 5.5 suggested controls, each accepted by the author'));
    expect(line([...asks, asked('review', { model: 'claude-opus-5-6' })], [became('term')])).toBe(
      LINE('Claude Sonnet 5.6, Claude Opus 5.6 and Claude Haiku 5.5 suggested controls, each accepted by the author, and reviewed the design'),
    );
  });

  it('says so when nothing was accepted, a replaced or dismissed suggestion included', () => {
    expect(line([asked('review')])).toBe(NONE);
    expect(line([asked('terms')], [became('term', 'replaced'), became('block', 'dismissed')], [concern(false)])).toBe(NONE);
  });

  it('counts a kept concern, with nothing else accepted', () => {
    expect(line([asked('review')], [], [concern(true)])).toBe(LINE('Claude Sonnet 5.6 suggested concerns about the design, each accepted by the author, and reviewed the design'));
  });

  it('is absent for a project that never asked or was never answered', () => {
    expect(line([])).toBeNull();
    expect(line([asked('terms', { how: 'failed' }), asked('review', { how: 'stopped' }), asked('columns', { how: 'unreadable' }), asked('columns', { how: 'underway' })])).toBeNull();
  });

  it('reads an ask as the contracts hold one', () => {
    const sent = {
      id: 'a1',
      at,
      job: 'estimand',
      automatic: true,
      model: 'claude-sonnet-5-6',
      dataset: 'a'.repeat(64),
      threadId: 't1',
      sent: { job: 'estimand', dataset: { rows: 526 }, columns: [{ id: 'c1', name: 'wage', type: 'numeric' }], estimand: { question: 'q', outcome: null, focus: null, unit: null, reading: 'causal' } },
      ended: { how: 'answered', at, answer: { job: 'estimand', outcome: null, focus: null, unit: null, reading: null, builtFromFocus: [] }, tokens: { in: 1000, out: 100 } },
    };
    const read = ask.parse(sent);
    expect(line([read])).toBe(NONE);
    expect(askCost(read)).toBeCloseTo(0.003, 12);
  });
});

describe('what asks cost', () => {
  const million = { in: 1_000_000, out: 1_000_000 };

  it('prices each model at its list price, a declined or unreadable answer too', () => {
    expect(askCost(asked('terms', { tokens: million }))).toBe(12);
    expect(askCost(asked('terms', { model: 'claude-opus-5-6', how: 'declined', tokens: million }))).toBe(24);
    expect(askCost(asked('terms', { how: 'unreadable', tokens: { in: 4000, out: 700 } }))).toBeCloseTo(0.015, 12);
  });

  it('steps Haiku’s whole price above a prompt of 100,000 tokens', () => {
    const haiku = (input: number) => askCost(asked('terms', { model: 'claude-haiku-5-5', tokens: { in: input, out: 1000 } }));
    expect(haiku(100_000)).toBeCloseTo(0.0105, 12);
    expect(haiku(100_001)).toBeCloseTo(0.0525005, 12);
  });

  it('charges nothing for an ask with no tokens', () => {
    expect(totalCost([asked('terms', { how: 'failed' }), asked('terms', { how: 'stopped' }), asked('terms', { how: 'underway' })])).toBe(0);
  });

  it('words a cost as approximate', () => {
    expect([0, 0.0001, 0.0099, 0.01, 0.0312, 1234.5].map(wordCost)).toEqual(['$0.00', 'under $0.01', 'under $0.01', 'about $0.01', 'about $0.03', 'about $1,234.50']);
  });
});

describe('by the device’s own date', () => {
  beforeEach(() => vi.stubEnv('TZ', 'America/Los_Angeles'));
  afterEach(() => vi.unstubAllEnvs());

  // Midnight in Los Angeles is 08:00 UTC: the first is December 25 there, the others December 26.
  const before = '2026-12-26T07:59:59.000Z';
  const after = '2026-12-26T08:00:00.000Z';
  const late = '2026-12-27T07:00:00.000Z';
  const today = () => new Date('2026-12-26T20:00:00.000Z');
  const asks = [before, after, late].map((when) => asked('estimand', { when, automatic: true }));

  it('totals today’s cost across projects', () => {
    expect(new Date(before).getDate()).toBe(25);
    expect(costToday([asks, [asked('terms', { when: after })]], today())).toBeCloseTo(3 * askCost(asked('terms')), 12);
  });

  it('counts today’s automatic asks, however they ended', () => {
    expect(automaticToday([...asks, asked('terms', { when: after }), asked('columns', { when: after, automatic: true, how: 'failed' })], today())).toBe(3);
    expect(AUTOMATIC_A_DAY).toBe(30);
  });
});
