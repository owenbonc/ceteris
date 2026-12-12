// Agent C: project files (5.11) and the recent list with its groups, which live in the settings folder (§7).
import type { BrowserWindow } from 'electron';
import type { Handlers } from '../ipc';

export type ProjectChannel = Extract<keyof Handlers, `project:${string}` | `groups:${string}`>;
export type ProjectHandlers = Pick<Handlers, ProjectChannel>;

/** userData: the app's settings folder; window: the open window, for dialogs. */
export type ProjectContext = { userData: string; window(): BrowserWindow | null };

const stub = (name: string) => () => Promise.reject(new Error(`not implemented: ${name}`));

export function projectHandlers(_context: ProjectContext): ProjectHandlers {
  return {
    'project:recent': stub('project:recent'),
    'project:forget': stub('project:forget'),
    'groups:list': stub('groups:list'),
    'groups:create': stub('groups:create'),
    'groups:rename': stub('groups:rename'),
    'groups:delete': stub('groups:delete'),
    'groups:move': stub('groups:move'),
    'project:create': stub('project:create'),
    'project:open': stub('project:open'),
    'project:recoverable': stub('project:recoverable'),
    'project:restore': stub('project:restore'),
    'project:write': stub('project:write'),
    'project:addData': stub('project:addData'),
    'project:readData': stub('project:readData'),
    'project:appendLog': stub('project:appendLog'),
    'project:recordResults': stub('project:recordResults'),
    'project:save': stub('project:save'),
    'project:close': stub('project:close'),
  };
}
