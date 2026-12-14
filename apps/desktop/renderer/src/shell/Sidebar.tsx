import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type Modifier,
  type DragEndEvent,
} from '@dnd-kit/core';
import { menuCommand, type ProjectGroup, type SidebarLayout, type SidebarSort } from '@ceteris/contracts';
import { projectSummary } from '@ceteris/project';
import { cloneElement, useEffect, useId, useMemo, useRef, useState, type ReactElement, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref } from 'react';
import { actions, useArchived, useGroups, useRecentProjects, useRoute, useSession, useSidebarLayout, type Route } from '../state';
import { IconButton, Tip, cx } from '../ui/buttons';
import { ConfirmDialog } from '../ui/overlays';
import { Icon, type IconName } from '../ui/icons';
import { ContextMenu, Menu, MenuChoices, MenuItem, MenuSeparator, SubMenu } from '../ui/menu';
import { transition } from '../ui/transition';
import appIcon from '../../../../../docs/design/app-icon.svg';
import { attempt } from '../ui/failure';
import { ExportMenu } from './report/exports';
import { SEARCH_KEY, SearchPalette, isSearchKey, mac } from './SidebarSearch';
import { STAGES, STEP_NAMES, datasetChip, foldedTo, library, projectTree, type EstimandEntry, type ProjectRow } from './tree';

/** Show in Finder in each system's own words (4.1). */
const SHOW_FILE = mac ? 'Show in Finder' : navigator.userAgent.includes('Windows') ? 'Show in Explorer' : 'Show in folder';

/** Import project's words (4.1): it opens a saved file where it is, so it never says Open project or Open file. */
export const IMPORT_TIP = 'Open a saved Ceteris file (.ctrs)';

/** Picks a file in the system chooser and adds it to the open project (5.1). */
export async function addDatasetFromFile(): Promise<string | null> {
  const file = await window.ceteris.invoke('dataset:pick');
  return file ? actions.addDataset({ file }) : null;
}

/** An inline naming field: Enter or leaving it saves, Escape cancels. byKey: it ended from the keyboard, so focus goes back to its row. */
export function NameField({ icon, value, label, hint, onDone }: { icon?: IconName; value: string; label: string; hint: string; onDone: (name: string | null, byKey: boolean) => void }) {
  const [text, setText] = useState(value);
  const finished = useRef(false);
  const finish = (name: string | null, byKey: boolean) => {
    if (finished.current) return;
    finished.current = true;
    onDone(name?.trim() ? name.trim() : null, byKey);
  };
  return (
    <div className="name-field">
      <div className="name-row">
        {icon && <Icon name={icon} />}
        <input
          value={text}
          data-editing
          aria-label={label}
          aria-describedby="name-hint"
          autoFocus
          onFocus={(event) => { event.currentTarget.select(); }}
          onChange={(event) => { setText(event.target.value); }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            // Consumed, so the same key press can't activate the row that takes the focus next.
            event.preventDefault();
            finish(event.key === 'Enter' ? text : null, true);
          }}
          onBlur={() => { finish(text, false); }}
        />
      </div>
      <span className="small muted name-hint" id="name-hint">
        {hint}
      </span>
    </div>
  );
}

/** A section heading inside the open project, with its plus at the row's right end. */
function Section({ icon, label, open, onToggle, plus, children }: { icon: IconName; label: string; open: boolean; onToggle: () => void; plus: ReactNode; children: ReactNode }) {
  return (
    <div className="sect">
      <div className="strow hover-row">
        <button type="button" className="stg" aria-expanded={open} onClick={onToggle}>
          <Icon name={icon} small />
          <span>{label}</span>
          <Icon name="chev" small className="tw" />
        </button>
        {plus}
      </div>
      {open && <div className="steps">{children}</div>}
    </div>
  );
}

function StepLink({ label, here, onClick }: { label: string; here: boolean; onClick: () => void }) {
  return (
    <button type="button" className={cx('nav', here && 'cur')} aria-current={here ? 'page' : undefined} onClick={onClick}>
      {label}
    </button>
  );
}

