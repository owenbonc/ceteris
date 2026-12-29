// A saved project or replication package rerun outside the app, as its README says: unzipped, then its analysis.py
// run beside its data/ and ceteris_replication.py by the engine's own uv environment, which pins the libraries the app ships.
import { unzipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const engine = path.resolve(import.meta.dirname, '../../../../engine');

export const python = (args: string[], options: { cwd?: string; input?: string } = {}) =>
  execFileSync('uv', ['run', '--frozen', '--project', engine, 'python', ...args], { ...options, encoding: 'utf8' });

/** A Python that reads nothing of the user's own, and still finds ceteris_replication.py beside analysis.py, unlike -I. */
export const APART = ['-E', '-s'];

export async function unzipTo(file: string, folder: string): Promise<void> {
  for (const [name, bytes] of Object.entries(unzipSync(await readFile(file)))) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), bytes);
  }
}
