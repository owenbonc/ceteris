// The renderer ↔ main API. Main parses every input with these schemas; the preload exposes only these channels.
import { z } from 'zod';
import { initResult, runResults } from './engine';
import { logEntry } from './log';
import { fileFormat, isoTime, project, projectGroup, sampleName, sha256 } from './model';

const id = z.string().min(1);
const none = z.undefined();
const done = z.void();
const projectId = z.strictObject({ projectId: id });
// The library versions the engine reported: a .ctrs file records them, and opening one compares them (5.11).
const versions = initResult.shape.versions;
// A report or script the renderer hands main to write; capped so one message can't exhaust main's memory.
const document = z.string().max(2 ** 25);

export const pickedFile = z.strictObject({ name: id, format: fileFormat, bytes: z.instanceof(Uint8Array) });
export type PickedFile = z.infer<typeof pickedFile>;

// id: the project's id, which project groups hold.
export const recentProject = z.strictObject({ id, path: id, name: id, openedAt: isoTime });
export type RecentProject = z.infer<typeof recentProject>;

/** warnings: plain-English notes for the user, such as library versions that differ from the file's (5.11). */
export const openedProject = z.strictObject({
  project,
  path: id.nullable(),
  log: z.array(logEntry),
  warnings: z.array(z.string()),
});
export type OpenedProject = z.infer<typeof openedProject>;

export const settings = z.strictObject({
  explanations: z.enum(['concise', 'detailed']),
  // How-to hints retired once their action was done (section 10); Show tips again empties it.
  tipsDone: z.array(id),
});
export type Settings = z.infer<typeof settings>;

export const appInfo = z.strictObject({ version: id, electron: id, chrome: id, node: id });
export type AppInfo = z.infer<typeof appInfo>;

export const channels = {
  'app:info': { input: none, output: appInfo },
  // After app:closeRequested, once the open project is closed: the app quits.
  'app:quit': { input: none, output: done },
  // The update check, the only request that leaves the app in Phase 1 (section 6).
  'app:checkUpdate': { input: none, output: z.strictObject({ version: id, url: z.url() }).nullable() },
  'settings:get': { input: none, output: settings },
  'settings:set': { input: settings, output: done },
  // Opens the file dialog for CSV, XLSX or .dta and reads the chosen file; null when cancelled.
  'dataset:pick': { input: none, output: pickedFile.nullable() },
  // Which of File › Export's items apply: a project is open, an estimand is open.
  'menu:exports': { input: z.strictObject({ project: z.boolean(), estimand: z.boolean() }), output: done },
  // A copied table in the two forms Word, Excel and Google Docs paste (5.10).
  'clipboard:table': { input: z.strictObject({ html: z.string(), text: z.string() }), output: done },
  // Saves a report (HTML) or the Python script where the user picks in main's dialog; the path, or null when cancelled.
  'file:save': { input: z.strictObject({ name: id, kind: z.enum(['html', 'python']), content: document }), output: id.nullable() },
  'project:recent': { input: none, output: z.array(recentProject) },
  // Remove from list: the file stays on disk.
  'project:forget': { input: z.strictObject({ path: id }), output: done },
  // Project groups live beside the recent projects list, never in a .ctrs file (§7).
  'groups:list': { input: none, output: z.array(projectGroup) },
  'groups:create': { input: z.strictObject({ name: id }), output: projectGroup },
  'groups:rename': { input: z.strictObject({ groupId: id, name: id }), output: done },
  // Its projects move back to the ungrouped list.
  'groups:delete': { input: z.strictObject({ groupId: id }), output: done },
  // groupId null: out of every group. A project is in at most one group.
  'groups:move': { input: projectId.extend({ groupId: id.nullable() }), output: done },
  // Starts a new project's working copy, filed in a group from the start when groupId is set.
  'project:create': { input: z.strictObject({ project, groupId: id.nullable() }), output: done },
  // path null: show the open dialog; null when cancelled.
  'project:open': { input: z.strictObject({ path: id.nullable(), versions }), output: openedProject.nullable() },
  // Working copies a crash left behind, which the app offers to restore.
  'project:recoverable': { input: none, output: z.array(z.strictObject({ projectId: id, name: id, savedAt: isoTime })) },
  'project:restore': { input: projectId, output: openedProject },
  // Autosaves the project to its working copy.
  'project:write': { input: z.strictObject({ project }), output: done },
  // Keeps a dataset's bytes exactly as loaded, under its hash, in the working copy's data/.
  'project:addData': { input: projectId.extend({ hash: sha256, name: id, bytes: z.instanceof(Uint8Array) }), output: done },
  'project:readData': { input: projectId.extend({ hash: sha256 }), output: z.instanceof(Uint8Array) },
  // Appends, then fsyncs, before resolving: the bridge's reveal waits on it.
  'project:appendLog': { input: projectId.extend({ entries: z.array(logEntry).min(1) }), output: done },
  // A run's full results for the project file; write-only, so hidden numbers never travel back to the renderer.
  'project:recordResults': { input: projectId.extend({ runId: id, results: runResults }), output: done },
  // Writes the .ctrs file (temporary file, then rename); as: always ask where. null when the dialog is cancelled.
  // analysis: analysis.py, from the engine's exportPython, which main can't run. A saved project saved as another file
  // becomes a new project under a new id, filed in the same group; the old file keeps its own.
  'project:save': {
    input: projectId.extend({ as: z.boolean(), analysis: z.string(), versions }),
    output: z.strictObject({ path: id, projectId: id }).nullable(),
  },
  // The replication package (5.10): a .zip of the working copy's data and log, with this report (masked as the app
  // shows it), analysis.py and the versions, written where the user picks in main's dialog; null when cancelled.
  'project:exportPackage': { input: projectId.extend({ report: document, analysis: z.string(), versions }), output: id.nullable() },
  // Writes a saved project's .ctrs file; asks Save, Don't save or Cancel for a project never saved, where Don't save
  // deletes the working copy.
  'project:close': { input: projectId.extend({ analysis: z.string(), versions }), output: z.enum(['closed', 'cancelled']) },
} satisfies Record<string, { input: z.ZodType; output: z.ZodType }>;

