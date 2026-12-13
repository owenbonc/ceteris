// The start screen (4.1): one composer for a question, a dataset or both, from which the app picks the track; and, on
// the question-first track, the screen that asks for the estimand's dataset.
import type { PickedFile, SampleName, Thread } from '@ceteris/contracts';
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { actions, useGroups, useRecentProjects, useRecoverable, useSession, type DatasetSource } from '../state';
import { Button, IconButton, cx } from '../ui/buttons';
import { Chip, Notice } from '../ui/card';
import { Icon } from '../ui/icons';
import { useDraft, usePlaceKey } from '../ui/place';
import { attempt, plainMessage } from '../ui/failure';
import { addDatasetFromFile } from './Sidebar';

const SAMPLES: [SampleName, string][] = [
  ['wage1', 'WAGE1'],
  ['wage2', 'WAGE2'],
  ['gpa1', 'GPA1'],
  ['hprice1', 'HPRICE1'],
  ['ceosal1', 'CEOSAL1'],
  ['401ksubs', '401KSUBS'],
];

/** A crash left a working copy behind: offer it back (5.11). */
function Restore() {
  const recoverable = useRecoverable();
  const [hidden, setHidden] = useState<string[]>([]);
  const shown = recoverable.filter((r) => !hidden.includes(r.projectId));
  return shown.map((r) => (
    <Notice
      key={r.projectId}
      tone="info"
      actions={
        <>
          <Button variant="quiet" onClick={() => { setHidden([...hidden, r.projectId]); }}>
            Not now
          </Button>
          <Button onClick={() => { attempt(actions.restoreProject(r.projectId)); }}>Restore</Button>
        </>
      }
    >
      Ceteris closed before <b>{r.name}</b> was saved. Its work up to {new Date(r.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} can be restored.
    </Notice>
  ));
}

export function Start({ groupId }: { groupId: string | null }) {
  const key = usePlaceKey();
  // The samples help at the very start only: once there is a project they open from the File menu (4.1).
  const recent = useRecentProjects();
  const session = useSession();
  const first = recent?.length === 0 && session === null;
  const group = useGroups().find((g) => g.id === groupId);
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
  }, [question]);

  async function start(dataset: DatasetSource | null) {
    if (busy || (!question.trim() && !dataset)) return;
    setBusy(true);
    setError(null);
    try {
      await actions.start({ question, dataset, groupId });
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
        <Restore />
        <h1 className="start-title">What do you want to find out?</h1>
        {group && (
          <p className="ingroup">
            <Icon name="folder" small />
            In <b>{group.name}</b>
          </p>
        )}
        <div className={cx('box', busy && 'box-busy')} aria-busy={busy}>
          <div className="box-row">
            <IconButton icon="clip" label="Attach a dataset: CSV, XLSX or Stata .dta" onClick={() => void attach()} disabled={busy} />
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
            {ready && <IconButton icon="up" look="circle" label="Start" className="go" disabled={busy} onClick={() => void start(file && { file })} />}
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
        {error && <Notice>{error}</Notice>}
        {busy && (
          <p className="small muted" role="status">
            {file ? `Reading ${file.name}…` : 'Starting…'}
          </p>
        )}
        {first && (
          <div className="samples">
            <span className="muted small">Samples</span>
            {SAMPLES.map(([sample, label]) => (
              <button key={sample} type="button" className="chip chip-button" disabled={busy} onClick={() => void start({ sample })}>
                {label}
              </button>
            ))}
          </div>
        )}
        <p className="muted small">Your data never leaves this device.</p>
      </div>
    </div>
  );
}

/** The question-first track (4.1): the question is saved as the first estimand, and the project asks for its data. */
export function PickDataset({ thread }: { thread: Thread }) {
  const [editing, setEditing] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  // Enter or Escape hands focus back to Edit the question; a click elsewhere keeps it where it went.
  const stopEditing = () => {
    flushSync(() => { setEditing(false); });
    edit.current?.focus();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose() {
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
            defaultValue={thread.estimand.text}
            aria-label="Your question. Enter saves, Escape cancels"
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Escape') stopEditing();
              if (event.key === 'Enter' && event.currentTarget.value.trim()) {
                const text = event.currentTarget.value.trim();
                stopEditing();
                attempt(actions.editEstimand(thread.id, { ...thread.estimand, text }));
              }
            }}
            onBlur={() => { setEditing(false); }}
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
        <Button variant="primary" icon="folder" disabled={busy} onClick={() => void choose()}>
          Choose a file
        </Button>
        {error && <Notice>{error}</Notice>}
        {busy && (
          <p className="small muted" role="status">
            Reading the file…
          </p>
        )}
        <p className="muted small">Your data never leaves this device.</p>
      </div>
    </div>
  );
}
