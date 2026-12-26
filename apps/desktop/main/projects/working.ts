// A project's working copy (5.11): the .ctrs layout unpacked in the app's data folder, where the open project autosaves.
// where.json, beside it, holds the path of its .ctrs file, null until the first save.
import { logEntry, project as projectSchema, type LogEntry, type Project } from '@ceteris/contracts';
import { runResults, type RunResults } from '@ceteris/contracts/engine';
import { sameValue } from '@ceteris/project';
import { mkdir, open, readdir, readFile, rename, rm, stat, truncate } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isMissing, parseJson, readDataset, readText, safeName, sha256, writeAtomic } from './files';

const results = z.record(z.string(), runResults);
const where = z.strictObject({ path: z.string().min(1).nullable() });
const unread = (cause: unknown): never => {
  throw new Error('Ceteris couldn’t read its own copy of this project, so it changed nothing. Try again.', { cause });
};
const lines = (entries: LogEntry[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
/** Whether a run's results were computed before its estimand came under the small-sample rule (rule 10). */
const predatesRule = ({ runs, threads }: Project, runId: string, { smallSample }: RunResults) =>
  !smallSample && threads.some((t) => t.smallSample && runs.some((r) => r.id === runId && r.threadId === t.id));
const isTemporary = (name: string) => name.startsWith('.') && name.endsWith('.tmp');

export type DataFile = { hash: string; name: string; bytes: Uint8Array };

type Contents = { project: Project; log: Uint8Array; results: Uint8Array; data: DataFile[] };

export type WorkingCopy = { project: Project; path: string | null; log: LogEntry[] };

export function parseLog(text: string): LogEntry[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line, index) => parseJson(logEntry, line, `Line ${String(index + 1)} of log.jsonl`));
}

/**
 * What a crash left whole of a log's text. Part of an append was never acknowledged, so its result never showed (rule 5):
 * an unfinished line goes, and so does a last lock or row whose run was never looked at, since its look lands with it.
 */
function whole(text: string): string {
  const lines = text.slice(0, text.lastIndexOf('\n') + 1);
  const last = lines.lastIndexOf('\n', lines.length - 2) + 1;
  // Read only when the last line may be one of the two, so an append to a long log stays quick.
  if (!/"type":"(lock|robustness)"/.test(lines.slice(last))) return lines;
  const log = parseLog(lines);
  const entry = log.at(-1);
  const unseen = (entry?.type === 'lock' || entry?.type === 'robustness') && !log.some((e) => e.type === 'look' && e.runId === entry.runId);
  return unseen ? lines.slice(0, last) : lines;
}

