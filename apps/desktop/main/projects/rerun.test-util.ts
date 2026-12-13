// A saved project or replication package rerun outside the app, as its README says: unzipped, then its analysis.py
// run beside its data/ by the engine's own uv environment, which pins the libraries the app ships.
import { unzipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const engine = path.resolve(import.meta.dirname, '../../../../engine');

export const python = (args: string[], options: { cwd?: string; input?: string } = {}) =>
  execFileSync('uv', ['run', '--frozen', '--project', engine, 'python', ...args], { ...options, encoding: 'utf8' });

/** Writes every entry of the zip file under folder. */
export async function unzipTo(file: string, folder: string): Promise<void> {
  for (const [name, bytes] of Object.entries(unzipSync(await readFile(file)))) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), bytes);
  }
}
