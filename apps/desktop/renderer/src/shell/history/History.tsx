// History (5.10): every run of the estimand, named by what changed, with its note and whether it was looked at. Shown
// once there is a second run (section 10). A run can start the next change, join the comparison, or become a
// robustness row of the locked model in one click, which counts as a look.
import type { Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';
import { useEffect, useRef, useState } from 'react';
import { actions, useSession } from '../../state';
import { Button, IconButton, cx } from '../../ui/buttons';
import { Panel } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { Icon } from '../../ui/icons';
import { useDraft, usePlaceKey } from '../../ui/place';
import { MAX_COMPARED } from './runs';
import './history.css';

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export type HistoryProps = {
  threadId: string;
  /** The run the step shows. */
  current: string | null;
  /** The runs side by side, or null while no comparison is open. */
  compared: string[] | null;
  onCompare: (runIds: string[] | null) => void;
  /** Start the next change from this run. */
  onStart: (run: Run) => void;
};

export function History({ threadId, current, compared, onCompare, onStart }: HistoryProps) {
  const session = useSession();
  const key = usePlaceKey();
  const [picked, setPicked] = useDraft<string[]>(key, 'history:picked', compared ?? []);
  const [noting, setNoting] = useState<string | null>(null);
  const [reopened, setReopened] = useState<string | null>(null);
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const runs = project?.runs.filter((r) => r.threadId === threadId) ?? [];
  // Re-estimating a model already run brings its run back: the same row, marked reopened, never a new one (5.10). A
  // run that existed when the step last changed run is reopened; one made since is new.
  const seen = useRef({ ids: new Set(runs.map((r) => r.id)), current, started: false });
  useEffect(() => {
    const before = seen.current;
    if (current === before.current) return;
    setReopened(current !== null && before.ids.has(current) && !before.started ? current : null);
    seen.current = { ids: new Set(runs.map((r) => r.id)), current, started: false };
  }, [current]);

  if (!project || !thread || runs.length < 2) return null;
  const number = (run: Run) => runs.indexOf(run) + 1;
  const locked = thread.lockedRunId;

  const pick = (runId: string, on: boolean) => {
    const next = on ? [...picked, runId] : picked.filter((id) => id !== runId);
    setPicked(next);
    if (compared) onCompare(next.length >= 2 ? next : null);
  };

  return (
    <Panel
      id="history"
      title="History"
      className="hist-card"
      actions={
        <Button
          variant="quiet"
          icon="cols"
          aria-pressed={compared !== null}
          disabled={compared === null && picked.length < 2}
          title={picked.length < 2 ? 'Tick two to four runs to compare them' : undefined}
          onClick={() => {
            onCompare(compared ? null : picked);
          }}
        >
          Compare
        </Button>
      }
    >
      <p className="hist-said" aria-live="polite">
        {reopened && `Reopened Run ${String(runs.findIndex((r) => r.id === reopened) + 1)}: the same model, so nothing was run again.`}
      </p>
      <ul className="hist-list">
        {[...runs].reverse().map((run) => {
          const n = String(number(run));
          const isCurrent = run.id === current;
          const full = picked.length >= MAX_COMPARED && !picked.includes(run.id);
          const lockedAt = thread.lockLog.filter((e) => e.runId === run.id).at(-1)?.at;
          return (
            <li key={run.id} className="hist-row">
              <div className="hist-line">
                <input
                  type="checkbox"
                  className="hist-pick"
                  aria-label={`Compare Run ${n}`}
                  title={full ? `Up to ${String(MAX_COMPARED)} runs side by side` : undefined}
                  checked={picked.includes(run.id)}
                  disabled={full}
                  onChange={(event) => {
                    pick(run.id, event.currentTarget.checked);
                  }}
                />
                <span className={cx('hist-name small', isCurrent && 'hist-current')}>{runName(project, run)}</span>
                <IconButton
                  icon="pen"
                  size="sm"
                  label={run.note ? `Edit the note on Run ${n}` : `Add a note to Run ${n}`}
                  onClick={() => {
                    setNoting(noting === run.id ? null : run.id);
                  }}
                />
                {!isCurrent && (
                  <IconButton
                    icon="branch"
                    size="sm"
                    label={`Start the next change from Run ${n}`}
                    onClick={() => {
                      seen.current.started = true;
                      onStart(run);
                    }}
                  />
                )}
                {locked !== null && run.id !== locked && !thread.robustness.includes(run.id) && (
                  <IconButton
                    icon="pin"
                    size="sm"
                    label={`Add Run ${n} as a robustness row. Counts as a look`}
                    onClick={() => {
                      attempt(actions.promote(threadId, run.id));
                    }}
                  />
                )}
              </div>
              {noting === run.id ? (
                <NoteField
                  run={run}
                  label={`Note on Run ${n}`}
                  onDone={() => {
                    setNoting(null);
                  }}
                />
              ) : (
                run.note && <span className="hist-note small">{run.note}</span>
              )}
              <span className="hist-meta small muted tn">
                Run {n}
                {isCurrent && ' · current'}
                {reopened === run.id && ' · reopened'}
                {run.lookedAt ? (
                  <>
                    {' · '}
                    <Icon name="eye" small /> <span>looked at {clock(run.lookedAt)}</span>
                  </>
                ) : (
                  ' · not looked at'
                )}
                {run.id === locked ? (
                  <>
                    {' · '}
                    <Icon name="lock" small /> <span>locked</span>
                  </>
                ) : (
                  lockedAt && ' · was locked'
                )}
                {thread.robustness.includes(run.id) && ' · robustness row'}
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** A run's note: Enter keeps it, Escape leaves it as it was; an empty note removes it. */
function NoteField({ run, label, onDone }: { run: Run; label: string; onDone: () => void }) {
  const [text, setText] = useState(run.note ?? '');
  // Enter or Escape has settled it, so the blur as the field goes adds nothing.
  const settled = useRef(false);
  const finish = (keep: boolean) => {
    if (settled.current) return;
    settled.current = true;
    if (keep && text.trim() !== (run.note ?? '')) attempt(actions.noteRun(run.id, text));
    onDone();
  };
  return (
    <input
      className="field-input hist-note-input"
      aria-label={label}
      placeholder="A note on this run"
      autoFocus
      value={text}
      onChange={(event) => {
        setText(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') finish(false);
        if (event.key === 'Enter') finish(true);
      }}
      onBlur={() => {
        finish(true);
      }}
    />
  );
}
