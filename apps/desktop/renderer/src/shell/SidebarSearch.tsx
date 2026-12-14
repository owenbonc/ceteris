import { Dialog } from '@base-ui/react/dialog';
import { projectSummary } from '@ceteris/project';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { actions, useArchived, useArchivedGroups, useGroups, useRecentProjects, useSession } from '../state';
import { IconButton, cx } from '../ui/buttons';
import { attempt } from '../ui/failure';
import { Icon, type IconName } from '../ui/icons';
import { STAGES, searchResults, type SearchResult, type SearchTab } from './tree';

const TABS: { tab: SearchTab; label: string }[] = [
  { tab: 'all', label: 'All' },
  { tab: 'project', label: 'Projects' },
  { tab: 'group', label: 'Groups' },
  { tab: 'estimand', label: 'Estimands' },
  { tab: 'dataset', label: 'Data' },
  { tab: 'archived', label: 'Archived' },
];

/** ⌘K on a Mac, Ctrl+K elsewhere. */
export const mac = navigator.userAgent.includes('Mac');
export const SEARCH_KEY = mac ? '⌘K' : 'Ctrl K';
export const isSearchKey = (event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) =>
  event.key.toLowerCase() === 'k' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey;

const days = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
/** When a project was last opened, in the palette's quiet words. */
function whenOpened(at: string, now: number): string {
  const ago = Math.max(0, Math.floor((now - Date.parse(at)) / 86_400_000));
  if (ago < 7) return days.format(-ago, 'day');
  if (ago < 30) return days.format(-Math.floor(ago / 7), 'week');
  if (ago < 365) return days.format(-Math.floor(ago / 30), 'month');
  return days.format(-Math.floor(ago / 365), 'year');
}

function icon(result: SearchResult): IconName {
  switch (result.kind) {
    case 'project':
    case 'archived':
      return STAGES[result.project.stage].icon;
    case 'group':
    case 'archivedGroup':
      return 'folder';
    case 'estimand':
      return 'help';
    case 'dataset':
      return 'file';
  }
}

function meta(result: SearchResult, now: number): string | null {
  if (result.kind === 'group' || result.kind === 'archivedGroup') return null;
  if (result.kind !== 'project' && result.kind !== 'archived') return result.project.name;
  const when = result.project.open ? 'Open now' : result.openedAt && whenOpened(result.openedAt, now);
  return result.kind === 'archived' && result.group !== null ? [result.group, when].filter(Boolean).join(' · ') : when;
}

/**
 * Opens a result: an estimand or dataset opens its project there; a group opens in the sidebar through onGroup; an
 * archived project opens and so comes back to the sidebar, and an archived group is restored and opens there (4.1).
 */
function choose(result: SearchResult, onGroup: (groupId: string) => void): void {
  if (result.kind === 'group') {
    onGroup(result.groupId);
    return;
  }
  if (result.kind === 'archivedGroup') {
    attempt(actions.archiveGroup(result.groupId, false).then(() => { onGroup(result.groupId); }));
    return;
  }
  const { project } = result;
  const place =
    result.kind === 'estimand'
      ? ({ screen: 'estimand', threadId: result.threadId, step: 'estimand' } as const)
      : result.kind === 'dataset'
        ? ({ screen: 'dataset', dataset: result.hash, step: 'data' } as const)
        : undefined;
  if (project.open) {
    if (place) actions.navigate(place);
  } else attempt(actions.openListed(project, place && { place }));
}

