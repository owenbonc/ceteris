// The recorded answers that stand in for Anthropic in the tests (P3.12): the same provider, so an ask is built, sent and
// read as it is for Anthropic, over a fetch that answers from a folder and never the network.
import type { ClientOptions } from '@anthropic-ai/sdk';
import { askRequest } from '@ceteris/contracts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { anthropicProvider } from './anthropic';

/** A response as Anthropic returns it, or a network that gives none: offline finds no address, silent never answers. */
const recording = z.union([z.strictObject({ status: z.int(), body: z.unknown() }), z.strictObject({ network: z.enum(['offline', 'silent']) })]);
const sent = z.object({ messages: z.tuple([z.object({ content: z.string() })]) });

/** models.json answers the key check, and each job's own file its asks: a test chooses an ending by what it puts there. */
export const recordedProvider = (folder: string) => anthropicProvider(recordedFetch(folder));

function recordedFetch(folder: string): NonNullable<ClientOptions['fetch']> {
  return async (input, init) => {
    const found = await recorded(folder, new Request(input, init));
    if (!('network' in found)) return Response.json(found.body, { status: found.status });
    if (found.network === 'offline') throw new TypeError('fetch failed', { cause: Object.assign(new Error('No address.'), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }) });
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('This operation was aborted', 'AbortError'));
      });
    });
  };
}

/** A recording that can't be used is said aloud and answers 400, a fault in the app: thrown, it would pass for a network that is down. */
async function recorded(folder: string, request: Request): Promise<z.infer<typeof recording>> {
  let file = folder;
  try {
    file = path.join(folder, `${new URL(request.url).pathname === '/v1/models' ? 'models' : jobOf(await request.text())}.json`);
    return recording.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    console.error(`No recorded answer from ${file}:`, error);
    return { status: 400, body: null };
  }
}

const jobOf = (body: string) => askRequest.parse(JSON.parse(sent.parse(JSON.parse(body)).messages[0].content)).job;
