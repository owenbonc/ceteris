// What the tests of the asks share: one request per job on WAGE1's first columns, and a key that is nobody's.
import type { AskJob, AskRequest } from '@ceteris/contracts';
import { copyFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const KEY = 'sk-ant-fake-0123456789-WXYZ';
export const RECORDINGS = path.join(import.meta.dirname, '../../e2e/recordings');
/** The endings of P3.10's table as Anthropic returns them, by file, and what each one is to the app. */
export const ENDINGS = [
  ['refusal', { how: 'declined', tokens: { in: 2400, out: 4 } }],
  ['cut-off', { how: 'unreadable', reason: 'cutOff', tokens: { in: 2400, out: 16_000 } }],
  ['schema-failure', { how: 'unreadable', reason: 'schema', tokens: { in: 2400, out: 900 } }],
  ['401', { how: 'failed', reason: 'key' }],
  ['402', { how: 'failed', reason: 'billing' }],
  ['403', { how: 'failed', reason: 'model' }],
  ['404', { how: 'failed', reason: 'model' }],
  ['429', { how: 'failed', reason: 'busy' }],
  ['tier-spending-limit', { how: 'failed', reason: 'billing' }],
  ['own-spending-limit', { how: 'failed', reason: 'billing' }],
  ['529', { how: 'failed', reason: 'busy' }],
  ['offline', { how: 'failed', reason: 'offline' }],
] as const;

const meaning = {
  dataset: { rows: 526 },
  columns: [
    { id: 'c1', name: 'wage', type: 'numeric' as const },
    { id: 'c2', name: 'educ', type: 'numeric' as const },
  ],
};
const summaries = { ...meaning, columns: meaning.columns.map((column) => ({ ...column, missing: 'none' as const, distinct: 18 })), codes: [], duplicates: null };
const undecided = { outcome: null, focus: null, unit: null, reading: null };
const estimand = { ...undecided, question: 'What is the effect of education on wages?', outcome: 'c1', focus: 'c2' };
const design = { ...meaning, estimand, model: { estimator: { kind: 'ols' as const }, terms: ['c2'] } };
const questions = [{ id: 'q1', question: 'Who was left out?' }];

export const requests = {
  columns: { job: 'columns', ...summaries },
  findings: { job: 'findings', ...summaries },
  estimand: { job: 'estimand', ...meaning, estimand: { ...undecided, question: estimand.question } },
  questions: { job: 'questions', ...meaning, estimand: undecided },
  terms: { job: 'terms', ...design },
  omitted: { job: 'omitted', ...design },
  badControls: { job: 'badControls', ...design, controls: [{ id: 't1', terms: ['c2'] }] },
  points: { job: 'points', ...design, card: { card: 'mlr2', name: 'Random sampling', questions } },
  review: { job: 'review', ...design, se: { type: 'HC1' }, cards: [] },
} satisfies { [J in AskJob]: Extract<AskRequest, { job: J }> };

/** A folder of recordings whose key check passes and whose estimand ask is answered by one recording, as a test chooses an ending. */
export async function folderWith(name: string): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'ceteris-recordings-'));
  await copyFile(path.join(RECORDINGS, 'models.json'), path.join(folder, 'models.json'));
  await copyFile(path.join(RECORDINGS, `${name}.json`), path.join(folder, 'estimand.json'));
  return folder;
}