export type Channels = typeof channels;
export type Channel = keyof Channels;
export type ChannelInput<C extends Channel> = z.infer<Channels[C]['input']>;
export type ChannelOutput<C extends Channel> = z.infer<Channels[C]['output']>;

/** The Export submenu's items (5.10): this estimand's report, the combined report, the script, the replication package. */
export const exportKind = z.enum(['report', 'projectReport', 'python', 'package']);
export type ExportKind = z.infer<typeof exportKind>;

/** A File menu command, which the renderer carries out as its own buttons do. sample: File › Open sample dataset. */
export const menuCommand = z.union([
  z.strictObject({ command: z.enum(['new', 'open', 'save', 'saveAs', 'close']) }),
  z.strictObject({ command: z.literal('sample'), sample: sampleName }),
  z.strictObject({ command: z.literal('export'), export: exportKind }),
]);
export type MenuCommand = z.infer<typeof menuCommand>;

/**
 * Messages main sends unprompted: a .ctrs opened from the OS, a File menu command, and the window closing or the app
 * quitting while a project is open.
 */
export const events = {
  'app:menu': menuCommand,
  'project:openRequested': z.strictObject({ path: id }),
  // The store closes the project as Close does, then sends app:quit; Cancel keeps the app running (5.11).
  'app:closeRequested': z.undefined(),
} satisfies Record<string, z.ZodType>;
export type AppEvent = keyof typeof events;

/** window.ceteris, exposed by the preload. */
export type CeterisApi = {
  invoke<C extends Channel>(channel: C, ...input: ChannelInput<C> extends undefined ? [] : [ChannelInput<C>]): Promise<ChannelOutput<C>>;
  on<E extends AppEvent>(event: E, listener: (payload: z.infer<(typeof events)[E]>) => void): () => void;
};
