// History (5.10): every run of the estimand, named by what changed, with its note and whether it was looked at. Shown
// once there is a second run (section 10). A run can start the next change, join the comparison, or become a
// robustness row of the locked model in one click, which counts as a look.
import type { Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';
import { useState } from 'react';
import { actions, useSession } from '../../state';
import { Button, IconButton, Tip, cx } from '../../ui/buttons';
import { Panel } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { clock } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { isEnter, isEscape } from '../../ui/keys';
import { Sentence, isolated } from '../../ui/name';
import { useDraft, usePlaceKey } from '../../ui/place';
import { namesOf } from '../../workflows/regression/shared';
import { MAX_COMPARED, reopenedWords } from './runs';
import './history.css';

export type HistoryProps = {
  threadId: string;
  /** The run the step shows. */
  current: string | null;
  /** The last estimate found the current run's model already run and brought that run back (5.10). */
  reopened: boolean;
  /** The runs side by side, or null while no comparison is open. */
  compared: string[] | null;
  onCompare: (runIds: string[] | null) => void;
  /** Start the next change from this run. */
  onStart: (run: Run) => void;
};

export function History({ threadId, current, reopened, compared, onCompare, onStart }: HistoryProps) {
  const session = useSession();
  const key = usePlaceKey();
  const [picked, setPicked] = useDraft<string[]>(key, 'history:picked', compared ?? []);
  const [noting, setNoting] = useState<string | null>(null);
  // The card's live line after a start from a run that leaves rows out, while the model it was made under is on screen.
  const [said, setSaid] = useState<{ runId: string; text: string } | null>(null);
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const runs = project?.runs.filter((r) => r.threadId === threadId) ?? [];
  if (!project || !thread || runs.length < 2) return null;
  const number = (run: Run) => runs.indexOf(run) + 1;
  const names = namesOf(project);
  const locked = thread.lockedRunId;
  // The locked model's robustness rows (5.8); rows added under an earlier lock belong to that model.
  const isRow = (runId: string) => locked !== null && (thread.robustness[locked] ?? []).some((row) => row.runId === runId);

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
          off={compared === null && picked.length < 2 ? 'Tick two to four runs to compare them' : null}
          onClick={() => {
            onCompare(compared ? null : picked);
          }}
        >
          Compare
        </Button>
      }
    >
      <p className="hist-said" aria-live="polite">
        {said?.runId === current && !reopened && said.text}
        {reopened && reopenedWords(runs.findIndex((r) => r.id === current) + 1)}
      </p>
      <ul className="hist-list">
        {[...runs].reverse().map((run) => {
          const n = String(number(run));
          const isCurrent = run.id === current;
          const full = picked.length >= MAX_COMPARED && !picked.includes(run.id) ? `Up to ${String(MAX_COMPARED)} runs side by side` : null;
          const lockedAt = thread.lockLog.filter((e) => e.runId === run.id).at(-1)?.at;
          return (
            <li key={run.id} className="hist-row">
              <div className="hist-line">
                <Tip label={full} closeOnClick={false}>
                  <label className="tick-box">
                    <input
                      type="checkbox"
                      aria-label={`Compare Run ${n}`}
                      checked={picked.includes(run.id)}
                      aria-disabled={full !== null}
                      aria-description={full ?? undefined}
                      onChange={(event) => {
                        if (full === null) pick(run.id, event.currentTarget.checked);
                      }}
                    />
                  </label>
                </Tip>
                <span className={cx('hist-name small', isCurrent && 'hist-current')} title={isolated(runName(project, run), names)}>
                  <Sentence text={runName(project, run)} names={names} />
                </span>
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
                      const parent = run.spec.excludeRows?.length ? runs.find((r) => r.id === run.parentId) : undefined;
                      setSaid(parent ? { runId: parent.id, text: `Rows left out stay in Robustness. The equation starts from Run ${String(number(parent))}.` } : null);
                      onStart(run);
                    }}
                  />
                )}
                {locked !== null && run.id !== locked && !isRow(run.id) && (
                  <IconButton
                    icon="pin"
                    size="sm"
                    label={`Add Run ${n} as a robustness row. Counts as a look`}
                    onClick={() => {
                      attempt(actions.promote(threadId, locked, run.id));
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
                {isCurrent && reopened && ' · reopened'}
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
                {isRow(run.id) && ' · robustness row'}
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** A run's note: leaving the field keeps it, Enter leaves it, Escape puts it back first; an empty note removes it. */
function NoteField({ run, label, onDone }: { run: Run; label: string; onDone: () => void }) {
  const note = run.note ?? '';
  return (
    <input
      className="field-input hist-note-input"
      aria-label={label}
      placeholder="A note on this run"
      autoFocus
      defaultValue={note}
      onKeyDown={(event) => {
        if (!isEnter(event) && !isEscape(event)) return;
        // The key is spent leaving the field, so it can't also press whatever takes focus next.
        event.preventDefault();
        if (isEscape(event)) event.currentTarget.value = note;
        event.currentTarget.blur();
      }}
      onBlur={(event) => {
        const text = event.currentTarget.value;
        if (text.trim() !== note) attempt(actions.noteRun(run.id, text));
        onDone();
      }}
    />
  );
}
