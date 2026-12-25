// The start screen (4.1): one composer for a question, a dataset or both, from which the app picks the track; and, on
// the question-first track, the screen that asks for the estimand's dataset.
import { SAMPLES, sampleName, type PickedFile, type Thread } from '@ceteris/contracts';
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { actions, plainMessage, useGroups, useRecentProjects, useRecoverable, useSession, type DatasetSource } from '../state';
import { Button, IconButton, Tip, cx } from '../ui/buttons';
import { Chip, Notice } from '../ui/card';
import { clock } from '../ui/format';
import { Icon } from '../ui/icons';
import { Menu, MenuChoices, MenuItem, MenuSeparator } from '../ui/menu';
import { useDraft, usePlaceKey } from '../ui/place';
import { attempt } from '../ui/failure';
import { IMPORT_TIP, NameField, addDatasetFromFile } from './Sidebar';

/** A crash left a working copy behind: offer it back (5.11), or say why it can't open. */
function Restore() {
  const recoverable = useRecoverable();
  const [hidden, setHidden] = useState<string[]>([]);
  const shown = recoverable.filter((r) => !hidden.includes(r.projectId));
  if (shown.length === 0) return null;
  return (
    <div className="restore">
      {shown.map((r) => (
    <Notice
      key={r.projectId}
      tone="info"
      actions={
        <>
          <Button variant="quiet" onClick={() => { setHidden([...hidden, r.projectId]); }}>
            Not now
          </Button>
          {r.refused === undefined && <Button onClick={() => { attempt(actions.restoreProject(r.projectId)); }}>Restore</Button>}
        </>
      }
    >
      {r.refused === undefined ? (
        <>
          Ceteris closed before <b>{r.name}</b> was saved. Its work up to {clock(r.savedAt)} can be restored.
        </>
      ) : (
        <>
          <b>{r.name}</b>: {r.refused}
        </>
      )}
    </Notice>
      ))}
    </div>
  );
}

/**
 * The group this screen files into, like the Claude desktop app's "Project or folder" control (4.1): a quiet pill whose
 * menu lists the groups, then New group, named in place, and No group once one is picked.
 */
function GroupPicker({ value, onChange, disabled }: { value: string | null; onChange: (groupId: string | null) => void; disabled: boolean }) {
  const groups = useGroups();
  const [naming, setNaming] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  const picked = groups.find((g) => g.id === value);
  if (naming)
    return (
      <NameField
        icon="folder"
        value="New group"
        label="Name the new group"
        hint="Enter creates it, Escape cancels"
        onDone={(name, byKey) => {
          flushSync(() => { setNaming(false); });
          if (byKey) pill.current?.focus();
          if (name) attempt(actions.createGroup(name).then((group) => { onChange(group.id); }));
        }}
      />
    );
  return (
    <Menu
      label="Group"
      trigger={
        <button ref={pill} type="button" className="picker" disabled={disabled} aria-label={`Group: ${picked?.name ?? 'No group'}`}>
          <Icon name="folder" small />
          <span className="nm">{picked?.name ?? 'No group'}</span>
          <Icon name="chevd" small className="picker-chev" />
        </button>
      }
    >
      {groups.length > 0 && (
        <>
          <MenuChoices value={picked?.id ?? ''} onChange={(id) => { onChange(id); }} options={groups.map((g) => ({ value: g.id, label: g.name }))} />
          <MenuSeparator />
        </>
      )}
      <MenuItem icon="plus" onClick={() => { setNaming(true); }}>
        New group
      </MenuItem>
      {picked && (
        <MenuItem icon="x" onClick={() => { onChange(null); }}>
          No group
        </MenuItem>
      )}
    </Menu>
  );
}

