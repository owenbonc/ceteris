// The engine's module worker: boots Pyodide from app://ceteris/pyodide/ and answers each request with one JSON response, or fails as a whole (section 8).
import { requestEnvelope, type RequestEnvelope } from '@ceteris/contracts/engine';
import type * as Pyodide from 'pyodide';
import { bootEngine } from './host';

const indexURL = new URL('/pyodide/', location.href).href;
const engine = (async () => {
  // The served copy of the npm package's pyodide.mjs, which loads the rest of Pyodide from beside it.
  const { loadPyodide } = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as typeof Pyodide;
  return bootEngine(await loadPyodide({ indexURL }));
})();
// The engine answers its own errors, so any other failure (a start that failed, Pyodide crashing) leaves one that can't
// be trusted with another request: the client hears of it as the worker's error event and replaces the worker.
self.onunhandledrejection = ({ reason }) => {
  self.reportError(reason);
};

async function answer(envelope: RequestEnvelope) {
  await (await engine).handle(envelope, (response) => { self.postMessage(response); });
}

self.onmessage = ({ data }) => {
  const envelope = requestEnvelope.safeParse(data);
  if (envelope.success) void answer(envelope.data);
  else throw new Error('The engine got a message that is not a request.');
};
