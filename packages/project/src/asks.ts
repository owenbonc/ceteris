// The asks of Claude (P3.2, P3.10): what each job is sent, built from the project and the engine's agentSummary alone, and
// what its answer becomes on the project.
import type { AgentSummary, AgentSummaryRequest, AskCard, AskEnd, AskRequest, CardOf, ModelSpec, Project } from '@ceteris/contracts';
import type { ModelDraft } from './panel';
import type { Change } from './project';

/** A card's question as the app words it; key: the card's own for it, which a point's suggestion is stored under. */
export type AskedQuestion = { key: string; question: string };

/**
 * What an ask is about, with what only the screen it is asked from knows. draft: the model being built, which the project
 * doesn't hold; spec: the run on screen, under the names now (specNow); controls: the bad-control card's rows, by its own
 * key for each; name and questions: a card's wording, and in a review the user's answers and "Why?" lines as text.
 */
export type AskSubject =
  | { job: 'columns' | 'findings'; dataset: string }
  | { job: 'estimand' | 'questions'; threadId: string }
  | { job: 'terms'; threadId: string; draft: ModelDraft }
  | { job: 'omitted'; threadId: string; card: CardOf<'omitted'>; spec: ModelSpec }
  | { job: 'badControls'; threadId: string; card: CardOf<'badControls'>; spec: ModelSpec; controls: { key: string; terms: string[] }[] }
  | { job: 'points'; threadId: string; card: CardOf<'points'>; spec: ModelSpec; name: string; questions: AskedQuestion[] }
  | { job: 'review'; threadId: string; spec: ModelSpec; cards: { card: AskCard; name: string; questions: (AskedQuestion & { answer: string | null; why?: string })[] }[] };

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