function EstimandRow({ entry, route, open, onToggle }: { entry: EstimandEntry; route: Route; open: boolean; onToggle: () => void }) {
  const onPage = entry.here && route.screen === 'estimand' && route.step === 'estimand';
  const openPage = () => { actions.navigate({ screen: 'estimand', threadId: entry.id, step: 'estimand' }); };
  if (entry.writing)
    return (
      <button type="button" className={cx('stg', 'qe', 'qsk', onPage && 'cur')} aria-current={onPage ? 'page' : undefined} aria-label="New estimand, being written" onClick={openPage}>
        <span className="qt" aria-hidden="true">
          <span className="skeleton skq" />
          <span className="skeleton skc" />
        </span>
      </button>
    );
  return (
    <div className="ent">
      <Tip label={entry.question} side="right">
        <button
          type="button"
          className={cx('stg', 'qe', onPage && 'cur')}
          aria-current={onPage ? 'page' : undefined}
          aria-expanded={entry.steps.length > 0 ? open : undefined}
          aria-label={[entry.question, entry.dataset && `On ${entry.dataset}.`, entry.exploratory && `${entry.exploratory}.`].filter(Boolean).join(' ')}
          onClick={onPage ? onToggle : openPage}
        >
          <span className="qt">
            <span className="ql">
              {entry.question}
              {entry.steps.length > 0 && <Icon name="chev" small className="tw" />}
            </span>
            <span className="qm">
              {entry.dataset && <span className="chip chip-xs">{entry.dataset}</span>}
              {entry.exploratory && (
                <span className="xpl" aria-hidden="true">
                  <Icon name="compass" small />
                </span>
              )}
            </span>
          </span>
        </button>
      </Tip>
      {open && entry.steps.length > 0 && (
        <div className="steps">
          {entry.steps.map((step) => (
            <StepLink
              key={step}
              label={STEP_NAMES[step]}
              here={entry.here && route.screen === 'estimand' && route.step === step}
              onClick={() => { actions.navigate({ screen: 'estimand', threadId: entry.id, step }); }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** The open project's two sections (4.2): the section and entry the user is in are open; the rest fold, closed by default. */
function ProjectTree() {
  const session = useSession();
  const route = useRoute();
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  // A new place opens its own section and entry and closes what the user unfolded elsewhere.
  useEffect(() => { setFolds({}); }, [route]);
  if (!session) return null;
  const tree = projectTree(session.project, session.log, route);
  const isOpen = (id: string, here: boolean) => folds[id] ?? here;
  const toggle = (id: string, here: boolean) => { setFolds({ ...folds, [id]: !isOpen(id, here) }); };
  const datasetsOpen = isOpen('datasets', !tree.inEstimands);
  const estimandsOpen = isOpen('estimands', tree.inEstimands);
  const only = tree.datasets.length === 1 ? (tree.datasets[0]?.hash ?? null) : null;
  return (
    <div className="tree">
      <Section
        icon="tbl"
        label="Datasets"
        open={datasetsOpen}
        onToggle={() => { toggle('datasets', !tree.inEstimands); }}
        plus={<IconButton icon="plus" size="sm" label="Add dataset" className="gplus" onClick={() => { attempt(addDatasetFromFile()); }} />}
      >
        {tree.datasets.map((d) => (
          <div className="ent" key={d.hash}>
            <button type="button" className="stg" aria-expanded={isOpen(d.hash, d.here)} onClick={() => { toggle(d.hash, d.here); }}>
              <Icon name="file" small />
              <span className="nm">{d.name}</span>
              <Icon name="chev" small className="tw" />
            </button>
            {isOpen(d.hash, d.here) && (
              <div className="steps">
                {d.steps.map((step) => (
                  <StepLink
                    key={step}
                    label={STEP_NAMES[step]}
                    here={d.here && route.screen === 'dataset' && route.step === step}
                    onClick={() => { actions.navigate({ screen: 'dataset', dataset: d.hash, step }); }}
                  />
                ))}
              </div>
            )}
          </div>
        ))}
      </Section>
      {tree.estimands.length > 0 && (
        <Section
          icon="help"
          label="Estimands"
          open={estimandsOpen}
          onToggle={() => { toggle('estimands', tree.inEstimands); }}
          plus={<IconButton icon="plus" size="sm" label="New estimand" className="gplus" onClick={() => { attempt(actions.newEstimand('', only)); }} />}
        >
          {tree.estimands.map((entry) => (
            <EstimandRow key={entry.id} entry={entry} route={route} open={isOpen(entry.id, entry.here)} onToggle={() => { toggle(entry.id, entry.here); }} />
          ))}
        </Section>
      )}
    </div>
  );
}

// The lifted pill hangs just below the pointer, as in the Claude desktop app, so the row under it stays visible as the target.
const belowPointer: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!(activatorEvent instanceof PointerEvent) || !draggingNodeRect) return transform;
  return { ...transform, x: transform.x + activatorEvent.clientX - draggingNodeRect.left - 24, y: transform.y + activatorEvent.clientY - draggingNodeRect.top + 12 };
};

type Naming = { kind: 'group'; moveProject?: string } | { kind: 'renameGroup'; groupId: string } | { kind: 'renameProject'; projectId: string };

function ProjectItem({
  row,
  groups,
  groupId,
  dragging,
  naming,
  setNaming,
  folded,
  onFold,
  onNewGroup,
  focusRow,
}: {
  row: ProjectRow;
  groups: ProjectGroup[];
  groupId: string | null;
  dragging: boolean;
  naming: Naming | null;
  setNaming: (naming: Naming | null) => void;
  folded: boolean;
  onFold: () => void;
  onNewGroup: () => void;
  focusRow: (id: string) => void;
}) {
  const { setNodeRef, listeners } = useDraggable({ id: row.id, data: { kind: 'project', name: row.name, groupId } });
  const [menu, setMenu] = useState(false);
  const session = useSession();
  const route = useRoute();
  if (naming?.kind === 'renameProject' && naming.projectId === row.id)
    return (
      <NameField
        icon={STAGES[row.stage].icon}
        value={row.name}
        label={`Rename the project ${row.name}`}
        hint="Enter saves, Escape cancels"
        onDone={(name, byKey) => {
          setNaming(null);
          if (byKey) focusRow(row.id);
          if (!name || name === row.name) return;
          if (row.open) attempt(actions.renameProject(name));
          else attempt(actions.renameListedProject(row.id, name));
        }}
      />
    );
  const move = (target: string) => { attempt(actions.moveToGroup(row.id, target === '' ? null : target)); };
  const stage = STAGES[row.stage];
  const chip = row.open ? null : datasetChip(row);
  return (
    <>
      <div className={cx('sessrow', 'hover-row', dragging && 'drag-source')} onContextMenu={rowMenu(() => { setMenu(true); })}>
        <button
          type="button"
          ref={setNodeRef}
          {...listeners}
          data-row={row.id}
          className="nav sess"
          aria-expanded={row.open ? !folded : undefined}
          aria-description={[`In ${stage.name}`, chip && `on ${chip}`].filter(Boolean).join(', ')}
          onClick={() => {
            if (row.open) onFold();
            else attempt(actions.openListed(row));
          }}
        >
          <Icon name={stage.icon} />
          <span className="nm">{row.name}</span>
          {row.open && <Icon name="chev" small className="tw" />}
          {chip && (
            <span className="end small sess-ds" aria-hidden="true">
              {chip}
            </span>
          )}
        </button>
        <Menu label="Project menu" open={menu} onOpenChange={setMenu} trigger={<IconButton icon="dots" size="sm" label={`${row.name}: project menu`} className="hv ov" />}>
          <MenuItem icon="pen" onClick={() => { setNaming({ kind: 'renameProject', projectId: row.id }); }}>
            Rename
          </MenuItem>
          <SubMenu icon="folder" label="Move to group">
            <MenuChoices
              value={groupId ?? ''}
              onChange={move}
              options={[...groups.map((g) => ({ value: g.id, label: g.name })), { value: '', label: 'No group', hint: 'Back to Projects' }]}
            />
            <MenuSeparator />
            <MenuItem icon="plus" onClick={onNewGroup}>
              New group
            </MenuItem>
          </SubMenu>
          {row.open && session && (
            <>
              <MenuSeparator />
              <ExportMenu session={session} threadId={route.screen === 'estimand' ? route.threadId : null} />
            </>
          )}
          {row.path && (
            <MenuItem icon="folder" onClick={() => { attempt(actions.revealProject(row.id)); }}>
              {SHOW_FILE}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem icon="archive" hint={row.open ? 'Closes it; find it in Search, under Archived' : 'Find it in Search, under Archived'} onClick={() => { attempt(actions.archiveProject(row.id, true)); }}>
            Archive
          </MenuItem>
          {!row.open &&
            (row.path ? (
              <MenuItem icon="x" hint="Keeps the project file" onClick={() => { attempt(actions.forgetProject(row.id)); }}>
                Remove from the list
              </MenuItem>
            ) : (
              <MenuItem icon="trash" hint="Asks first; it can’t be undone" onClick={() => { attempt(actions.deleteProject(row.id)); }}>
                Delete project…
              </MenuItem>
            ))}
        </Menu>
      </div>
      {row.open && !folded && !dragging && <ProjectTree />}
    </>
  );
}

/** A right-click or Control-click on a group's or project's row opens that row's own menu, not the sidebar's (4.1). */
const rowMenu = (open: () => void) => (event: ReactMouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
  open();
};

/** Shift+F10 and the context-menu key open the menu of what has focus, as a right-click on it would. */
function menuKey(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
  if (!(event.target instanceof HTMLElement) || event.target.closest('[data-editing]')) return;
  event.preventDefault();
  const box = event.target.getBoundingClientRect();
  event.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 12, clientY: box.bottom }));
}

function GroupBlock({ id, label, valid, children }: { id: string; label: string; valid: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id, data: { name: label }, disabled: !valid });
  return (
    <div ref={setNodeRef} className={cx('pgrp', isOver && valid && 'drop-target')}>
      {children}
    </div>
  );
}

type Section = SidebarLayout['first'];
const SECTION_NAMES: Record<Section, string> = { groups: 'Groups', projects: 'Projects' };
const other = (section: Section): Section => (section === 'groups' ? 'projects' : 'groups');

/** A section of the sidebar: a drop target only while the other section's heading is dragged. */
function SectionZone({ section, dragged, children }: { section: Section; dragged: Section | null; children: ReactNode }) {
  const valid = dragged === other(section);
  const { setNodeRef, isOver } = useDroppable({ id: `zone:${section}`, data: { name: SECTION_NAMES[section] }, disabled: !valid });
  return (
    <div ref={setNodeRef} className={cx('side-sec', isOver && valid && 'drop-target')} data-section={section}>
      {children}
    </div>
  );
}

/**
 * Makes a section's heading its handle (4.1): it drags to swap the two sections and moves with Alt and the up or down
 * arrow. Inside the DndContext, which a hook in the sidebar itself would sit outside of.
 */
function SectionHandle({ section, keysId, onMove, children }: { section: Section; keysId: string; onMove: (section: Section, up: boolean) => void; children: ReactElement<Record<string, unknown>> }) {
  const { setNodeRef, listeners } = useDraggable({ id: `section:${section}`, data: { kind: 'section', name: SECTION_NAMES[section] } });
  return cloneElement(children, {
    ref: setNodeRef,
    ...listeners,
    'data-row': section,
    'aria-describedby': keysId,
    'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      onMove(section, event.key === 'ArrowUp');
    },
  });
}

/** reveal: a group Search opened, which unfolds and takes focus; n tells one opening of the same group from the next. */
function Expanded({
  onCollapse,
  collapseRef,
  onSearch,
  reveal,
}: {
  onCollapse: () => void;
  collapseRef: Ref<HTMLButtonElement>;
  onSearch: () => void;
  reveal: { groupId: string; n: number } | null;
}) {
  const session = useSession();
  const recent = useRecentProjects();
  const groups = useGroups();
  const archived = useArchived();
  const layout = useSidebarLayout();
  const route = useRoute();
  const [moved, setMoved] = useState<{ projectId: string; groupId: string | null }>();
  const [active, setActive] = useState<{ kind: 'project'; id: string; name: string; groupId: string | null } | { kind: 'section'; section: Section } | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<ProjectGroup | null>(null);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [folded, setFolded] = useState(false);
  const [groupMenu, setGroupMenu] = useState<string | null>(null);
  const [said, say] = useState('');
  const keysId = useId();
  const open = session && { id: session.project.id, name: session.project.name, path: session.path, createdAt: session.project.createdAt, ...projectSummary(session.project) };
  const list = library(recent ?? [], groups, open, { sort: layout.sort, archived, moved });
  const shown = foldedTo(list, layout.folded);
  const fold = (section: Section, folded: boolean) => {
    if (layout.folded[section] !== folded) attempt(actions.setSidebarLayout({ folded: { ...layout.folded, [section]: folded } }));
  };
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [focusing, focusRow] = useState<string | null>(null);
  useEffect(() => {
    if (focusing === null) return;
    document.querySelector<HTMLElement>(`[data-row="${CSS.escape(focusing)}"]`)?.focus();
    focusRow(null);
  }, [focusing]);

  const openId = session?.project.id;
  const home = list.groups.find((g) => g.projects.some((p) => p.id === openId))?.group.id;
  useEffect(() => {
    if (home) setOpenGroups((ids) => new Set(ids).add(home));
    setFolded(false);
  }, [openId, home]);

  useEffect(() => {
    if (!reveal) return;
    fold('groups', false);
    setOpenGroups((ids) => new Set(ids).add(reveal.groupId));
    focusRow(reveal.groupId);
  }, [reveal]);

  const toggleGroup = (id: string) => { setOpenGroups((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    }); };

  const order: Section[] = layout.first === 'groups' ? ['groups', 'projects'] : ['projects', 'groups'];
  const movedWords = (first: Section) => `Groups moved ${first === 'groups' ? 'above' : 'below'} Projects.`;
  /** Puts first at the top: from the keyboard or the menu the sections slide past each other; a drop lands at once. */
  const putFirst = (first: Section, slide: boolean) => {
    if (first === layout.first) return;
    const change = () => { attempt(actions.setSidebarLayout({ first })); };
    // A drop is announced by the drag's own words.
    if (!slide) {
      change();
      return;
    }
    transition('swap', change);
    say(movedWords(first));
  };
  const moveSection = (section: Section, up: boolean) => { putFirst(up ? section : other(section), true); };

  const names = useMemo(() => new Map(list.groups.map((g) => [`group:${g.group.id}`, g.group.name])), [list.groups]);
  const place = (id: string | number) => (id === 'projects' ? 'Projects' : (names.get(String(id)) ?? ''));
  const announcements: Announcements = {
    onDragStart: ({ active: a }) => `Picked up ${String(a.data.current?.name)}.`,
    onDragOver: ({ active: a, over }) => {
      if (!over) return undefined;
      if (a.data.current?.kind === 'section') return `${String(a.data.current.name)} is over ${String(over.data.current?.name)}. Release to swap the two sections.`;
      return `${String(a.data.current?.name)} is over ${over.id === 'projects' ? 'Projects. Release to take it out of its group.' : `${place(over.id)}. Release to file it there.`}`;
    },
    onDragEnd: ({ active: a, over }) => {
      if (!over) return `${String(a.data.current?.name)} put back.`;
      if (a.data.current?.kind === 'section') return movedWords(a.id === 'section:groups' ? 'projects' : 'groups');
      return `${String(a.data.current?.name)} moved to ${place(over.id)}.`;
    },
    onDragCancel: ({ active: a }) => `${String(a.data.current?.name)} put back.`,
  };

  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    setActive(null);
    if (!over) return;
    if (a.data.current?.kind === 'section') {
      putFirst(other(layout.first), false);
      return;
    }
    const projectId = String(a.id);
    const groupId = over.id === 'projects' ? null : String(over.id).slice('group:'.length);
    const mine = { projectId, groupId };
    setMoved(mine);
    attempt(actions.moveToGroup(projectId, groupId).finally(() => { setMoved((m) => (m === mine ? undefined : m)); }));
  };

  const finishGroup = (name: string | null, byKey: boolean) => {
    const moving = naming?.kind === 'group' ? naming.moveProject : undefined;
    setNaming(null);
    if (!name) {
      if (byKey) focusRow(moving ?? 'groups');
      return;
    }
    attempt(
      actions.createGroup(name).then(async (group) => {
        setOpenGroups((ids) => new Set(ids).add(group.id));
        if (moving) await actions.moveToGroup(moving, group.id);
        if (byKey) focusRow(moving ?? group.id);
      }),
    );
  };
  /** moveProject: the project to file in the new group, from its menu's Move to group. */
  const newGroup = (moveProject?: string) => {
    fold('groups', false);
    setNaming(moveProject === undefined ? { kind: 'group' } : { kind: 'group', moveProject });
  };
  const newProject = () => { actions.navigate({ screen: 'start', groupId: null }); };
  // The sidebar's menu and the View menu share these, so the two routes do the same thing (4.1).
  const sort = (next: SidebarSort) => { attempt(actions.setSidebarLayout({ sort: next })); };
  const swap = () => { putFirst(other(layout.first), true); };
  const collapseAll = () => {
    setOpenGroups(new Set());
    setFolded(true);
  };
  const expandAll = () => {
    setOpenGroups(new Set(groups.map((g) => g.id)));
    setFolded(false);
  };
  const view = useRef({ sort, swap, collapseAll, expandAll });
  view.current = { sort, swap, collapseAll, expandAll };
  useEffect(
    () =>
      window.ceteris.on('app:menu', (payload) => {
        const command = menuCommand.parse(payload);
        if (command.command === 'sort') view.current.sort(command.sort);
        else if (command.command === 'moveSections') view.current.swap();
        else if (command.command === 'collapseAll') view.current.collapseAll();
        else if (command.command === 'expandAll') view.current.expandAll();
      }),
    [],
  );

  const row = (r: ProjectRow, groupId: string | null) => (
    <ProjectItem
      key={r.id}
      row={r}
      groups={groups}
      groupId={groupId}
      dragging={active?.kind === 'project' && active.id === r.id}
      naming={naming}
      setNaming={setNaming}
      folded={folded}
      onFold={() => { setFolded(!folded); }}
      onNewGroup={() => { newGroup(r.id); }}
      focusRow={focusRow}
    />
  );
  const dragged = active?.kind === 'section' ? active.section : null;
  const heading = (section: Section) => (
    <h2 className="hf">
      <SectionHandle section={section} keysId={keysId} onMove={moveSection}>
        <button type="button" className="sech" aria-expanded={!layout.folded[section]} onClick={() => { fold(section, !layout.folded[section]); }}>
          {SECTION_NAMES[section]}
          <Icon name="chev" small className="tw" />
        </button>
      </SectionHandle>
    </h2>
  );

  const sections: Record<Section, ReactNode> = {
    groups: (
      <SectionZone key="groups" section="groups" dragged={dragged}>
        <div className="sechrow hover-row">
          {heading('groups')}
          <IconButton icon="plus" size="sm" label="New group" className="gplus" onClick={() => { newGroup(); }} />
        </div>
        {(naming?.kind === 'group' || shown.groups.length > 0) && (
          <div className="psec">
            {naming?.kind === 'group' && <NameField icon="folder" value="New group" label="Name the new group" hint="Enter creates it, Escape cancels" onDone={finishGroup} />}
            {shown.groups.map(({ group, projects, count }) => {
              const isOpen = openGroups.has(group.id);
              return (
                <GroupBlock key={group.id} id={`group:${group.id}`} label={group.name} valid={active?.kind === 'project' && active.groupId !== group.id}>
                  {naming?.kind === 'renameGroup' && naming.groupId === group.id ? (
                    <NameField
                      icon="folder"
                      value={group.name}
                      label={`Rename the group ${group.name}`}
                      hint="Enter saves, Escape cancels"
                      onDone={(name, byKey) => {
                        setNaming(null);
                        if (byKey) focusRow(group.id);
                        if (name && name !== group.name) attempt(actions.renameGroup(group.id, name));
                      }}
                    />
                  ) : (
                    <div className="sessrow hover-row" onContextMenu={rowMenu(() => { setGroupMenu(group.id); })}>
                      <button type="button" className="nav gh" data-row={group.id} aria-expanded={isOpen} onClick={() => { toggleGroup(group.id); }}>
                        <Icon name="folder" />
                        <span className="nm">{group.name}</span>
                        <Icon name="chev" small className="tw" />
                        {/* Holds the room the dots and plus show over, so a long name ends before them. */}
                        <span className="end cnt tn" aria-hidden="true">
                          {!isOpen && count}
                        </span>
                      </button>
                      <Menu
                        label="Group menu"
                        open={groupMenu === group.id}
                        onOpenChange={(next) => { setGroupMenu(next ? group.id : null); }}
                        trigger={<IconButton icon="dotsv" size="sm" label={`${group.name}: group menu, rename, archive or delete`} className="hv ov ov-group" />}
                      >
                        <MenuItem icon="pen" onClick={() => { setNaming({ kind: 'renameGroup', groupId: group.id }); }}>
                          Rename
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem icon="archive" hint="With every project in it; find them in Search, under Archived" onClick={() => { attempt(actions.archiveGroup(group.id, true)); }}>
                          Archive group
                        </MenuItem>
                        <MenuItem icon="trash" hint="Its projects move to Projects" onClick={() => { setDeleting(group); }}>
                          Delete group…
                        </MenuItem>
                      </Menu>
                      <IconButton
                        icon="plus"
                        size="sm"
                        label={`New project in ${group.name}`}
                        className="gplus"
                        onClick={() => { actions.navigate({ screen: 'start', groupId: group.id }); }}
                      />
                    </div>
                  )}
                  {isOpen && projects.length > 0 && <div className="steps gp">{projects.map((p) => row(p, group.id))}</div>}
                </GroupBlock>
              );
            })}
          </div>
        )}
      </SectionZone>
    ),
    projects: (
      <SectionZone key="projects" section="projects" dragged={dragged}>
        <GroupBlock id="projects" label="Projects" valid={active?.kind === 'project' && active.groupId !== null}>
          <div className="sechrow hover-row">{heading('projects')}</div>
          {shown.loose.map((p) => row(p, null))}
        </GroupBlock>
      </SectionZone>
    ),
  };

  return (
    <ContextMenu
      label="Sidebar menu"
      area={<aside className="side" aria-label="Sidebar" onKeyDown={menuKey} />}
      items={
        <>
          <MenuItem icon="plus" onClick={newProject}>
            New project
          </MenuItem>
          <MenuItem icon="folderplus" onClick={() => { newGroup(); }}>
            New group
          </MenuItem>
          <MenuSeparator />
          <SubMenu icon="lines" label="Sort by">
            <MenuChoices
              value={layout.sort}
              onChange={sort}
              options={[
                { value: 'recent', label: 'Recent' },
                { value: 'name', label: 'Name' },
                { value: 'created', label: 'Date created' },
              ]}
            />
          </SubMenu>
          <MenuItem icon={layout.first === 'groups' ? 'chevd' : 'chevu'} onClick={swap}>
            {layout.first === 'groups' ? 'Move Groups below Projects' : 'Move Groups above Projects'}
          </MenuItem>
          <MenuItem icon="minus" onClick={collapseAll}>
            Collapse all
          </MenuItem>
          <MenuItem icon="expand" onClick={expandAll}>
            Expand all
          </MenuItem>
        </>
      }
    >
      <div className="brand">
        <img className="brand-mark" src={appIcon} alt="" width={22} height={22} />
        Ceteris
        <IconButton ref={collapseRef} icon="panel" label="Collapse sidebar" className="brand-end" onClick={onCollapse} />
      </div>
      <Tip label="New project">
        <button type="button" className={cx('nav', 'new-row', route.screen === 'start' && 'cur')} aria-label="New project" onClick={newProject}>
          <Icon name="plus" />
          New
        </button>
      </Tip>
      {/* Never selected: the palette opens over the app and is not a page (4.1). */}
      <button type="button" className="nav search-row" aria-haspopup="dialog" aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} onClick={onSearch}>
        <Icon name="search" />
        Search
        <kbd className="kbd search-key" aria-hidden="true">
          {SEARCH_KEY}
        </kbd>
      </button>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        accessibility={{ announcements }}
        onDragStart={({ active: a }) => {
          const data = a.data.current;
          setActive(
            data?.kind === 'section'
              ? { kind: 'section', section: String(a.id).slice('section:'.length) as Section }
              : { kind: 'project', id: String(a.id), name: String(data?.name), groupId: (data?.groupId as string | null) ?? null },
          );
        }}
        onDragCancel={() => { setActive(null); }}
        onDragEnd={onDragEnd}
      >
        <nav className="sesslist" aria-label="Projects">
          {order.map((section) => sections[section])}
        </nav>
        <DragOverlay dropAnimation={null} modifiers={[belowPointer]}>
          {active && (
            <span className="nav sess lift">
              <span className="nm">{active.kind === 'section' ? SECTION_NAMES[active.section] : active.name}</span>
            </span>
          )}
        </DragOverlay>
      </DndContext>
      <span hidden id={keysId}>
        Alt with the up or down arrow moves this section. Shift F10 opens the sidebar’s menu.
      </span>
      <p className="sr-said" role="status">
        {said}
      </p>
      <button type="button" className={cx('nav', 'settings-row', route.screen === 'settings' && 'cur')} onClick={() => { actions.navigate({ screen: 'settings', page: 'general' }); }}>
        <Icon name="gear" />
        Settings
      </button>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={`Delete the group ${deleting?.name ?? ''}?`}
        description="Its projects move to Projects. Their files don't change."
        confirm="Delete group"
        destructive
        onConfirm={() => {
          if (deleting) attempt(actions.deleteGroup(deleting.id));
        }}
      />
    </ContextMenu>
  );
}

/** The collapsed rail: the actions only, as in ChatGPT; reaching a project means expanding the sidebar. */
function Rail({ onExpand, expandRef, onSearch }: { onExpand: () => void; expandRef: Ref<HTMLButtonElement>; onSearch: () => void }) {
  return (
    <aside className="rail" aria-label="Sidebar, collapsed">
      <IconButton ref={expandRef} icon="panel" look="circle" side="right" label="Expand sidebar" onClick={onExpand} />
      <IconButton icon="plus" look="circle" side="right" label="New project" onClick={() => { actions.navigate({ screen: 'start', groupId: null }); }} />
      <Tip
        side="right"
        label={
          <>
            <b>Import project</b>
            <span className="tip-sub">{IMPORT_TIP}</span>
          </>
        }
      >
        <button type="button" className="ib ib-md ib-circle" aria-label="Import project" aria-description={IMPORT_TIP} onClick={() => { attempt(actions.openProject(null)); }}>
          <Icon name="folder" />
        </button>
      </Tip>
      <IconButton icon="search" look="circle" side="right" label="Search" aria-haspopup="dialog" aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} onClick={onSearch} />
      <IconButton icon="gear" look="circle" side="right" label="Settings" className="rail-end" onClick={() => { actions.navigate({ screen: 'settings', page: 'general' }); }} />
    </aside>
  );
}

