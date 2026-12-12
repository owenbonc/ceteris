// The engine's module worker: boots Pyodide from app://ceteris/pyodide/ and answers each request with one JSON response.
import { requestEnvelope, type EngineErrorBody, type RequestEnvelope } from '@ceteris/contracts/engine';
import type * as Pyodide from 'pyodide';
import { bootEngine } from './host';

// The worker's global scope, which the renderer's DOM types don't describe.
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: string): void;
};
const indexURL = new URL('/pyodide/', location.href).href;
const engine = (async () => {
  // The served copy of the npm package's pyodide.mjs, which loads the rest of Pyodide from beside it.
  const { loadPyodide } = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as typeof Pyodide;
  return bootEngine(await loadPyodide({ indexURL }));
})();
// A failed boot is reported to each request as it arrives.
engine.catch(() => undefined);

const fail = (id: string, error: EngineErrorBody) => JSON.stringify({ id, ok: false, error });

async function answer(envelope: RequestEnvelope) {
  try {
    scope.postMessage(await (await engine).handle(envelope));
  } catch (error) {
    scope.postMessage(fail(envelope.id, { kind: 'internal', message: `The engine couldn't answer: ${String(error)}` }));
  }
}

scope.onmessage = ({ data }) => {
  const envelope = requestEnvelope.safeParse(data);
  if (envelope.success) void answer(envelope.data);
  else scope.postMessage(fail('', { kind: 'bad-request', message: 'The engine got a message that is not a request.' }));
};
