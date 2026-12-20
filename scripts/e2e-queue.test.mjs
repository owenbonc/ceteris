import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const queue = path.join(import.meta.dirname, 'e2e-queue.sh');

/**
 * Runs the queue around a shell command on its own lock; resolves with what it printed once it exits.
 * @param {string} lock
 * @param {string} command
 * @returns {Promise<string>}
 */
function run(lock, command) {
  const child = spawn(queue, ['sh', '-c', command], { env: { ...process.env, CETERIS_E2E_LOCK: lock } });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${String(code)}: ${out}`))));
  });
}

it('a second suite waits, saying so once, until the first has finished, and the lock goes with the last', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ceteris-queue-'));
  const lock = path.join(dir, 'lock');
  const log = path.join(dir, 'log');
  const first = run(lock, `echo first-start >> ${log}; sleep 2; echo first-end >> ${log}`);
  await expect.poll(() => existsSync(path.join(lock, 'pid'))).toBe(true);
  const second = run(lock, `echo second-start >> ${log}; echo second-end >> ${log}`);
  const [, waited] = await Promise.all([first, second]);
  expect(readFileSync(log, 'utf8').split('\n')).toEqual(['first-start', 'first-end', 'second-start', 'second-end', '']);
  expect(waited.trim().split('\n')).toEqual([expect.stringMatching(/^e2e: waiting for the suite already running/)]);
  expect(existsSync(lock)).toBe(false);
}, 20_000);

it('a lock whose holder is gone is taken over at once, and the command’s failure still frees it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ceteris-queue-'));
  const lock = path.join(dir, 'lock');
  const gone = spawn('true');
  await new Promise((resolve) => gone.on('exit', resolve));
  mkdirSync(lock);
  writeFileSync(path.join(lock, 'pid'), `${String(gone.pid)}\n`);
  expect(await run(lock, 'echo ran')).toBe('ran\n');
  expect(existsSync(lock)).toBe(false);
  await expect(run(lock, 'exit 3')).rejects.toThrow('exit 3');
  expect(existsSync(lock)).toBe(false);
});
