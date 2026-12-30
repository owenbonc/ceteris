// Project files (5.11) and the recent list with its groups, which live in the settings folder (§7).
import type { Analysis, ChannelInput, Project } from '@ceteris/contracts';
import { plainName, renameProject } from '@ceteris/project';
import { dialog, shell, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { access, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Handlers } from '../ipc';
import { pack, readme, renamed, replicationReadme, unpack, versionWarnings, type Unpacked } from './ctrs';
import { HELPER, inWords, readNamed, serial, sha256, whyUnwritten, withExtension, writeAtomic, writeExport } from './files';
import { libraryFile } from './library';
import { workingCopies, type WorkingCopy } from './working';

export type ProjectChannel = Extract<keyof Handlers, `project:${string}` | `groups:${string}` | `sidebar:${string}`>;
export type ProjectHandlers = Pick<Handlers, ProjectChannel>;

/** userData: the app's settings folder; window: the open window, for dialogs; version: the app's. */
export type ProjectContext = { userData: string; window: () => BrowserWindow | null; version: string };

type EngineVersions = ChannelInput<'project:save'>['versions'];

/** Fails a change to the open project's copy with only why: the renderer says what wasn't saved. */
const plainly = (error: unknown): never => {
  throw new Error(whyUnwritten(error), { cause: error });
};

/** Ceteris's own records of a project couldn't be written; wrote: the project file already written, null when it has none. */
const unrecorded = (wrote: string | null, error: unknown, next: string) =>
  new Error(`Ceteris ${wrote === null ? '' : `wrote ${path.basename(wrote)}, but `}couldn’t update its own records: ${whyUnwritten(error)}. Your project is still open${next}`, { cause: error });

/** Why an open failed, then what it kept apart first: opening the file again finds nothing left to say it of. */
const alsoKept = (error: unknown, apart: string | null) =>
  apart === null ? error : new Error(`${(error instanceof Error ? error.message : String(error)).replace(/\.?$/, '.')} ${apart}`, { cause: error });

/** The project and group handlers, and whether a project is open, which quitting must close first (5.11). */
export function projectFiles({ userData, window, version }: ProjectContext): { handlers: ProjectHandlers; isOpen: () => boolean } {
  const library = libraryFile(userData);
  const working = workingCopies(userData);
  // The project open in the window: the only one the renderer may change.
  let current: string | null = null;
  // The project the user last answered Delete for, until it is deleted or another is asked about.
  let confirmedDelete: string | null = null;
  const now = () => new Date().toISOString();
  /** One job at a time on a project's files, so a save never reads them mid-write. */
  const inCopy = <T>(projectId: string, job: () => Promise<T>) => serial(working.dir(projectId), job);
  /** Opens and renames of projects not open take turns, so the one asked for first happens first. */
  const inTurn = <T>(job: () => Promise<T>) => serial('opening', job);
  const opened = (projectId: string) => {
    if (current !== projectId) throw new Error('That project isn’t open.');
    return projectId;
  };

  /** What a .ctrs file and the replication package share: the log, every dataset as loaded, the scripts and the versions. */
  async function shared(projectId: string, analysis: Analysis, versions: EngineVersions): Promise<Record<string, Uint8Array | string>> {
    const project = await working.project(projectId);
    const files: Record<string, Uint8Array | string> = {
      'log.jsonl': await working.raw(projectId, 'log.jsonl'),
      'analysis.py': analysis.python,
      [HELPER]: analysis.helper,
      'analysis.do': analysis.stata,
      'versions.json': `${JSON.stringify({ app: version, ...versions }, null, 2)}\n`,
    };
    for (const { meta } of project.datasets) {
      const { hash, name, bytes } = await working.readData(projectId, meta.hash);
      files[`data/${hash}/${name}`] = bytes;
    }
    return files;
  }

  async function writeCtrs(projectId: string, target: string, analysis: Analysis, versions: EngineVersions): Promise<void> {
    const files = await shared(projectId, analysis, versions);
    files['recipe.json'] = await working.raw(projectId, 'recipe.json');
    files['results.json'] = await working.results(projectId);
    files['README.txt'] = readme(analysis);
    await writeAtomic(target, await pack(files));
  }

  /** Writes a linked project's file; a failure says what went wrong and that Save As keeps the work elsewhere (5.11). */
  async function writeLinked(projectId: string, target: string, analysis: Analysis, versions: EngineVersions): Promise<void> {
    try {
      await writeCtrs(projectId, target, analysis, versions);
    } catch (error) {
      throw new Error(`Ceteris couldn’t write ${path.basename(target)}: ${whyUnwritten(error).replace(/\.?$/, '.')} Your work is safe in Ceteris: use File › Save As to save it somewhere else.`, { cause: error });
    }
  }

  /** Links a project to the file just written, lists it, and after a Save As unlinks its original; a failure says the file is there. */
  async function recordSaved(project: Project, target: string, original: { id: string; path: string | null }): Promise<void> {
    try {
      await working.setPath(project.id, target);
      await library.opened(project, target, now(), { original: original.id });
      if (project.id !== original.id) await working.clearPath(original.id);
    } catch (error) {
      const next =
        project.id === original.id || original.path === null
          ? ', with all your work: save it again.'
          : ` as ${path.basename(original.path)}, with all your work: use File › Save As again to work in the new file.`;
      throw unrecorded(target, error, next);
    }
  }

  /** The save dialog; the path it answers, with the extension added when the user left it off, or null when cancelled. */
  async function chooseSave(options: SaveDialogOptions, extension: string): Promise<string | null> {
    const owner = window();
    const { canceled, filePath } = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return null;
    return withExtension(filePath, extension);
  }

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

  /** The list's entry of a project Delete project… may remove: one with no file. */
  async function deletable(projectId: string) {
    const entry = await library.entry(projectId);
    if (!entry) throw new Error('That project isn’t in the list.');
    if (entry.path !== null) throw new Error('That project has a file, so Ceteris won’t delete it: remove it from the list instead.');
    return entry;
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
   * Moves the stale copy of another file of the project aside under an id its content names, so a retried open keeps it
   * once; says what was kept and where. The list is written first, so a failed write leaves the disk as it was.
   */
  async function keptApart(id: string): Promise<string> {
    const recipe = await working.readable(id);
    const keptId = sha256(await working.content(id));
    const kept = recipe === null ? null : { ...recipe, id: keptId };
    if (await working.keptAs(id, keptId)) {
      // The same crash left again: the copy already kept is this one, and what a failed removal leaves is unpacked over.
      await working.clearPath(id);
      await working.remove(id).catch(() => undefined);
    } else {
      if (kept !== null) await library.opened(kept, null, now(), { original: id });
      await working.setAside(id, keptId, kept);
    }
    return kept === null
      ? `An unsaved copy of this project in Ceteris couldn’t be read, so Ceteris moved it aside as it was, to ${working.dir(keptId)}.`
      : `“${kept.name}” had changes in Ceteris that this file doesn’t, so Ceteris kept them as a separate project with no file, in the sidebar under the same name.`;
  }

  /**
   * The working copy a .ctrs file opens as (5.11, §7); enter: marks it open, inside its job. undo: for an open that fails
   * later, takes back what this one unpacked, so the file opens next time; a copy that was already there stays. apart:
   * what was said of a copy kept apart, which a failed open must still say.
   */
  function opening(unpacked: Unpacked, file: string, enter: (id: string) => void): Promise<{ copy: WorkingCopy; warnings: string[]; undo: () => Promise<void>; apart: string | null }> {
    const { id } = unpacked.project;
    const open = (copy: WorkingCopy, warnings: string[], undo = () => Promise.resolve(), apart: string | null = null) => {
      enter(id);
      return { copy, warnings, undo, apart };
    };
    return inCopy(id, async () => {
      if (current === id) return open(await working.read(id), []);
      const contents = { project: unpacked.project, log: unpacked.raw.log, results: unpacked.raw.results, data: unpacked.data };
      let apart: string | null = null;
      let same = false;
      if (await working.exists(id)) {
        const linked = await working.linked(id);
        if (linked !== null && (await located(linked)) === (await located(file))) {
          return open(await working.read(id), ['Ceteris restored the changes made to this project before it last closed unexpectedly.']);
        }
        same = linked === null && (await working.holds(contents));
        if (!same) apart = await keptApart(id);
      }
      const undo = async () => {
        await working.clearPath(id).catch(() => undefined);
        // A copy with the same content was there before, perhaps a project with no file, so it stays as one.
        if (!same) await working.remove(id).catch(() => undefined);
      };
      try {
        await working.unpack(contents, file);
      } catch (error) {
        await undo();
        throw alsoKept(inWords(error, `open ${path.basename(file)}`), apart);
      }
      return open({ project: unpacked.project, path: file, log: unpacked.log }, apart === null ? [] : [apart], undo, apart);
    });
  }

  const handlers: ProjectHandlers = {
    'project:recent': () => library.recent(),
    // The renderer closes the open project first, as for archiving.
    'project:forget': async ({ projectId }) => {
      if (projectId === current) throw new Error('That project is open: close it before removing it from the list.');
      await library.forget(projectId);
    },

    // Asked while the project may still be open, so Cancel leaves it so; only this question's Delete lets project:delete run.
    async 'project:confirmDelete'({ projectId }) {
      confirmedDelete = null;
      if (!(await confirmDelete((await deletable(projectId)).name))) return false;
      confirmedDelete = projectId;
      return true;
    },

    async 'project:delete'({ projectId }) {
      if (confirmedDelete !== projectId) throw new Error('Ceteris deletes a project only once you confirm it.');
      confirmedDelete = null;
      await inCopy(projectId, async () => {
        // Checked in its turn: a save asked for after the question may have given it a file.
        await deletable(projectId);
        if (projectId === current) throw new Error('That project is open: close it before deleting it.');
        // The entry goes first: a copy left by a failed removal is offered back, never listed without its files.
        await library.discard(projectId);
        await working.remove(projectId);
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

    async 'project:create'({ project, groupId, entries, data }) {
      await inCopy(project.id, async () => {
        if (await working.exists(project.id)) throw new Error('That project already has a working copy, so Ceteris won’t start it over.');
        try {
          await working.create(project, entries, data);
          await library.opened(project, null, now(), { groupId });
        } catch (error) {
          await working.remove(project.id).catch(() => undefined);
          throw error;
        }
        current = project.id;
      }).catch(plainly);
    },

    'project:pick': pickProject,

    'project:open': ({ path: file, groupId, versions }) =>
      inTurn(async () => {
        if (groupId !== null) await library.group(groupId);
        const unpacked = await unpack(await readNamed(file, path.basename(file)));
        let before: string | null = null;
        const { copy, warnings, undo, apart } = await opening(unpacked, file, (id) => {
          before = current;
          current = id;
        });
        const { id } = copy.project;
        try {
          await library.opened(copy.project, copy.path ?? file, now(), { groupId });
          return {
            ...copy,
            warnings: [...warnings, ...versionWarnings(unpacked.versions, { app: version, ...versions })],
            place: await library.place(id),
          };
        } catch (error) {
          // The renderer holds no session for a failed open, so main must not either.
          current = before;
          // A restore that got in first has the copy open now.
          await inCopy(id, async () => {
            if (current !== id) await undo();
          });
          throw alsoKept(inWords(error, `open ${path.basename(file)}`), apart);
        }
      }),

    // A project with no file in the list is simply there after a crash; one the list lost is offered so it is never hidden.
    'project:recoverable': async () => {
      const listed = new Set((await library.recent()).map((r) => r.id));
      return (await working.list())
        .filter((copy) => copy.projectId !== current && (copy.path !== null || !listed.has(copy.projectId)))
        .map(({ projectId, name, savedAt, refused }) => ({ projectId, name, savedAt, ...(refused !== undefined && { refused }) }));
    },

    'project:restore': ({ projectId }) =>
      inCopy(projectId, async () => {
        const copy = await working.read(projectId);
        await library.opened(copy.project, copy.path, now());
        const place = await library.place(projectId);
        current = projectId;
        return { ...copy, warnings: [], place };
      }),

    async 'project:write'({ project }) {
      await inCopy(opened(project.id), () => working.write(project)).catch(plainly);
      // The project is saved: the list, which is behind until the next write or the close, is no reason to say it isn't.
      await library.wrote(project).catch((error: unknown) => {
        console.error('Ceteris couldn’t update the projects list:', error);
      });
    },

    'project:rename': ({ projectId, name }) =>
      inTurn(async () => {
        const entry = await library.entry(projectId);
        if (!entry) throw new Error('That project isn’t in the list, so Ceteris won’t change it.');
        const next = await inCopy(projectId, async () => {
          if (projectId === current) throw new Error('That project is open: rename it from its row while it is open.');
          if (entry.path === null) {
            const changed = renameProject(await working.project(projectId), name);
            await working.write(changed).catch((error: unknown) => {
              throw inWords(error, `rename “${entry.name}”`);
            });
            return changed;
          }
          const changed = await renamed(await readNamed(entry.path, path.basename(entry.path)), name);
          if (changed.project.id !== projectId) throw new Error('That file holds another project now, so Ceteris won’t rename it.');
          // Asked before the file is written, so a copy that can't be checked leaves both names as they were.
          const copied = await working.exists(projectId);
          await writeExport(entry.path, changed.bytes);
          if (copied) await working.write(renameProject(await working.project(projectId), name));
          return changed.project;
        });
        await library.wrote(next);
      }),

    'project:addData': ({ projectId, hash, name, bytes }) => inCopy(opened(projectId), () => working.addData(projectId, { hash, name, bytes })).catch(plainly),
    'project:readData': async ({ projectId, hash }) => (await inCopy(opened(projectId), () => working.readData(projectId, hash))).bytes,
    'project:appendLog': ({ projectId, entries }) => inCopy(opened(projectId), () => working.appendLog(projectId, entries)).catch(plainly),
    'project:recordResults': ({ projectId, runId, results }) =>
      inCopy(opened(projectId), () => working.recordResults(projectId, runId, results)).catch(plainly),

    // Which project is open moves last, once nothing can fail, so a rejected save leaves open the one the renderer holds.
    'project:save': ({ projectId, as, analysis, versions }) =>
      inCopy(opened(projectId), async () => {
        const { project, path: before } = await working.read(projectId);
        const target = !as && before !== null ? before : await chooseTarget(project.name);
        if (target === null) return null;
        // Saved as another file, it becomes a new project, so two files never share a working copy or a recent entry.
        const id = before === null || target === before ? projectId : randomUUID();
        const saved = { ...project, id };
        try {
          if (id !== projectId) {
            await working.copy(projectId, saved).catch((error: unknown) => {
              throw inWords(error, `save ${path.basename(target)}`, `. Your project is still open as ${path.basename(before ?? '')}, with all your work.`);
            });
          }
          await writeLinked(id, target, analysis, versions);
          await recordSaved(saved, target, { id: projectId, path: before });
        } catch (error) {
          // The save's failure is what the user must read. Unlinked first, a copy a failed removal leaves never opens in place of the file.
          if (target !== before) await working.clearPath(id).catch(() => undefined);
          if (id !== projectId) await working.remove(id).catch(() => undefined);
          throw error;
        }
        if (id !== projectId) {
          current = id;
          await working.remove(projectId).catch(() => undefined);
        }
        return { path: target, projectId: id };
      }),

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
        await writeExport(target, await pack(files));
        return target;
      }),

    async 'project:close'({ projectId, file, place }) {
      await inCopy(projectId, async () => {
        if (current !== projectId) return;
        const { project, path: linked } = await working.read(projectId);
        // Only now is no run still on its way to the project. An entry that stays is unused, so it never holds the close.
        await working.dropUnusedResults(project).catch(() => undefined);
        if (linked !== null) {
          if (file === null) throw new Error(`Ceteris didn’t write ${path.basename(linked)}: the close came without its script. Use File › Save, then close it again.`);
          await writeLinked(projectId, linked, file.analysis, file.versions);
        }
        try {
          await library.opened(project, linked, now());
          await library.closedAt(projectId, place);
          // Unlinked while still open, so a copy a failed removal leaves never opens in place of the file.
          if (linked !== null) await working.clearPath(projectId);
        } catch (error) {
          throw unrecorded(linked, error, ', with all your work: close it again.');
        }
        // Closed before the copy goes: a removal stopped midway must not leave a project open on half its files.
        current = null;
        if (linked !== null) await working.remove(projectId).catch(() => undefined);
      });
    },
  };
  return { handlers, isOpen: () => current !== null };
}