export function Start({ groupId }: { groupId: string | null }) {
  const key = usePlaceKey();
  // The samples help at the very start only: once there is a project they open from the File menu (4.1).
  const recent = useRecentProjects();
  const session = useSession();
  const first = recent?.length === 0 && session === null;
  const [picked, setPicked] = useState(groupId);
  const group = useGroups().find((g) => g.id === picked)?.id ?? null;
  const [question, setQuestion, clearQuestion] = useDraft(key, 'question', '');
  const [file, setFile, clearFile] = useDraft<PickedFile | null>(key, 'file', null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  // One line high; it grows only when the text runs past a line.
  useLayoutEffect(() => {
    const area = box.current;
    if (!area) return;
    area.style.height = '0px';
    area.style.height = `${String(Math.min(area.scrollHeight, 204))}px`;
    area.style.overflowY = area.scrollHeight > 204 ? 'auto' : 'hidden';
  }, [question]);

  async function start(dataset: DatasetSource | null) {
    if (busy || (!question.trim() && !dataset)) return;
    setBusy(true);
    setError(null);
    try {
      await actions.start({ question, dataset, groupId: group });
      clearQuestion();
      clearFile();
    } catch (failure) {
      setError(plainMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function attach() {
    const picked = await window.ceteris.invoke('dataset:pick').catch((failure: unknown) => {
      setError(plainMessage(failure));
      return null;
    });
    if (picked) setFile(picked);
    box.current?.focus();
  }

  const ready = question.trim() !== '' || file !== null;
  return (
    <div className="start">
      <div className="composer">
        <h1 className="start-title">What do you want to find out?</h1>
        <div className={cx('box', busy && 'box-busy')} aria-busy={busy}>
          <div className="box-row">
            <IconButton icon="clip" label="Attach a dataset: CSV, XLSX, XLS or Stata .dta" onClick={() => void attach()} disabled={busy} />
            <textarea
              ref={box}
              rows={1}
              value={question}
              placeholder="Ask a research question, or attach a dataset"
              aria-label="Research question. Enter starts; Shift and Enter adds a line"
              // The start screen exists to take this question.
              autoFocus
              onChange={(event) => { setQuestion(event.target.value); }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void start(file && { file });
                }
              }}
            />
            {ready && <IconButton icon="up" look="circle" label="Start" className="go" aria-disabled={busy} onClick={() => void start(file && { file })} />}
          </div>
          {file && (
            <div className="box-files">
              <Chip icon="file">
                <span className="nm">{file.name}</span>
                <IconButton icon="x" size="sm" label={`Remove ${file.name}`} onClick={clearFile} disabled={busy} />
              </Chip>
            </div>
          )}
        </div>
        <div className="under">
          <GroupPicker value={group} onChange={setPicked} disabled={busy} />
          <Tip label={IMPORT_TIP}>
            <button type="button" className="under-import" disabled={busy} onClick={() => { attempt(actions.openProject(null, { groupId: group })); }}>
              <Icon name="folder" small />
              Import project
            </button>
          </Tip>
        </div>
        {error && <Notice>{error}</Notice>}
        {busy && (
          <p className="small muted" role="status">
            {file ? `Reading ${file.name}…` : 'Starting…'}
          </p>
        )}
        {first && (
          <div className="samples">
            <span className="muted small">Samples</span>
            {sampleName.options.map((sample) => (
              <Tip key={sample} label={SAMPLES[sample].holds}>
                <button type="button" className="chip chip-button" aria-disabled={busy} onClick={() => void start({ sample })}>
                  {SAMPLES[sample].label}
                </button>
              </Tip>
            ))}
          </div>
        )}
      </div>
      <Restore />
    </div>
  );
}

/** The question-first track (4.1): the question is saved as the first estimand, and the project asks for its data. */
export function PickDataset({ thread }: { thread: Thread }) {
  const saved = thread.estimand.text;
  // Kept as the Estimand page keeps its question, so one whose save failed outlives this screen.
  const [typed, setTyped, clearTyped] = useDraft<string | null>(usePlaceKey(), 'question', null);
  const text = typed ?? saved;
  const latest = useRef(typed);
  latest.current = typed;
  const [editing, setEditing] = useState(typed !== null);
  const edit = useRef<HTMLButtonElement>(null);
  const stopEditing = () => {
    flushSync(() => { setEditing(false); });
    edit.current?.focus();
  };
  const save = async () => {
    stopEditing();
    try {
      await actions.editEstimand(thread.id, { text: text.trim() });
      // Typed since the save began, it is the next edit.
      if (latest.current === typed) clearTyped();
    } catch (failure) {
      setEditing(true);
      actions.fail(failure);
    }
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const hash = await addDatasetFromFile();
      if (hash) await actions.pickDataset(thread.id, hash);
    } catch (failure) {
      setError(plainMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="start">
      <div className="composer">
        <h1 className="start-title">Now pick a dataset</h1>
        {editing ? (
          <input
            className="field-input start-edit"
            data-editing
            value={text}
            aria-label="Your question. Enter saves, Escape cancels"
            autoFocus
            onChange={(event) => { setTyped(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Enter') event.preventDefault();
              if (event.key === 'Escape') {
                clearTyped();
                stopEditing();
              }
              if (event.key === 'Enter' && text.trim()) void save();
            }}
            onBlur={() => {
              if (text !== saved) return;
              clearTyped();
              setEditing(false);
            }}
          />
        ) : (
          <div className="asked">
            <span className="status status-looks-fine" aria-hidden="true">
              <Icon name="check" />
            </span>
            <b>{thread.estimand.text}</b>
            <IconButton ref={edit} icon="pen" label="Edit the question" onClick={() => { setEditing(true); }} />
          </div>
        )}
        <Button variant="primary" icon="folder" aria-disabled={busy} onClick={() => void choose()}>
          Choose a file
        </Button>
        {error && <Notice>{error}</Notice>}
        {busy && (
          <p className="small muted" role="status">
            Reading the file…
          </p>
        )}
      </div>
    </div>
  );
}
