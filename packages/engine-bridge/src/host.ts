// The engine inside Pyodide: boots it and answers request envelopes. The worker and the Node tests share it.
import { requests, type RequestEnvelope, type ResponseEnvelope } from '@ceteris/contracts/engine';
import type { PyodideAPI } from 'pyodide';
import type { PyBuffer } from 'pyodide/ffi';

// The engine package as source, bundled at build time; the app loads it into Pyodide without building a wheel.
const sources: Record<string, string> = import.meta.glob('../../../engine/ceteris_engine/**/*.{py,csv,json,do}', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const engineDir = '/home/pyodide/engine';
// Pyodide types its file system with Emscripten's FS global, which it doesn't ship types for.
type FileSystem = { mkdirTree(path: string): void; writeFile(path: string, data: string): void };

const CRCS = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc;
});
/** The CRC-32 that Python's zlib takes. */
const crc32 = (bytes: Uint8Array): number => ~bytes.reduce((crc, byte) => (CRCS[(crc ^ byte) & 255] as number) ^ (crc >>> 8), -1) >>> 0;

/** handle: replies to the request once; a rejection means the engine can't be trusted with another, whether or not it replied. */
export type Engine = { handle(envelope: RequestEnvelope, reply: (response: string) => void): Promise<void> };

export async function bootEngine(py: PyodideAPI): Promise<Engine> {
  await py.loadPackage(['pandas', 'statsmodels']);
  const fs = py.FS as FileSystem;
  for (const [path, text] of Object.entries(sources)) {
    const file = `${engineDir}/${path.slice(path.indexOf('ceteris_engine/'))}`;
    fs.mkdirTree(file.slice(0, file.lastIndexOf('/')));
    fs.writeFile(file, text);
  }
  py.runPython(`import sys; sys.path.insert(0, "${engineDir}")`);
  const { respond } = py.pyimport('ceteris_engine.protocol') as { respond: (text: string, data?: PyBuffer) => PyBuffer };
  const zlib = py.pyimport('zlib') as { crc32(data: PyBuffer): number };
  const builtins = py.pyimport('builtins') as { bytearray(length: number): PyBuffer };

  // Bytes cross both ways through getBuffer(): above 2 GB of its memory Pyodide reads a str, and a buffer's toJs(), from
  // the wrong address, and its toPy() fails.
  function read(answer: PyBuffer): string {
    const view = answer.getBuffer('u8');
    const bytes = new Uint8Array(view.data);
    view.release();
    const written = zlib.crc32(answer);
    answer.destroy();
    if (crc32(bytes) !== written) throw new Error('An answer did not arrive as the engine wrote it.');
    return new TextDecoder().decode(bytes);
  }

  function write(bytes: Uint8Array): PyBuffer {
    const data = builtins.bytearray(bytes.length);
    const view = data.getBuffer('u8');
    view.data.set(bytes);
    view.release();
    return data;
  }

  return {
    async handle(envelope, reply) {
      const file = envelope.type === 'loadDataset' ? requests.loadDataset.payload.safeParse(envelope.payload) : null;
      // Anything malformed goes to the engine as it is, which answers bad-request.
      if (!file?.success) {
        reply(read(respond(JSON.stringify(envelope))));
        return;
      }
      const { bytes, ...rest } = file.data;
      // python-calamine loads on the first Excel file only (P0.3).
      if (rest.format === 'xlsx' || rest.format === 'xls') await py.loadPackage('python-calamine');
      // JSON carries the envelope; the file's bytes cross beside it as a buffer.
      let answer: PyBuffer;
      try {
        const data = write(bytes);
        answer = respond(JSON.stringify({ ...envelope, payload: rest }), data);
        data.destroy();
      } catch (error) {
        // The same file would stop the next engine too, so its answer blames the file before this one ends (5.1).
        const message = `The engine stopped while reading ${rest.name}, which is probably too large for it, or damaged. Try a file with fewer rows or columns.`;
        reply(JSON.stringify({ id: envelope.id, ok: false, error: { kind: 'unreadable-file', message } } satisfies ResponseEnvelope));
        // eslint-disable-next-line preserve-caught-error -- the browser puts this in the console, and Python's text can quote the file
        throw new Error(`Reading a file stopped the engine: ${error instanceof Error ? error.name : 'unknown'}`);
      }
      reply(read(answer));
    },
  };
}
