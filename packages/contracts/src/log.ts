// log.jsonl (5.11): one entry per line, appended and never edited. The 5.10 label and 5.4 marking are worked out from it alone.
import { z } from 'zod';
import { cleanBlock, isoTime, modelSpec, overlap, panel, sha256, variableRef } from './model';

const id = z.string().min(1);
const at = { at: isoTime };

export const logEntry = z.discriminatedUnion('type', [
  z.strictObject({ ...at, type: z.literal('datasetAdded'), dataset: sha256, name: id, overlaps: z.array(overlap) }),
  // from: the estimand Ask on another dataset copied.
  z.strictObject({ ...at, type: z.literal('estimandCreated'), threadId: id, dataset: sha256.nullable(), from: id.optional() }),
  // The outcome or the variable of interest as changed on the estimand's page (null: none), with whether its question is
  // written; also logged when the page's question goes from blank to written or back. Its marking reads when they were set (5.4).
  z.strictObject({ ...at, type: z.literal('estimandDefined'), threadId: id, question: z.boolean(), outcome: variableRef.nullable(), focus: variableRef.nullable() }),
  // An estimand picks or changes its dataset on its page, before its first estimate.
  z.strictObject({ ...at, type: z.literal('datasetPicked'), threadId: id, dataset: sha256 }),
  z.strictObject({
    ...at,
    type: z.literal('run'),
    runId: id,
    threadId: id,
    spec: modelSpec,
    pipelineHash: sha256,
    recipeHash: sha256,
    parentId: id.optional(),
    // standard: the app made the run for a standard robustness row (5.8). The user estimating it later logs it again
    // without the flag, and from then it is theirs, which the 5.10 label counts.
    standard: z.literal(true).optional(),
  }),
  // The first showing of a run's hidden result, appended by the bridge's reveal before it returns any hidden number.
  z.strictObject({ ...at, type: z.literal('look'), runId: id, threadId: id }),
  z.strictObject({ ...at, type: z.literal('lock'), threadId: id, runId: id, openCards: z.array(id), reason: z.string().optional() }),
  z.strictObject({ ...at, type: z.literal('unlock'), threadId: id, runId: id }),
  // The estimand's last lock, of runId, taken back because its look could not be logged, so its result was never shown:
  // a reversal, not a decision, so the 5.10 label reads the estimand as it was before that lock (rule 2).
  z.strictObject({ ...at, type: z.literal('lockUndone'), threadId: id, runId: id }),
  // lockedRunId: the locked run the row was added under; standard: the app filled the row in (5.8), not the user.
  z.strictObject({ ...at, type: z.literal('robustness'), threadId: id, runId: id, lockedRunId: id, standard: z.literal(true).optional() }),
  // The Estimand page's tick on a column the data show only by nesting (5.4): released false is a tick back, or with
  // cleared, the release cleared by a new variable of interest or dataset. dataset: the one whose column it is.
  z.strictObject({ ...at, type: z.literal('release'), threadId: id, dataset: sha256, column: id, released: z.boolean(), cleared: z.enum(['focus', 'dataset']).optional() }),
  z.strictObject({
    ...at,
    type: z.literal('sampleChange'),
    dataset: sha256,
    pipelineHash: sha256,
    change: z.enum(['added', 'removed', 'edited', 'enabled', 'disabled', 'moved']),
    block: cleanBlock,
  }),
  // A dataset's panel declared or changed, in loaded-file names, or removed (null) (P2.2).
  z.strictObject({ ...at, type: z.literal('panelChange'), dataset: sha256, panel: panel.nullable() }),
]);
export type LogEntry = z.infer<typeof logEntry>;
export type LookEntry = Extract<LogEntry, { type: 'look' }>;
