// Project files (5.11) and the recent list with its groups, which live in the settings folder (§7).
import type { ChannelInput } from '@ceteris/contracts';
import { dialog, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Handlers } from '../ipc';
import { pack, readme, replicationReadme, unpack, versionWarnings, type Versions } from './ctrs';
import { serial, writeAtomic } from './files';
import { libraryFile } from './library';
import { workingCopies } from './working';

export type ProjectChannel = Extract<keyof Handlers, `project:${string}` | `groups:${string}`>;
export type ProjectHandlers = Pick<Handlers, ProjectChannel>;

/** userData: the app's settings folder; window: the open window, for dialogs; version: the app's. */
export type ProjectContext = { userData: string; window: () => BrowserWindow | null; version: string };

type EngineVersions = ChannelInput<'project:save'>['versions'];

/** The project and group handlers, and whether a project is open, which quitting must close first (5.11). */
export function projectFiles({ userData, window, version }: ProjectContext): { handlers: ProjectHandlers; isOpen: () => boolean } {
  const library = libraryFile(userData);
  const working = workingCopies(userData);
  // The project open in the window: the only one the renderer may change.
  let current: string | null = null;
  const now = () => new Date().toISOString();
  /** One job at a time on a project's files, so a save never reads them mid-write. */
  const inCopy = <T>(projectId: string, job: () => Promise<T>) => serial(working.dir(projectId), job);
  const opened = (projectId: string) => {
    if (current !== projectId) throw new Error('That project isn’t open.');
    return projectId;
  };

  /** What a .ctrs file and the replication package share: the log, every dataset as loaded, analysis.py and the versions. */
  async function shared(projectId: string, analysis: string, versions: EngineVersions): Promise<{ files: Record<string, Uint8Array | string>; running: Versions }> {
    const project = await working.project(projectId);
    const running = { app: version, ...versions };
    const files: Record<string, Uint8Array | string> = {
      'log.jsonl': await working.raw(projectId, 'log.jsonl'),
      'analysis.py': analysis,
      'versions.json': `${JSON.stringify(running, null, 2)}\n`,
    };
    for (const { meta } of project.datasets) {
      const { hash, name, bytes } = await working.readData(projectId, meta.hash);
      files[`data/${hash}/${name}`] = bytes;
    }
    return { files, running };
  }

  async function writeCtrs(projectId: string, target: string, analysis: string, versions: EngineVersions): Promise<void> {
    const { files, running } = await shared(projectId, analysis, versions);
    files['recipe.json'] = await working.raw(projectId, 'recipe.json');
    files['results.json'] = await working.raw(projectId, 'results.json');
    files['README.txt'] = readme(running);
    await writeAtomic(target, await pack(files));
  }

  /** The save dialog; the path it answers, with the extension added when the user left it off, or null when cancelled. */
  async function chooseSave(options: SaveDialogOptions, extension: string): Promise<string | null> {
    const owner = window();
    const { canceled, filePath } = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return null;
    return filePath.endsWith(`.${extension}`) ? filePath : `${filePath}.${extension}`;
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

  async function chooseProject(): Promise<string | null> {
    const options: OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'Ceteris project', extensions: ['ctrs'] }] };
    const owner = window();
    const { canceled, filePaths } = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  }

  async function askToSave(name: string): Promise<'save' | 'discard' | 'cancel'> {
    const options: MessageBoxOptions = {
      type: 'question',
      buttons: ['Save', 'Don’t Save', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: `Save “${name}” before closing it?`,
      detail: 'It has never been saved, so Don’t Save deletes it.',
    };
    const owner = window();
    const { response } = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    return (['save', 'discard', 'cancel'] as const)[response] ?? 'cancel';
  }

  const handlers: ProjectHandlers = {
    'project:recent': () => library.recent(),
    'project:forget': ({ path: file }) => library.forget(file),
    'groups:list': () => library.groups(),
    'groups:create': ({ name }) => library.createGroup(name),
    'groups:rename': ({ groupId, name }) => library.renameGroup(groupId, name),
    'groups:delete': ({ groupId }) => library.deleteGroup(groupId),
    'groups:move': ({ projectId, groupId }) => library.move(projectId, groupId),

    async 'project:create'({ project, groupId }) {
      if (groupId !== null) await library.move(project.id, groupId);
      await inCopy(project.id, () => working.create(project));
      current = project.id;
    },

    async 'project:open'({ path: chosen, versions }) {
      const file = chosen ?? (await chooseProject());
      if (file === null) return null;
      const unpacked = await unpack(await readFile(file));
      const { id } = unpacked.project;
      const restoring = current !== id && (await working.exists(id));
      const copy = await inCopy(id, async () => {
        // An open project, or one a crash left a working copy of, holds newer work than its file.
        if (current === id || restoring) return working.read(id);
        await working.unpack({ project: unpacked.project, log: unpacked.raw.log, results: unpacked.raw.results, data: unpacked.data }, file);
        return { project: unpacked.project, path: file, log: unpacked.log };
      });
      current = id;
      await library.opened({ id, path: copy.path ?? file, name: copy.project.name, openedAt: now() });
      const warnings = restoring ? ['Ceteris restored the changes made to this project before it last closed unexpectedly.'] : [];
      return { ...copy, warnings: [...warnings, ...versionWarnings(unpacked.versions, { app: version, ...versions })] };
    },

    'project:recoverable': async () => (await working.list()).filter(({ projectId }) => projectId !== current),

    async 'project:restore'({ projectId }) {
      const copy = await inCopy(projectId, () => working.read(projectId));
      current = projectId;
      if (copy.path !== null) await library.opened({ id: projectId, path: copy.path, name: copy.project.name, openedAt: now() });
      return { ...copy, warnings: [] };
    },

    async 'project:write'({ project }) {
      await inCopy(opened(project.id), () => working.write(project));
      await library.renamed(project.id, project.name);
    },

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
        await writeCtrs(id, target, analysis, versions);
        await working.setPath(id, target);
        if (id !== projectId) {
          await working.remove(projectId);
          current = id;
        }
        return { path: target, projectId: id, name: project.name };
      });
      if (saved === null) return null;
      await library.opened({ id: saved.projectId, path: saved.path, name: saved.name, openedAt: now() });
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
        const { files, running } = await shared(projectId, analysis, versions);
        files['report.html'] = report;
        files['README.txt'] = replicationReadme(running);
        await writeAtomic(target, await pack(files));
        return target;
      }),

    async 'project:close'({ projectId, analysis, versions }) {
      const closed = await inCopy(opened(projectId), async () => {
        const { project, path: before } = await working.read(projectId);
        let target = before;
        if (target === null) {
          const choice = await askToSave(project.name);
          if (choice === 'cancel') return null;
          if (choice === 'save') target = await chooseTarget(project.name);
          if (choice === 'save' && target === null) return null;
        }
        if (target !== null) await writeCtrs(projectId, target, analysis, versions);
        await working.remove(projectId);
        return { path: target, name: project.name };
      });
      if (closed === null) return 'cancelled';
      current = null;
      if (closed.path === null) await library.discard(projectId);
      else await library.opened({ id: projectId, path: closed.path, name: closed.name, openedAt: now() });
      return 'closed';
    },
  };
  return { handlers, isOpen: () => current !== null };
}