/** Both stay mounted, so folding the sidebar away and back keeps its open groups and sections. */
export function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [reveal, setReveal] = useState<{ groupId: string; n: number } | null>(null);
  const collapse = useRef<HTMLButtonElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isSearchKey(event) || document.querySelector('[role="dialog"], [role="alertdialog"], [data-editing]')) return;
      event.preventDefault();
      setSearching(true);
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); };
  }, []);
  // The button pressed disappears with its side, so focus moves to the one that brings it back.
  const fold = (next: boolean) => {
    transition(
      'fold',
      () => { setCollapsed(next); },
      () => { (next ? expand : collapse).current?.focus(); },
    );
  };
  return (
    <>
      <div className="side-wrap" hidden={collapsed}>
        <Expanded collapseRef={collapse} onCollapse={() => { fold(true); }} onSearch={() => { setSearching(true); }} reveal={reveal} />
      </div>
      <div className="side-wrap" hidden={!collapsed}>
        <Rail expandRef={expand} onExpand={() => { fold(false); }} onSearch={() => { setSearching(true); }} />
      </div>
      <SearchPalette
        open={searching}
        onOpenChange={setSearching}
        onGroup={(groupId) => {
          setCollapsed(false);
          setReveal((before) => ({ groupId, n: (before?.n ?? 0) + 1 }));
        }}
      />
    </>
  );
}
