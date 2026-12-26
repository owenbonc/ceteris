// The recorded answers that stand in for Anthropic in the tests (P3.12): the same provider, so an ask is built, sent and
// read as it is for Anthropic, over a fetch that answers from a folder and never the network.
import type { ClientOptions } from '@anthropic-ai/sdk';
import { askRequest } from '@ceteris/contracts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { anthropicProvider } from './anthropic';

/** A response as Anthropic returns it, or a network that gives none: offline refuses the connection, silent never answers. */
const recording = z.union([z.strictObject({ status: z.int(), body: z.unknown() }), z.strictObject({ network: z.enum(['offline', 'silent']) })]);
const sent = z.object({ messages: z.tuple([z.object({ content: z.string() })]) });

/** models.json answers the key check, and each job's own file its asks: a test chooses an ending by what it puts there. */
export const recordedProvider = (folder: string) => anthropicProvider(recordedFetch(folder));

function recordedFetch(folder: string): NonNullable<ClientOptions['fetch']> {
  return async (input, init) => {
    const request = new Request(input, init);
    const name = new URL(request.url).pathname === '/v1/models' ? 'models' : jobOf(await request.text());
    const found = recording.parse(JSON.parse(await readFile(path.join(folder, `${name}.json`), 'utf8')));
    if (!('network' in found)) return Response.json(found.body, { status: found.status });
    if (found.network === 'offline') throw new TypeError('fetch failed');
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('This operation was aborted', 'AbortError'));
      });
    });
  };
}

const jobOf = (body: string) => askRequest.parse(JSON.parse(sent.parse(JSON.parse(body)).messages[0].content)).job;
