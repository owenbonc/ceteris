// What answers an ask (SPEC section 6): Anthropic (anthropic.ts), over the network or from recorded answers (recorded.ts).
import type { AskEnd, AskModel, AskRequest } from '@ceteris/contracts';

/** How an ask ended, before the sender dates it. */
export type Ending = AskEnd extends infer End ? (End extends AskEnd ? Omit<End, 'at'> : never) : never;

/** request: the ask as main parsed it, which goes as data; signal: aborts the request when the ask is stopped or out of time. */
export type AnswerInput = { key: string; model: AskModel; instructions: string; request: AskRequest; signal: AbortSignal };

export type Provider = {
  /** Whether Anthropic accepts a key, from a request that carries nothing else (P3.1). */
  check: (key: string) => Promise<'accepted' | 'notRecognised' | 'unreachable'>;
  /** Never rejects: whatever goes wrong is one of P3.10's endings. */
  answer: (input: AnswerInput) => Promise<Ending>;
};
