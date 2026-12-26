// The renderer ↔ main API. Main parses every input with these schemas; the preload exposes only these channels.
import { z } from 'zod';
import { ask, askModel, askOutcome, askPlace, askRequest, askedFrom } from './ask';
import { initResult, runResults } from './engine';
import { logEntry } from './log';
import { datasetStep, estimandStep, fileFormat, isoTime, projectGroup, sampleName, sha256 } from './model';
import { project } from './project';

const id = z.string().min(1);
const none = z.undefined();
const done = z.void();
const projectId = z.strictObject({ projectId: id });
// The library versions the engine reported: a .ctrs file records them, and opening one compares them (5.11).
const versions = initResult.shape.versions;
// analysis.py and analysis.do as the engine wrote them.
const analysis = z.strictObject({ python: z.string(), stata: z.string() });
export type Analysis = z.infer<typeof analysis>;
// A report or script the renderer hands main to write; capped so one message can't exhaust main's memory.
const document = z.string().max(2 ** 25);

export const pickedFile = z.strictObject({ name: id, format: fileFormat, bytes: z.instanceof(Uint8Array) });
export type PickedFile = z.infer<typeof pickedFile>;

/** How far a project has got, by its furthest reached step (4.2): its sidebar row shows the stage's icon. */
export const projectStage = z.enum(['datasets', 'specify', 'conclude']);
export type ProjectStage = z.infer<typeof projectStage>;

/**
 * What the sidebar and Search show of a project that isn't open, recorded whenever it is written or closed: its stage,
 * its datasets by name and its estimands by question (4.1). Never a dataset's contents (rule 1).
 */
export const projectSummary = z.strictObject({
  stage: projectStage,
  datasets: z.array(z.strictObject({ hash: sha256, name: id })),
  estimands: z.array(z.strictObject({ id, question: id })),
});
export type ProjectSummary = z.infer<typeof projectSummary>;

// id: the project's id, which keys the list, groups and archived marks; path: its .ctrs file, null for a project with no
// file, which lives as its working copy (5.11); createdAt: for Sort by Date created.
export const recentProject = z.strictObject({ id, path: id.nullable(), name: id, openedAt: isoTime, createdAt: isoTime, ...projectSummary.shape });
export type RecentProject = z.infer<typeof recentProject>;

/**
 * The sidebar's own choices, kept beside the recent list (§7): which section comes first, the order inside each group
 * and in Projects, and which sections are folded to what the user is working in (4.1). Recent, the default, puts the
 * most recently opened first.
 */
export const sidebarLayout = z.strictObject({
  first: z.enum(['groups', 'projects']),
  sort: z.enum(['recent', 'name', 'created']),
  folded: z.strictObject({ groups: z.boolean(), projects: z.boolean() }),
});
export type SidebarLayout = z.infer<typeof sidebarLayout>;
export type SidebarSort = SidebarLayout['sort'];

/** A step inside a project, which reopening it returns to (section 10); kept beside the recent list, never in the file. */
export const projectPlace = z.discriminatedUnion('screen', [
  z.strictObject({ screen: z.literal('dataset'), dataset: sha256, step: datasetStep }),
  z.strictObject({ screen: z.literal('estimand'), threadId: id, step: estimandStep }),
]);
export type ProjectPlace = z.infer<typeof projectPlace>;

/**
 * warnings: plain-English notes for the user, such as library versions that differ from the file's (5.11); place: the
 * step that was open when it last closed.
 */
export const openedProject = z.strictObject({
  project,
  path: id.nullable(),
  log: z.array(logEntry),
  warnings: z.array(z.string()),
  place: projectPlace.nullable(),
});
export type OpenedProject = z.infer<typeof openedProject>;

/** The sidebar's width in points (4.1): the drag handle's range and where it starts and resets to. */
export const SIDEBAR_WIDTH = { min: 220, max: 420, start: 272 } as const;

