// Disk primitives the project files share: atomic replacement, one queue per file set, and parsing what comes off disk.
import { createHash } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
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

const WRITE_FAILURES: Record<string, string> = {
  ENOENT: 'its folder is gone',
  ENOSPC: 'the disk is full',
  EACCES: 'Ceteris isn’t allowed to write there',
  EPERM: 'Ceteris isn’t allowed to write there',
  EROFS: 'Ceteris isn’t allowed to write there',
  EBUSY: 'another program has the file open',
};
const READ_FAILURES: Record<string, string> = {
  ENOENT: 'it was moved or deleted',
  EACCES: 'Ceteris isn’t allowed to read it',
  EPERM: 'Ceteris isn’t allowed to read it',
  EBUSY: 'another program has it open',
  ERR_FS_FILE_TOO_LARGE: 'it is too large. Try a file with fewer rows or columns',
};
const isSystem = (error: unknown): error is Error => error instanceof Error && 'syscall' in error;
/** An error in the user's words: the system's own hold a path and a code, so one with no words here keeps only its code. */
const worded = (failures: Record<string, string>) => (error: unknown): string => {
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  if (failures[code] !== undefined) return failures[code];
  if (isSystem(error)) return `the system refused it (${code})`;
  return error instanceof Error ? error.message : String(error);
};
export const whyUnwritten = worded(WRITE_FAILURES);
const whyUnread = worded(READ_FAILURES);

/** A system error as what Ceteris couldn't do, why, and then; an error already in words is itself. */
export const inWords = (error: unknown, doing: string, then = ''): unknown => (isSystem(error) ? new Error(`Ceteris couldn’t ${doing}: ${whyUnwritten(error)}${then}`, { cause: error }) : error);

export async function writeExport(file: string, data: Uint8Array | string): Promise<void> {
  await writeAtomic(file, data).catch((error: unknown) => {
    throw new Error(`Ceteris couldn’t write ${path.basename(file)}: ${whyUnwritten(error)}`, { cause: error });
  });
}

export const readNamed = (file: string, named: string): Promise<Buffer<ArrayBuffer>> =>
  readFile(file).catch((error: unknown) => {
    throw new Error(`Ceteris couldn’t read ${named}: ${whyUnread(error)}`, { cause: error });
  });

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
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    console.error(`${what} doesn’t match what Ceteris writes:`, parsed.error.issues.map(({ code, path }) => ({ code, path: path.map(String) })));
    throw new Error(EARLIER_BUILD);
  }
  return parsed.data;
}

/** The app's own code that an exported Python script imports, by this name, from its own folder (5.10). */
export const HELPER = 'ctrs_func.py';

/** A save dialog's path with the extension added when the user left it off, as Linux's dialog never adds one. */
export const withExtension = (file: string, extension: string): string => (file.endsWith(`.${extension}`) ? file : `${file}.${extension}`);

/** A file name with no folder in it, so data/<hash>/<name> stays inside data/. */
export function safeName(name: string): string {
  if (name !== path.basename(name) || name.includes('\\') || name === '.' || name === '..') throw new Error(`“${name}” isn’t a plain file name.`);
  return name;
}
