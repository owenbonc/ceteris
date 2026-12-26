import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const queue = path.join(import.meta.dirname, 'e2e-queue.py');

/**
 * Starts the queue around a shell command on its own lock.
 * @param {string} lock
 * @param {string} command
 * @param {string[]} launcher
 */
function start(lock, command, launcher = [queue]) {
  const [file = queue, ...args] = launcher;
  const child = spawn(file, [...args, 'sh', '-c', command], { env: { ...process.env, CETERIS_E2E_LOCK: lock } });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  /** @type {Promise<{ code: number | null, signal: NodeJS.Signals | null, out: string }>} */
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal, out }));
  });
  return { child, exited, out: () => out };
}

const scratch = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ceteris-queue-'));
  return { lock: path.join(dir, 'lock'), log: path.join(dir, 'log') };
};
const read = (/** @type {string} */ file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const lines = (/** @type {string} */ file) => read(file).trim().split('\n');

it('a second suite waits, saying so once, until the first has finished', async () => {
  const { lock, log } = scratch();
  const first = start(lock, `echo first-start >> ${log}; sleep 1; echo first-end >> ${log}`);
  await expect.poll(() => read(log)).toContain('first-start');
  const second = start(lock, `echo second-start >> ${log}`);
  const [, waited] = await Promise.all([first.exited, second.exited]);
  expect(lines(log)).toEqual(['first-start', 'first-end', 'second-start']);
  expect(waited.out.trim().split('\n')).toEqual([expect.stringMatching(/^e2e: waiting for the suite already running/)]);
}, 20_000);

it('a queue killed with SIGKILL frees the lock only once its command is gone too', async () => {
  const { lock, log } = scratch();
  const holder = start(lock, `echo holder-start >> ${log}; sleep 1; echo holder-end >> ${log}`);
  await expect.poll(() => read(log)).toBe('holder-start\n');
  holder.child.kill('SIGKILL');
  await holder.exited;
  const next = start(lock, `echo next-start >> ${log}`);
  expect(await next.exited).toMatchObject({ code: 0 });
  // The orphaned command kept the lock until it ended, so nothing ran beside it, and the next one got it at once after.
  expect(lines(log)).toEqual(['holder-start', 'holder-end', 'next-start']);
}, 20_000);

it('a lock whose holder and its command were both killed with SIGKILL is free at once', async () => {
  const { lock, log } = scratch();
  const holder = start(lock, `echo $$ > ${log}; exec sleep 30`);
  await expect.poll(() => read(log)).toMatch(/^\d+\n$/);
  process.kill(Number(read(log)), 'SIGKILL');
  holder.child.kill('SIGKILL');
  await holder.exited;
  const began = Date.now();
  const next = start(lock, 'true');
  expect(await next.exited).toMatchObject({ code: 0 });
  expect(Date.now() - began).toBeLessThan(2000);
}, 20_000);

it('SIGTERM ends the wait, and the holder keeps the lock', async () => {
  const { lock, log } = scratch();
  const holder = start(lock, `echo holder-start >> ${log}; sleep 2; echo holder-end >> ${log}`);
  await expect.poll(() => read(log)).toBe('holder-start\n');
  const waiter = start(lock, `echo waiter-ran >> ${log}`);
  await expect.poll(waiter.out).toMatch(/^e2e: waiting/);
  waiter.child.kill('SIGTERM');
  expect(await waiter.exited).toMatchObject({ signal: 'SIGTERM' });
  await holder.exited;
  expect(lines(log)).toEqual(['holder-start', 'holder-end']);
}, 20_000);

it('SIGTERM on the holder reaches its command, and the queue exits as the command did', async () => {
  const { lock } = scratch();
  const holder = start(lock, 'trap "exit 7" TERM; echo ready; while :; do sleep 0.1; done');
  await expect.poll(holder.out).toBe('ready\n');
  holder.child.kill('SIGTERM');
  expect(await holder.exited).toMatchObject({ code: 7 });
}, 20_000);

// Runs the queue with the named signal sent to it right before or right after its command starts, before it can do anything else.
const signalledAtStart = `
import os, runpy, signal, subprocess, sys
queue, name, when = sys.argv[1:4]
sys.argv = [queue, *sys.argv[4:]]
start = subprocess.Popen
def signalled(*args, **kwargs):
    if when == 'before': os.kill(os.getpid(), signal.Signals[name])
    child = start(*args, **kwargs)
    if when == 'after': os.kill(os.getpid(), signal.Signals[name])
    return child
subprocess.Popen = signalled
runpy.run_path(queue, run_name='__main__')
`;

it.each([
  ['SIGHUP', 'before', 129],
  ['SIGHUP', 'after', 129],
  ['SIGINT', 'before', 130],
  ['SIGINT', 'after', 130],
  ['SIGTERM', 'before', 143],
  ['SIGTERM', 'after', 143],
])('%s right %s the command starts ends the command, and the lock is free', async (name, when, code) => {
  const { lock } = scratch();
  const holder = start(lock, 'exec sleep 5', ['python3', '-c', signalledAtStart, queue, name, when]);
  expect(await holder.exited).toEqual({ code, signal: null, out: '' });
  expect(await start(lock, 'echo ran').exited).toEqual({ code: 0, signal: null, out: 'ran\n' });
}, 20_000);

it('a hangup ignored where the queue was started, as under nohup, stays ignored by its command', async () => {
  const { lock } = scratch();
  const run = start(lock, 'kill -HUP $PPID; kill -HUP $$; echo survived', ['sh', '-c', 'trap "" HUP; exec "$@"', 'sh', queue]);
  expect(await run.exited).toEqual({ code: 0, signal: null, out: 'survived\n' });
}, 20_000);

it('the queue exits with its command’s status', async () => {
  const { lock } = scratch();
  expect(await start(lock, 'exit 3').exited).toMatchObject({ code: 3 });
  expect(await start(lock, 'kill -9 $$').exited).toMatchObject({ code: 137 });
  expect(await start(lock, 'echo ran').exited).toEqual({ code: 0, signal: null, out: 'ran\n' });
});

it('two suites at once never overlap', async () => {
  const { lock, log } = scratch();
  const runs = ['a', 'b', 'c', 'd'].map((name) => start(lock, `echo ${name}-start >> ${log}; sleep 0.2; echo ${name}-end >> ${log}`));
  await Promise.all(runs.map((run) => run.exited));
  const order = lines(log);
  expect(order).toHaveLength(8);
  for (let i = 0; i < 8; i += 2) expect(order[i + 1]).toBe(order[i]?.replace('-start', '-end'));
}, 20_000);