/**
 * What the user unfolded in a project's sidebar tree (the Datasets and Estimands sections by those words, an entry by its
 * dataset hash or estimand id) and the step last open in each entry, which its row opens (4.1, section 10).
 */
export const projectView = z.strictObject({ open: z.array(id), last: z.record(id, z.union([datasetStep, estimandStep])) });
export type ProjectView = z.infer<typeof projectView>;

export const settings = z.strictObject({
  explanations: z.enum(['concise', 'detailed']),
  // How-to hints retired once their action was done (section 10); Show tips again empties it.
  tipsDone: z.array(id),
  // The release whose update notice was dismissed, which never shows again (section 6).
  updateDismissed: id.nullable(),
  sidebarWidth: z.number().int().min(SIDEBAR_WIDTH.min).max(SIDEBAR_WIDTH.max),
  // By project id, on the device and never in a project's file (4.1).
  projectViews: z.record(id, projectView),
  // AI autofill and the model that answers every ask (P3.1). The key is never a setting: see key:save.
  autofill: z.boolean(),
  model: askModel,
});
export type Settings = z.infer<typeof settings>;

/** What the app starts with, and what a setting missing or bad on disk falls back to. */
export const DEFAULT_SETTINGS: Settings = {
  explanations: 'concise',
  tipsDone: [],
  updateDismissed: null,
  sidebarWidth: SIDEBAR_WIDTH.start,
  projectViews: {},
  autofill: false,
  model: 'claude-sonnet-5-6',
};

// All the renderer ever learns of a saved key (rule 9): exactly four characters, so no answer can hold a whole one.
const lastFour = z.string().regex(/^[\w-]{4}$/, 'exactly four characters');

export const appInfo = z.strictObject({ version: id, electron: id, chrome: id, node: id });
export type AppInfo = z.infer<typeof appInfo>;