export function workingCopies(userData: string) {
  const root = path.join(userData, 'working');
  const dir = (projectId: string) => {
    // A project id names a folder, so only the plain ids Ceteris makes are taken.
    if (!/^[\w-]{1,100}$/.test(projectId)) throw new Error(`“${projectId}” isn’t a project id Ceteris makes.`);
    return path.join(root, projectId);
  };
  const file = (projectId: string, name: string) => path.join(dir(projectId), name);
  const dataName = async (projectId: string, hash: string) =>
    (await readdir(path.join(dir(projectId), 'data', hash)).catch(() => [])).find((name) => !isTemporary(name));
  const project = async (projectId: string) => {
    const text = await readText(file(projectId, 'recipe.json')).catch(unread);
    if (text === null) throw new Error('This project has no working copy.');
    return parseJson(projectSchema, text, 'The working copy’s recipe.json');
  };
  /** The copy's recipe, null when it is there but won't parse. A failed read is thrown: it says nothing of the recipe. */
  const readable = async (projectId: string): Promise<Project | null> => {
    const text = await readFile(file(projectId, 'recipe.json'), 'utf8').catch(unread);
    try {
      return parseJson(projectSchema, text, 'The working copy’s recipe.json');
    } catch {
      return null;
    }
  };
  // Only a missing file is empty: any other read error fails the save, which keeps the working copy.
  const raw = (projectId: string, name: 'recipe.json' | 'log.jsonl' | 'results.json') =>
    readFile(file(projectId, name)).catch((error: unknown) => {
      if (isMissing(error)) return Buffer.from(name === 'results.json' ? '{}' : '');
      return unread(error);
    });
  const linked = async (projectId: string) => parseJson(where, (await readText(file(projectId, 'where.json')).catch(unread)) ?? '{"path":null}', 'where.json').path;

  /** A copy's content as bytes, its recipe with the id blanked. */
  const contentOf = (recipe: Project, log: Uint8Array, kept: Uint8Array) => Buffer.concat([Buffer.from(JSON.stringify({ ...recipe, id: '' })), log, kept]);

  /** Everything the copy stores, each checked by its schema as a .ctrs file's is on open; changes nothing on disk. */
  const stored = async (projectId: string) => {
    const text = (await readText(file(projectId, 'log.jsonl')).catch(unread)) ?? '';
    const kept = whole(text);
    parseJson(results, (await readText(file(projectId, 'results.json')).catch(unread)) ?? '{}', 'The working copy’s results.json');
    return { project: await project(projectId), path: await linked(projectId), log: parseLog(kept), kept: Buffer.byteLength(kept), cut: kept.length < text.length };
  };

  return {
    dir,
    project,
    readable,
    /** The path of the copy's .ctrs file, null until its first save. */
    linked,
    /**
     * recipe.json goes after the data, log and results, so a working copy without it was never finished and is ignored.
     * Only a missing file is no copy: any other error is thrown, so a copy is never written over unseen.
     */
    exists: (projectId: string) =>
      stat(file(projectId, 'recipe.json')).then(
        () => true,
        (error: unknown) => {
          if (isMissing(error)) return false;
          return unread(error);
        },
      ),

    async create(created: Project, entries: LogEntry[], data?: DataFile): Promise<void> {
      await mkdir(path.join(dir(created.id), 'data'), { recursive: true });
      if (data) await this.addData(created.id, data);
      await writeAtomic(file(created.id, 'log.jsonl'), lines(entries));
      await writeAtomic(file(created.id, 'recipe.json'), JSON.stringify(created));
    },

    /**
     * Unpacks a .ctrs file's contents, keeping the log's bytes as they were so it only ever grows; saved: its path. The
     * link goes last, so an unpack stopped midway over an old copy never leaves that copy linked to the file.
     */
    async unpack({ project: opened, log, results: kept, data }: Contents, saved: string | null) {
      const id = opened.id;
      await mkdir(path.join(dir(id), 'data'), { recursive: true });
      for (const { hash, name, bytes } of data) {
        await mkdir(path.join(dir(id), 'data', hash), { recursive: true });
        await writeAtomic(path.join(dir(id), 'data', hash, name), bytes);
      }
      const ends = log.length === 0 || log.at(-1) === 0x0a;
      await writeAtomic(file(id, 'log.jsonl'), ends ? log : Buffer.concat([log, Buffer.from('\n')]));
      await writeAtomic(file(id, 'results.json'), kept);
      await writeAtomic(file(id, 'recipe.json'), JSON.stringify(opened));
      await writeAtomic(file(id, 'where.json'), JSON.stringify({ path: saved }));
    },

    async read(projectId: string): Promise<WorkingCopy> {
      const { project: read, path: saved, log, kept, cut } = await stored(projectId);
      if (cut) await truncate(file(projectId, 'log.jsonl'), kept);
      return { project: read, path: saved, log };
    },

    /** The bytes a .ctrs file carries as they are: recipe.json and log.jsonl. */
    raw,

    /** results.json as a .ctrs file carries it: without what was computed before its estimand's small-sample rule. */
    async results(projectId: string): Promise<Uint8Array | string> {
      const [held, bytes] = [await project(projectId), await raw(projectId, 'results.json')];
      const all = Object.entries(parseJson(results, bytes.toString('utf8'), 'results.json'));
      const kept = all.filter(([runId, entry]) => !predatesRule(held, runId, entry));
      return kept.length < all.length ? JSON.stringify(Object.fromEntries(kept)) : bytes;
    },

    /** A never-saved working copy of another's files, under the project given. */
    async copy(from: string, to: Project): Promise<void> {
      const data = await Promise.all(to.datasets.map(({ meta }) => this.readData(from, meta.hash)));
      await this.unpack({ project: to, log: await raw(from, 'log.jsonl'), results: await raw(from, 'results.json'), data }, null);
    },

    /** What names a kept copy: its recipe with the id blanked (raw when it won't parse), log and results, so a redone keep names the same id. */
    async content(projectId: string): Promise<Buffer> {
      const recipe = await readable(projectId);
      const [log, kept] = [await raw(projectId, 'log.jsonl'), await raw(projectId, 'results.json')];
      return recipe === null ? Buffer.concat([await raw(projectId, 'recipe.json'), log, kept]) : contentOf(recipe, log, kept);
    },

    async holds({ project: opened, log, results: kept }: Contents): Promise<boolean> {
      return (await this.content(opened.id)).equals(contentOf(opened, log, kept));
    },

    /**
     * Whether a copy is already kept under keptId: the id names the content, so a folder there with other content is
     * refused rather than touched.
     */
    async keptAs(projectId: string, keptId: string): Promise<boolean> {
      if (!(await this.exists(keptId))) return false;
      if ((await this.content(keptId)).equals(await this.content(projectId))) return true;
      throw new Error(`Ceteris can’t keep the unsaved copy in ${dir(projectId)} apart, because ${dir(keptId)} is already there and holds something else. Nothing was changed.`);
    },

    /**
     * Moves a copy to another id with its log, results and data untouched; kept: its recipe under that id, or null to leave
     * an unreadable recipe as it is. The folder moves last, so a move stopped midway is redone under the same id.
     */
    async setAside(projectId: string, keptId: string, kept: Project | null): Promise<void> {
      await writeAtomic(file(projectId, 'where.json'), JSON.stringify({ path: null }));
      if (kept !== null) await writeAtomic(file(projectId, 'recipe.json'), JSON.stringify(kept));
      await rename(dir(projectId), dir(keptId));
    },

    write: (changed: Project) => writeAtomic(file(changed.id, 'recipe.json'), JSON.stringify(changed)),

    setPath: (projectId: string, saved: string) => writeAtomic(file(projectId, 'where.json'), JSON.stringify({ path: saved })),

    /** Back to a copy with no file, which never opens in place of one; a removal, so it works on a full disk. */
    clearPath: (projectId: string) => rm(file(projectId, 'where.json'), { force: true }),

    /**
     * Appends, then fsyncs before resolving: the bridge's reveal waits on it (rule 5). A failed append takes back what
     * it wrote, so its entries land together or not at all.
     */
    async appendLog(projectId: string, entries: LogEntry[]): Promise<void> {
      const log = file(projectId, 'log.jsonl');
      // Part of a failed append stays when it couldn't be taken back.
      const text = (await readText(log)) ?? '';
      const kept = whole(text);
      if (kept.length < text.length) await truncate(log, Buffer.byteLength(kept));
      const handle = await open(log, 'a');
      try {
        const { size } = await handle.stat();
        try {
          await handle.writeFile(lines(entries));
          await handle.sync();
        } catch (error) {
          // By its path: Windows can't cut a file opened to append.
          await truncate(log, size).catch(() => undefined);
          throw error;
        }
      } finally {
        // What is on disk stands however the close goes.
        await handle.close().catch(() => undefined);
      }
    },

    /** Keeps a dataset's bytes exactly as loaded, under data/<hash>/<its file name>. */
    async addData(projectId: string, { hash, name, bytes }: DataFile): Promise<void> {
      const file = safeName(name);
      if (sha256(bytes) !== hash) throw new Error(`The bytes of ${name} don’t match its SHA-256 hash.`);
      if (await dataName(projectId, hash)) return;
      await mkdir(path.join(dir(projectId), 'data', hash), { recursive: true });
      await writeAtomic(path.join(dir(projectId), 'data', hash, file), bytes);
    },

    async readData(projectId: string, hash: string): Promise<DataFile & { bytes: Uint8Array<ArrayBuffer> }> {
      const name = await dataName(projectId, hash);
      if (!name) throw new Error(`The project has no data file for dataset ${hash}.`);
      const bytes = await readDataset(path.join(dir(projectId), 'data', hash, name), `its copy of ${name}`);
      if (sha256(bytes) !== hash) throw new Error(`${name} no longer matches its SHA-256 hash, so it was changed outside Ceteris.`);
      return { hash, name, bytes };
    },

    /**
     * A refit or one more test keeps the run's earlier test results; a test run again replaces its own. The small-sample
     * rule only ever switches on (rule 10): results under it replace all from before it, which never come back over them.
     */
    async recordResults(projectId: string, runId: string, value: RunResults): Promise<void> {
      const text = await readText(file(projectId, 'results.json'));
      const all = text === null ? {} : parseJson(results, text, 'results.json');
      const old = all[runId];
      if (old?.smallSample && !value.smallSample) return;
      const kept = old?.smallSample === value.smallSample ? (old?.tests ?? []).filter((o) => !value.tests.some((test) => sameValue(test.request, o.request))) : [];
      await writeAtomic(file(projectId, 'results.json'), JSON.stringify({ ...all, [runId]: { ...value, tests: [...kept, ...value.tests] } }));
    },

    /** Drops the results of a run the project doesn't hold, such as the second fit of one model asked for twice at once, and those from before the small-sample rule. */
    async dropUnusedResults(held: Project): Promise<void> {
      const { id, runs } = held;
      const all = Object.entries(parseJson(results, (await readText(file(id, 'results.json'))) ?? '{}', 'results.json'));
      const used = all.filter(([runId, entry]) => runs.some((run) => run.id === runId) && !predatesRule(held, runId, entry));
      if (used.length < all.length) await writeAtomic(file(id, 'results.json'), JSON.stringify(Object.fromEntries(used)));
    },

    /** recipe.json goes first, so a removal stopped midway leaves no copy that could be offered or restored. */
    async remove(projectId: string): Promise<void> {
      await rm(file(projectId, 'recipe.json'), { force: true });
      await rm(dir(projectId), { recursive: true, force: true });
    },

    /** refused: why the copy can't open, from its check; a copy whose name can't be read isn't listed. */
    async list(): Promise<{ projectId: string; name: string; savedAt: string; path: string | null; refused?: string }[]> {
      const ids = await readdir(root).catch(() => []);
      const copies = await Promise.all(
        ids.map(async (projectId) => {
          try {
            const [{ name }, { mtime }, saved] = await Promise.all([project(projectId), stat(file(projectId, 'recipe.json')), linked(projectId)]);
            const refused = await stored(projectId).then(
              () => undefined,
              (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            return [{ projectId, name, savedAt: mtime.toISOString(), path: saved, ...(refused !== undefined && { refused }) }];
          } catch {
            return [];
          }
        }),
      );
      return copies.flat();
    },
  };
}

