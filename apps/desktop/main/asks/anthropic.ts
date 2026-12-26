// The one place a request to Anthropic is made (rule 9, P3.10), through its official SDK.
import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { askAnswer, askJobs, type AskFailure, type AskJob } from '@ceteris/contracts';
import { z } from 'zod';
import type { AnswerInput, Ending, Provider } from './provider';

const ADDRESS = 'https://api.anthropic.com';
const EFFORT = {
  columns: 'low',
  findings: 'low',
  estimand: 'low',
  questions: 'low',
  terms: 'medium',
  omitted: 'medium',
  badControls: 'medium',
  points: 'medium',
  review: 'medium',
} as const satisfies Record<AskJob, Anthropic.OutputConfig['effort']>;
// Thinking counts towards it; much more and the SDK asks for streaming, which one structured answer has no use for.
const MOST_TOKENS = 16_000;
const CHECK_TIMEOUT = 15_000;
const SPENDING_LIMITS = ['contract_spend_limit_reached', 'enforced_spend_limit_reached'];

/**
 * fetch: what carries the requests, the system's own unless the answers are recorded. The key and the address are given
 * here, and every ANTHROPIC_ variable goes first: the SDK reads its settings from them, and the headers
 * ANTHROPIC_CUSTOM_HEADERS names replace the ones given in code, the key's included.
 */
function client(key: string, fetch: ClientOptions['fetch']): Anthropic {
  for (const name of Object.keys(process.env)) if (/^ANTHROPIC_/i.test(name)) Reflect.deleteProperty(process.env, name);
  return new Anthropic({
    apiKey: key,
    baseURL: ADDRESS,
    fetch,
    // A redirect would take the ask to another address.
    fetchOptions: { redirect: 'error' },
    logLevel: 'off',
    openTelemetry: false,
  });
}

const count = z.int().nonnegative();
const reply = z.object({
  stop_reason: z.string(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z.object({ input_tokens: count, output_tokens: count }),
});

function read(job: AskJob, message: unknown): Ending {
  const parsed = reply.safeParse(message);
  if (!parsed.success) return { how: 'failed', reason: 'busy' };
  const { stop_reason, content, usage } = parsed.data;
  const tokens = { in: usage.input_tokens, out: usage.output_tokens };
  switch (stop_reason) {
    case 'end_turn': {
      const answer = answerIn(job, content.findLast(({ type }) => type === 'text')?.text ?? '');
      return answer ? { how: 'answered', answer, tokens } : { how: 'unreadable', reason: 'schema', tokens };
    }
    case 'refusal':
      return { how: 'declined', tokens };
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return { how: 'unreadable', reason: 'cutOff', tokens };
    default:
      // schema_enforcement_failed, and the stops of tools, which no ask has.
      return { how: 'unreadable', reason: 'schema', tokens };
  }
}

function answerIn(job: AskJob, text: string) {
  try {
    return askAnswer.safeParse({ ...(JSON.parse(text) as object), job }).data;
  } catch {
    return undefined;
  }
}

function failure(error: unknown): AskFailure {
  if (error instanceof Anthropic.APIConnectionError) return 'offline';
  if (error instanceof Anthropic.AuthenticationError) return 'key';
  if (error instanceof Anthropic.PaymentRequiredError) return 'billing';
  if (error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError) return 'model';
  if (error instanceof Anthropic.RateLimitError) return SPENDING_LIMITS.includes(error.errorCode ?? '') ? 'billing' : 'busy';
  if (error instanceof Anthropic.InternalServerError || error instanceof Anthropic.ConflictError || error instanceof Anthropic.RequestTimeoutError) return 'busy';
  return 'fault';
}

export function anthropicProvider(fetch?: ClientOptions['fetch']): Provider {
  return {
    async check(key) {
      try {
        const models = await client(key, fetch).models.list({}, { timeout: CHECK_TIMEOUT });
        // An answer that lists none isn't Anthropic's: a network's own page, say.
        return models.data.length > 0 ? 'accepted' : 'unreachable';
      } catch (error) {
        return error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError ? 'notRecognised' : 'unreachable';
      }
    },
    async answer({ key, model, instructions, request, signal }: AnswerInput) {
      try {
        // Not messages.parse: it throws on a cut-off answer, before its stop reason and its tokens can be read.
        const message = await client(key, fetch).messages.create(
          {
            model,
            max_tokens: MOST_TOKENS,
            system: instructions,
            messages: [{ role: 'user', content: JSON.stringify(request) }],
            output_config: { effort: EFFORT[request.job], format: zodOutputFormat(askJobs[request.job].answer) },
          },
          { signal },
        );
        return read(request.job, message);
      } catch (error) {
        // Only its kind goes further: a message can quote what was sent, the key's header included.
        return { how: 'failed', reason: failure(error) };
      }
    },
  };
}