export const channels = {
  'app:info': { input: none, output: appInfo },
  // After app:closeRequested, once the open project is closed: the app quits.
  'app:quit': { input: none, output: done },
  // The renderer has subscribed to app:menu: main delivers the commands picked before then.
  'app:listening': { input: none, output: done },
  // The update check, the only request that leaves the app in Phase 1 (section 6).
  'app:checkUpdate': { input: none, output: z.strictObject({ version: id, url: z.url() }).nullable() },
  // Opens the release page app:checkUpdate answered in the user's browser; main refuses any other URL.
  'app:openUpdate': { input: z.strictObject({ url: id }), output: done },
  'settings:get': { input: none, output: settings },
  'settings:set': { input: settings, output: done },
  // Checks a pasted Anthropic key with Anthropic, then saves it encrypted; any answer but saved kept nothing (P3.1).
  // noKeychain: the system offers no keychain encryption, and the app never stores a key as plain text. key: printable
  // ASCII, because a header refuses anything else with an error that quotes it.
  'key:save': {
    input: z.strictObject({ key: z.string().trim().min(20).max(300).regex(/^[!-~]+$/) }),
    output: z.discriminatedUnion('result', [
      z.strictObject({ result: z.literal('saved'), lastFour }),
      z.strictObject({ result: z.enum(['notRecognised', 'unreachable', 'noKeychain']) }),
    ]),
  },
  // Removes the key, turns AI autofill off, ends the ask under way and drops those waiting (P3.1, P3.10).
  'key:forget': { input: none, output: done },
  'key:status': { input: none, output: z.strictObject({ lastFour: lastFour.nullable() }) },
  // Sends an ask of the open project once its turn comes, with the model in settings, and answers how it ended (P3.10). id:
  // the renderer's, as a run's is, so it can stop the ask while this waits. A request outside its job's schema is refused.
  'ask:send': {
    input: projectId.extend({ id, automatic: z.boolean(), ...askPlace, request: askRequest }).refine((input) => askedFrom(input.request, input), 'asked as its job is'),
    output: askOutcome,
  },
  // Stops one ask, under way or waiting its turn; one that has ended is left as it is.
  'ask:stop': { input: projectId.extend({ askId: id }), output: done },
  // Every ask of the open project, in the order they went.
  'ask:list': { input: projectId, output: z.array(ask) },
  // Opens the file dialog for CSV, XLSX, XLS or .dta and reads the chosen file; null when cancelled.
  'dataset:pick': { input: none, output: pickedFile.nullable() },
  // Which of File › Export's items apply: a project is open, it has an estimand, an estimand is open.
  'menu:exports': { input: z.strictObject({ project: z.boolean(), estimands: z.boolean(), estimand: z.boolean() }), output: done },
  // A copied table in the two forms Word, Excel and Google Docs paste (5.10).
  'clipboard:table': { input: z.strictObject({ html: z.string(), text: z.string() }), output: done },
  // Saves a report (HTML), the Python script or the Stata do-file where the user picks in main's dialog; the path, or null when cancelled.
  'file:save': { input: z.strictObject({ name: id, kind: z.enum(['html', 'python', 'stata']), content: document }), output: id.nullable() },
  'project:recent': { input: none, output: z.array(recentProject) },
  // Remove from list, for a project with a file: the file and any working copy stay on disk.
  'project:forget': { input: projectId, output: done },
  // Delete project…, for a project with no file that isn't open: asks first in main, then removes its working copy and
  // its entry; false when the user cancelled.
  'project:delete': { input: projectId, output: z.boolean() },
  // The ids of archived projects, which the sidebar leaves out and Search lists under Archived (4.1).
  'project:archived': { input: none, output: z.array(id) },
  // Archives a project in the recent list that isn't open (the renderer closes the open one first), or brings it back with
  // its group's row; its file is never read or written.
  'project:archive': { input: projectId.extend({ archived: z.boolean() }), output: done },
  // Shows a project's .ctrs file in the system's file manager, found by its id in main's own list, never a path the
  // renderer sends; a project with no file, or whose file has gone, answers why.
  'project:reveal': { input: projectId, output: done },
  'sidebar:get': { input: none, output: sidebarLayout },
  'sidebar:set': { input: sidebarLayout, output: done },
  // Project groups live beside the recent projects list, never in a .ctrs file (§7).
  'groups:list': { input: none, output: z.array(projectGroup) },
  'groups:create': { input: z.strictObject({ name: id }), output: projectGroup },
  'groups:rename': { input: z.strictObject({ groupId: id, name: id }), output: done },
  // Archive group: every project in it (none of them open) and the group's row; false brings them all back (4.1).
  'groups:archive': { input: z.strictObject({ groupId: id, archived: z.boolean() }), output: done },
  // Its projects move back to the ungrouped list.
  'groups:delete': { input: z.strictObject({ groupId: id }), output: done },
  // groupId null: out of every group. A project is in at most one group.
  'groups:move': { input: projectId.extend({ groupId: id.nullable() }), output: done },
  // Starts a new project's working copy, filed in a group from the start when groupId is set.
  'project:create': { input: z.strictObject({ project, groupId: id.nullable() }), output: done },
  // Import project's open dialog for a .ctrs file; null when cancelled.
  'project:pick': { input: none, output: id.nullable() },
  // groupId files it there; null keeps its group.
  'project:open': { input: z.strictObject({ path: id, groupId: id.nullable(), versions }), output: openedProject },
  // A .ctrs file the operating system asked to open, by the request id main sent with it: main keeps its path, and
  // opens it as project:open does, keeping its group. Each request opens once.
  'app:openRequested': { input: z.strictObject({ request: id, versions }), output: openedProject },
  // The renderer won't open that request, because the open project couldn't close: main forgets it.
  'app:openDropped': { input: z.strictObject({ request: id }), output: done },
  // Renames a project in the list that isn't open, in its .ctrs file (if it has one), its working copy and the list; the
  // open one renames through project:write.
  'project:rename': { input: projectId.extend({ name: id }), output: done },
  // Working copies a crash left ahead of their project's file, and any the list doesn't know, which the app offers back;
  // refused: why one can't open (it fails the check a .ctrs file gets), said in place of the offer.
  'project:recoverable': { input: none, output: z.array(z.strictObject({ projectId: id, name: id, savedAt: isoTime, refused: id.optional() })) },
  // Opens a project from its working copy: one with no file, or one a crash left behind.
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
  // analysis: analysis.py and analysis.do, from the engine's exports, which main can't run. A saved project saved as another file
  // becomes a new project under a new id, filed in the same group; the old file keeps its own.
  'project:save': {
    input: projectId.extend({ as: z.boolean(), analysis, versions }),
    output: z.strictObject({ path: id, projectId: id }).nullable(),
  },
  // The replication package (5.10): a .zip of the working copy's data and log, with this report (masked as the app
  // shows it), analysis.py, analysis.do and the versions, written where the user picks in main's dialog; null when cancelled.
  'project:exportPackage': { input: projectId.extend({ report: document, analysis, versions }), output: id.nullable() },
  // Never asks: a project with a file has it written, then its working copy goes; one with no file keeps its working
  // copy. A failed write keeps the project open. Closing a project that isn't open does nothing.
  // place: the step open as it closes, which reopening returns to; null keeps the one recorded before. file: what the
  // linked file records, null for a project with no file, whose close needs nothing from the engine.
  'project:close': {
    input: projectId.extend({ file: z.strictObject({ analysis, versions }).nullable(), place: projectPlace.nullable() }),
    output: done,
  },
} satisfies Record<string, { input: z.ZodType; output: z.ZodType }>;

