// Project files (5.11) and the recent list with its groups, which live in the settings folder (§7).
import type { ChannelInput, Project } from '@ceteris/contracts';
import { renameProject } from '@ceteris/project';
import { dialog, shell, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { access, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Handlers } from '../ipc';
import { pack, readme, renamed, replicationReadme, unpack, versionWarnings, type Unpacked } from './ctrs';
import { serial, sha256, withExtension, writeAtomic } from './files';
import { libraryFile } from './library';
import { workingCopies, type WorkingCopy } from './working';

export type ProjectChannel = Extract<keyof Handlers, `project:${string}` | `groups:${string}` | `sidebar:${string}`>;
export type ProjectHandlers = Pick<Handlers, ProjectChannel>;

/** userData: the app's settings folder; window: the open window, for dialogs; version: the app's. */
export type ProjectContext = { userData: string; window: () => BrowserWindow | null; version: string };

type EngineVersions = ChannelInput<'project:save'>['versions'];

const WRITE_FAILURES: Record<string, string> = {
  ENOENT: 'its folder is gone',
  ENOSPC: 'the disk is full',
  EACCES: 'Ceteris isn’t allowed to write there',
  EPERM: 'Ceteris isn’t allowed to write there',
  EROFS: 'Ceteris isn’t allowed to write there',
};

/** The project and group handlers, and whether a project is open, which quitting must close first (5.11). */
export function projectFiles({ userData, window, version }: ProjectContext): { handlers: ProjectHandlers; isOpen: () => boolean } {
  const library = libraryFile(userData);
  const working = workingCopies(userData);
  // The project open in the window: the only one the renderer may change.
  let current: string | null = null;
  const now = () => new Date().toISOString();
  /** One job at a time on a project's files, so a save never reads them mid-write. */
  const inCopy = <T>(projectId: string, job: () => Promise<T>) => serial(working.dir(projectId), job);
  /** Opens and renames of projects not open take turns, so the one asked for first happens first. */
  const inTurn = <T>(job: () => Promise<T>) => serial('opening', job);
  const opened = (projectId: string) => {
    if (current !== projectId) throw new Error('That project isn’t open.');
    return projectId;
  };

  /** What a .ctrs file and the replication package share: the log, every dataset as loaded, analysis.py and the versions. */
  async function shared(projectId: string, analysis: string, versions: EngineVersions): Promise<Record<string, Uint8Array | string>> {
    const project = await working.project(projectId);
    const files: Record<string, Uint8Array | string> = {
      'log.jsonl': await working.raw(projectId, 'log.jsonl'),
      'analysis.py': analysis,
      'versions.json': `${JSON.stringify({ app: version, ...versions }, null, 2)}\n`,
    };
    for (const { meta } of project.datasets) {
      const { hash, name, bytes } = await working.readData(projectId, meta.hash);
      files[`data/${hash}/${name}`] = bytes;
    }
    return files;
  }

  async function writeCtrs(projectId: string, target: string, analysis: string, versions: EngineVersions): Promise<void> {
    const files = await shared(projectId, analysis, versions);
    files['recipe.json'] = await working.raw(projectId, 'recipe.json');
    files['results.json'] = await working.raw(projectId, 'results.json');
    files['README.txt'] = readme(analysis);
    await writeAtomic(target, await pack(files));
  }

  /** Writes a linked project's file; a failure says what went wrong and that Save As keeps the work elsewhere (5.11). */
  async function writeLinked(projectId: string, target: string, analysis: string, versions: EngineVersions): Promise<void> {
    try {
      await writeCtrs(projectId, target, analysis, versions);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      const why = WRITE_FAILURES[code] ?? (error instanceof Error ? error.message : String(error));
      throw new Error(`Ceteris couldn’t write ${path.basename(target)}: ${why}. Your work is safe in Ceteris: use File › Save As to save it somewhere else.`, { cause: error });
    }
  }

  /** The save dialog; the path it answers, with the extension added when the user left it off, or null when cancelled. */
  async function chooseSave(options: SaveDialogOptions, extension: string): Promise<string | null> {
    const owner = window();
    const { canceled, filePath } = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return null;
    return withExtension(filePath, extension);
  }

  const plainName = (name: string) => name.replace(/[/\\:*?"<>|]/g, '-');

  const chooseTarget = (name: string) =>
    chooseSave(
      {
        title: 'Save project: the file includes its data',
        message: 'The project file always contains its datasets, so sharing it shares the data.',
        defaultPath: `${plainName(name)}.ctrs`,
        filters: [{ name: 'Ceteris project', extensions: ['ctrs'] }],
      },
      'ctrs',
    );

  async function pickProject(): Promise<string | null> {
    const options: OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'Ceteris project', extensions: ['ctrs'] }] };
    const owner = window();
    const { canceled, filePaths } = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  }

  /** Delete project's question, Cancel the default, so only a deliberate Delete removes a project (5.11). */
  async function confirmDelete(name: string): Promise<boolean> {
    const options: MessageBoxOptions = {
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Delete “${name}”?`,
      detail: 'It has no project file, so its data, estimands and runs go with it. This can’t be undone.',
    };
    const owner = window();
    const { response } = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    return response === 0;
  }

  /** Where a file is on disk, so one file by two spellings (a symlink, a case-insensitive disk) is one; a gone path is itself. */
  const located = (file: string) => realpath(file).catch(() => file);

  /**
   * The stale copy of another file of the project, under an id its content names, so a retried open makes no second
   * one; null when it can't be read, so it is left as it is.
   */
  async function keptApart(id: string): Promise<Project | null> {
    try {
      const stale = await working.read(id);
      const bytes = await Promise.all((['recipe.json', 'log.jsonl', 'results.json'] as const).map((name) => working.raw(id, name)));
      const kept = { ...stale.project, id: sha256(Buffer.concat(bytes)) };
      await working.copy(id, kept);
      return kept;
    } catch (error) {
      console.error('A stale working copy couldn’t be read:', error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /** The working copy a .ctrs file opens as (5.11, §7); enter: marks it open, inside its job. */
  function opening(unpacked: Unpacked, file: string, enter: (id: string) => void, notes: string[] = []): Promise<{ copy: WorkingCopy; warnings: string[] }> {
    const { id } = unpacked.project;
    const open = (copy: WorkingCopy, warnings: string[]) => {
      enter(id);
      return { copy, warnings };
    };
    return inCopy(id, async () => {
      if (current === id) return open(await working.read(id), notes);
      if (await working.exists(id)) {
        const linked = await working.linked(id);
        if (linked !== null && (await located(linked)) === (await located(file))) {
          return open(await working.read(id), [...notes, 'Ceteris restored the changes made to this project before it last closed unexpectedly.']);
        }
        const kept = await keptApart(id);
        if (kept === null) {
          // Its own id, the same each time this file is opened, so the unreadable copy is never overwritten.
          const own = { ...unpacked.project, id: sha256(Buffer.from(`${id}\n${await located(file)}`)) };
          return opening({ ...unpacked, project: own }, file, enter, [
            ...notes,
            'An unsaved copy of this project in Ceteris couldn’t be read, so Ceteris left it alone and opened this file as a separate project.',
          ]);
        }
        await library.opened(kept, null, now());
        await library.fileWith(kept.id, id);
        await working.remove(id);
        notes = [...notes, `“${kept.name}” had changes in Ceteris that this file doesn’t, so Ceteris kept them as a separate project with no file, under the same name.`];
      }
      await working.unpack({ project: unpacked.project, log: unpacked.raw.log, results: unpacked.raw.results, data: unpacked.data }, file);
      return open({ project: unpacked.project, path: file, log: unpacked.log }, notes);
    });
  }

  const handlers: ProjectHandlers = {
    'project:recent': () => library.recent(),
    'project:forget': ({ projectId }) => library.forget(projectId),

    async 'project:delete'({ projectId }) {
      const entry = await library.entry(projectId);
      if (!entry) throw new Error('That project isn’t in the list.');
      if (entry.path !== null) throw new Error('That project has a file, so Ceteris won’t delete it: remove it from the list instead.');
      return inCopy(projectId, async () => {
        if (projectId === current) throw new Error('That project is open: close it before deleting it.');
        if (!(await confirmDelete(entry.name))) return false;
        // The entry goes first: a copy left by a failed removal is offered back, never listed without its files.
        await library.discard(projectId);
        await working.remove(projectId);
        return true;
      });
    },
    'project:archived': () => library.archived(),
    // The renderer closes the open project first, as Close does, so its file has every change before it is archived (4.1).
    'project:archive': async ({ projectId, archived }) => {
      if (archived && projectId === current) throw new Error('That project is open: close it before archiving it.');
      await library.archive(projectId, archived);
    },
    'groups:archive': ({ groupId, archived }) => library.archiveGroup(groupId, archived, () => current),
    // The path comes from main's own list, so the renderer can only ever reveal a project's own file.
    async 'project:reveal'({ projectId }) {
      const entry = await library.entry(projectId);
      if (!entry) throw new Error('That project isn’t in the list.');
      if (entry.path === null) throw new Error('That project has no file yet: File › Save gives it one.');
      try {
        await access(entry.path);
      } catch (error) {
        throw new Error(`${path.basename(entry.path)} is no longer where Ceteris last saw it, in ${path.dirname(entry.path)}: it was moved or deleted. Import it from where it is now.`, { cause: error });
      }
      shell.showItemInFolder(entry.path);
    },
    'sidebar:get': () => library.sidebar(),
    'sidebar:set': (layout) => library.setSidebar(layout),
    'groups:list': () => library.groups(),
    'groups:create': ({ name }) => library.createGroup(name),
    'groups:rename': ({ groupId, name }) => library.renameGroup(groupId, name),
    'groups:delete': ({ groupId }) => library.deleteGroup(groupId),
    'groups:move': ({ projectId, groupId }) => library.move(projectId, groupId),

    async 'project:create'({ project, groupId }) {
      await inCopy(project.id, async () => {
        if (await working.exists(project.id)) throw new Error('That project already has a working copy, so Ceteris won’t start it over.');
        if (groupId !== null) await library.move(project.id, groupId);
        await working.create(project);
      });
      current = project.id;
      await library.opened(project, null, now());
    },

    'project:pick': pickProject,

    'project:open': ({ path: file, groupId, versions }) =>
      inTurn(async () => {
        if (groupId !== null) await library.group(groupId);
        const unpacked = await unpack(await readFile(file));
        let before: string | null = null;
        const { copy, warnings } = await opening(unpacked, file, (id) => {
          before = current;
          current = id;
        });
        const { id } = copy.project;
        try {
          if (groupId !== null) await library.move(id, groupId);
          await library.opened(copy.project, copy.path ?? file, now());
          return {
            ...copy,
            warnings: [...warnings, ...versionWarnings(unpacked.versions, { app: version, ...versions })],
            place: await library.place(id),
          };
        } catch (error) {
          // The renderer holds no session for a failed open, so main must not either.
          current = before;
          throw error;
        }
      }),

    // A project with no file in the list is simply there after a crash; one the list lost is offered so it is never hidden.
    'project:recoverable': async () => {
      const listed = new Set((await library.recent()).map((r) => r.id));
      return (await working.list())
        .filter((copy) => copy.projectId !== current && (copy.path !== null || !listed.has(copy.projectId)))
        .map(({ projectId, name, savedAt, refused }) => ({ projectId, name, savedAt, ...(refused !== undefined && { refused }) }));
    },

    async 'project:restore'({ projectId }) {
      const copy = await inCopy(projectId, async () => {
        const read = await working.read(projectId);
        current = projectId;
        return read;
      });
      await library.opened(copy.project, copy.path, now());
      return { ...copy, warnings: [], place: await library.place(projectId) };
    },

    async 'project:write'({ project }) {
      await inCopy(opened(project.id), () => working.write(project));
      await library.wrote(project);
    },

    'project:rename': ({ projectId, name }) =>
      inTurn(async () => {
        const entry = await library.entry(projectId);
        if (!entry) throw new Error('That project isn’t in the list, so Ceteris won’t change it.');
        const next = await inCopy(projectId, async () => {
          if (projectId === current) throw new Error('That project is open: rename it from its row while it is open.');
          if (entry.path === null) {
            const changed = renameProject(await working.project(projectId), name);
            await working.write(changed);
            return changed;
          }
          const changed = await renamed(await readFile(entry.path), name);
          if (changed.project.id !== projectId) throw new Error('That file holds another project now, so Ceteris won’t rename it.');
          await writeAtomic(entry.path, changed.bytes);
          if (await working.exists(projectId)) await working.write(renameProject(await working.project(projectId), name));
          return changed.project;
        });
        await library.wrote(next);
      }),

    'project:addData': ({ projectId, hash, name, bytes }) => inCopy(opened(projectId), () => working.addData(projectId, hash, name, bytes)),
    'project:readData': async ({ projectId, hash }) => (await inCopy(opened(projectId), () => working.readData(projectId, hash))).bytes,
    'project:appendLog': ({ projectId, entries }) => inCopy(opened(projectId), () => working.appendLog(projectId, entries)),
    'project:recordResults': ({ projectId, runId, results }) =>
      inCopy(opened(projectId), () => working.recordResults(projectId, runId, results)),

    async 'project:save'({ projectId, as, analysis, versions }) {
      const saved = await inCopy(opened(projectId), async () => {
        const { project, path: before } = await working.read(projectId);
        const target = !as && before !== null ? before : await chooseTarget(project.name);
        if (target === null) return null;
        // Saved as another file, it becomes a new project, so two files never share a working copy or a recent entry.
        const id = before === null || target === before ? projectId : randomUUID();
        if (id !== projectId) await working.copy(projectId, { ...project, id });
        try {
          await writeLinked(id, target, analysis, versions);
        } catch (error) {
          // The write's failure is what the user must read; a copy a failed removal leaves is only offered back.
          if (id !== projectId) await working.remove(id).catch(() => undefined);
          throw error;
        }
        await working.setPath(id, target);
        if (id !== projectId) {
          await working.remove(projectId);
          current = id;
        }
        return { path: target, projectId: id, project: { ...project, id } };
      });
      if (saved === null) return null;
      await library.opened(saved.project, saved.path, now());
      if (saved.projectId !== projectId) await library.fileWith(saved.projectId, projectId);
      return { path: saved.path, projectId: saved.projectId };
    },

    'project:exportPackage': ({ projectId, report, analysis, versions }) =>
      inCopy(opened(projectId), async () => {
        const { name } = await working.project(projectId);
        const target = await chooseSave(
          {
            title: 'Export replication package: it includes the data',
            message: 'The replication package contains its datasets, so sharing it shares the data.',
            defaultPath: `${plainName(name)} replication.zip`,
            filters: [{ name: 'Zip archive', extensions: ['zip'] }],
          },
          'zip',
        );
        if (target === null) return null;
        const files = await shared(projectId, analysis, versions);
        files['report.html'] = report;
        files['README.txt'] = replicationReadme(version, analysis);
        await writeAtomic(target, await pack(files));
        return target;
      }),

    async 'project:close'({ projectId, analysis, versions, place }) {
      const closed = await inCopy(projectId, async () => {
        if (current !== projectId) return null;
        const { project, path: linked } = await working.read(projectId);
        if (linked !== null) {
          await writeLinked(projectId, linked, analysis, versions);
          await working.remove(projectId);
        }
        current = null;
        return { project, linked };
      });
      if (closed === null) return;
      await library.opened(closed.project, closed.linked, now());
      await library.closedAt(projectId, place);
    },
  };
  return { handlers, isOpen: () => current !== null };
}
