// The asks of Claude (P3.2, P3.10): what each job is sent, of the project and the engine's agentSummary, with a card's own
// wording from the screen it is asked from, and what its answer becomes on the project.
import type { AgentSummary, AgentSummaryRequest, AskCard, AskEnd, AskRequest, CardOf, Project } from '@ceteris/contracts';
import type { ModelDraft } from './panel';
import type { Change } from './project';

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

/** What to ask agentSummary for: the job's level and its columns, 500 at most, in the order the ask numbers them. */
export function summaryRequest(_project: Project, _subject: AskSubject): AgentSummaryRequest {
  throw new Error('not implemented: summaryRequest');
}

/** The job's request; summary: agentSummary's answer to summaryRequest, whose nth column is `c<n>` and nth code `f<n>`. */
export function buildAsk(_project: Project, _input: { subject: AskSubject; summary: AgentSummary }): AskRequest {
  throw new Error('not implemented: buildAsk');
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