export type Channels = typeof channels;
export type Channel = keyof Channels;
export type ChannelInput<C extends Channel> = z.infer<Channels[C]['input']>;
export type ChannelOutput<C extends Channel> = z.infer<Channels[C]['output']>;

/** The Export submenu's items (5.10): this estimand's report, the combined report, the two scripts, the replication package. */
export const exportKind = z.enum(['report', 'projectReport', 'python', 'stata', 'package']);
export type ExportKind = z.infer<typeof exportKind>;

/**
 * A File or View menu command, which the renderer carries out as its own buttons do. sample: File › Open sample dataset.
 * The View menu's are the sidebar's menu's second route (4.1): moveSections swaps Groups and Projects. openRequested: a
 * .ctrs file the operating system asked to open (a double-click), by its request id; openFailed: one it couldn't, and why.
 */
export const menuCommand = z.union([
  z.strictObject({ command: z.enum(['new', 'import', 'save', 'saveAs', 'close', 'moveSections', 'collapseAll', 'expandAll']) }),
  z.strictObject({ command: z.literal('sample'), sample: sampleName }),
  z.strictObject({ command: z.literal('export'), export: exportKind }),
  z.strictObject({ command: z.literal('sort'), sort: sidebarLayout.shape.sort }),
  z.strictObject({ command: z.literal('openRequested'), request: id }),
  z.strictObject({ command: z.literal('openFailed'), message: id }),
]);
export type MenuCommand = z.infer<typeof menuCommand>;

/** Messages main sends unprompted: a menu command, and the window closing or the app quitting while a project is open. */
export const events = {
  'app:menu': menuCommand,
  // The store closes the project as Close does, once every change is written, then sends app:quit (5.11).
  'app:closeRequested': z.undefined(),
} satisfies Record<string, z.ZodType>;
export type AppEvent = keyof typeof events;

/** window.ceteris, exposed by the preload. */
export type CeterisApi = {
  invoke<C extends Channel>(channel: C, ...input: ChannelInput<C> extends undefined ? [] : [ChannelInput<C>]): Promise<ChannelOutput<C>>;
  on<E extends AppEvent>(event: E, listener: (payload: z.infer<(typeof events)[E]>) => void): () => void;
};
