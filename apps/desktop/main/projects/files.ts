// Disk primitives the project files share: atomic replacement, one queue per file set, and parsing what comes off disk.
import { createHash } from 'node:crypto';
import { open, readFile, rename, rm, truncate } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Writes beside the target, then renames over it, so a crash leaves the old file or the new one, never half of either. */
export async function writeAtomic(file: string, data: Uint8Array | string): Promise<void> {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  try {
    const handle = await open(temporary, 'w');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Runs the jobs on one key in order, so a read-modify-write never interleaves with another on the same files. */
export function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(job);
  queues.set(key, next.catch(() => undefined));
  return next;
}

export const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';

export async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** What opening shows for stored content this build's schemas refuse: there is no migration (AGENTS.md). */
export const EARLIER_BUILD = 'This project was saved by an earlier build of Ceteris and can’t be opened in this one.';

/** A schema refusal is EARLIER_BUILD to the user; its detail goes to the developer log as paths and codes, never values. */
export function parseJson<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${what} isn’t readable JSON.`);
  }
  return parseValue(schema, value, what);
}

/** parseJson's refusal for a value already read, as one put together from two lines is. */
export function parseValue<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    console.error(`${what} doesn’t match what Ceteris writes:`, parsed.error.issues.map(({ code, path }) => ({ code, path: path.map(String) })));
    throw new Error(EARLIER_BUILD);
  }
  return parsed.data;
}

/** A line file up to its last line's end: what follows is part of a line a crash or a failed append left, never acknowledged. */
export const wholeLines = (text: string) => text.slice(0, text.lastIndexOf('\n') + 1);

export function parseLines<T>(schema: z.ZodType<T>, text: string, name: string): T[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line, index) => parseJson(schema, line, `Line ${String(index + 1)} of ${name}`));
}

/**
 * Appends a JSON line each, then fsyncs before resolving. A failed append takes back what it wrote; a crash midway can
 * leave the first of them. check: throws to refuse the file's text as it would then be, before anything is written.
 */
export async function appendLines(file: string, values: unknown[], check?: (text: string) => void): Promise<void> {
  // Part of a line stays when a failed append couldn't be taken back, and would run into this one's first.
  const text = (await readText(file)) ?? '';
  const whole = wholeLines(text);
  const added = values.map((value) => `${JSON.stringify(value)}\n`).join('');
  check?.(whole + added);
  if (whole !== text) await truncate(file, Buffer.byteLength(whole));
  const handle = await open(file, 'a');
  try {
    const { size } = await handle.stat();
    try {
      await handle.writeFile(added);
      await handle.sync();
    } catch (error) {
      // By its path: Windows can't cut a file opened to append.
      await truncate(file, size).catch(() => undefined);
      throw error;
    }
  } finally {
    // What is on disk stands however the close goes.
    await handle.close().catch(() => undefined);
  }
}

/** A save dialog's path with the extension added when the user left it off, as Linux's dialog never adds one. */
export const withExtension = (file: string, extension: string): string => (file.endsWith(`.${extension}`) ? file : `${file}.${extension}`);

/** A file name with no folder in it, so data/<hash>/<name> stays inside data/. */
export function safeName(name: string): string {
  if (name !== path.basename(name) || name.includes('\\') || name === '.' || name === '..') throw new Error(`“${name}” isn’t a plain file name.`);
  return name;
}