export function SearchPalette({ open, onOpenChange, onGroup }: { open: boolean; onOpenChange: (open: boolean) => void; onGroup: (groupId: string) => void }) {
  const recent = useRecentProjects();
  const groups = useGroups();
  const archivedGroups = useArchivedGroups();
  const archived = useArchived();
  const session = useSession();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<SearchTab>('all');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  // A group opens in the sidebar and takes focus there; everything else hands focus back to where it was.
  const returnFocus = useRef(true);
  const id = useId();

  const openProject = session && { id: session.project.id, name: session.project.name, path: session.path, createdAt: session.project.createdAt, ...projectSummary(session.project) };
  const results = open ? searchResults(recent ?? [], [...groups, ...archivedGroups], openProject, archived, tab, query) : [];
  const current = results[Math.min(active, results.length - 1)];
  const now = Date.now();

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, tab, query]);

  const reset = () => {
    setQuery('');
    setTab('all');
    setActive(0);
    returnFocus.current = true;
  };
  const pick = (result: SearchResult) => {
    returnFocus.current = result.kind !== 'group' && result.kind !== 'archivedGroup';
    onOpenChange(false);
    choose(result, onGroup);
  };
  const restore = (result: SearchResult) => {
    if (result.kind === 'archived') attempt(actions.archiveProject(result.project.id, false));
    else if (result.kind === 'archivedGroup') attempt(actions.archiveGroup(result.groupId, false));
  };
  const moveTab = (by: number) => {
    const at = TABS.findIndex((t) => t.tab === tab);
    setTab(TABS[(at + by + TABS.length) % TABS.length]?.tab ?? 'all');
    setActive(0);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((a) => Math.max(0, Math.min(results.length - 1, Math.min(a, results.length - 1) + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && plain) {
      event.preventDefault();
      moveTab(event.key === 'ArrowRight' ? 1 : -1);
    } else if (event.key === 'Enter' && event.shiftKey && (current?.kind === 'archived' || current?.kind === 'archivedGroup')) {
      event.preventDefault();
      restore(current);
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && current) {
      event.preventDefault();
      pick(current);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(opened) => {
        if (!opened) reset();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="scrim scrim-peek" />
        <Dialog.Popup className="palette" aria-label="Search" finalFocus={() => returnFocus.current}>
          <div className="pal-head">
            <Icon name="search" />
            <input
              className="pal-input"
              value={query}
              placeholder="Search projects, groups, estimands and data"
              aria-label="Search"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={`${id}-list`}
              aria-activedescendant={current && `${id}-${current.key}`}
              aria-describedby={`${id}-keys`}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
            />
            <Dialog.Close render={<IconButton icon="x" label="Close" />} />
          </div>
          <div className="pal-tabs" role="tablist" aria-label="Type">
            {TABS.map((t) => (
              <button
                key={t.tab}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={tab === t.tab}
                aria-controls={`${id}-list`}
                className={cx('pal-tab', tab === t.tab && 'cur')}
                // The search field keeps focus, so typing carries on after a click on a tab.
                onMouseDown={(event) => { event.preventDefault(); }}
                onClick={() => {
                  setTab(t.tab);
                  setActive(0);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <ul className="pal-list" id={`${id}-list`} role="listbox" aria-label="Results" ref={list}>
            {results.map((result) => (
              <li
                key={result.key}
                id={`${id}-${result.key}`}
                role="option"
                aria-selected={result === current}
                className={cx('pal-row', result === current && 'cur')}
                onMouseDown={(event) => { event.preventDefault(); }}
                onMouseMove={() => { setActive(results.indexOf(result)); }}
                onClick={() => { pick(result); }}
              >
                <Icon name={icon(result)} />
                <span className="nm">{result.name}</span>
                <span className="pal-meta">{meta(result, now)}</span>
                {(result.kind === 'archived' || result.kind === 'archivedGroup') && (
                  // Shift+Enter does the same from the keyboard, as the footer says.
                  <IconButton
                    icon="unarchive"
                    size="sm"
                    label={`Restore ${result.name}`}
                    tabIndex={-1}
                    aria-hidden="true"
                    className="pal-restore"
                    onClick={(event) => {
                      event.stopPropagation();
                      restore(result);
                    }}
                  />
                )}
                {result === current && (
                  <kbd className="kbd pal-enter" aria-hidden="true">
                    ↵
                  </kbd>
                )}
              </li>
            ))}
          </ul>
          {results.length === 0 && (
            <p className="pal-empty muted" role="status">
              {query.trim() ? `Nothing matches “${query.trim()}”.` : tab === 'archived' ? 'Nothing archived.' : 'No projects, groups, estimands or data yet.'}
            </p>
          )}
          <footer className="pal-foot" id={`${id}-keys`}>
            <span>
              Close <kbd className="kbd">Esc</kbd>
            </span>
            <span>
              Change type <kbd className="kbd">←</kbd>
              <kbd className="kbd">→</kbd>
            </span>
            {tab === 'archived' && (
              <span>
                Restore <kbd className="kbd">⇧</kbd>
                <kbd className="kbd">↵</kbd>
              </span>
            )}
            <span>
              Open <kbd className="kbd">↵</kbd>
            </span>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
