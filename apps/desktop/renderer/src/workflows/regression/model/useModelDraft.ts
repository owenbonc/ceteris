// Model's draft as the screen holds it, kept while the project is open (section 10), and what stands on it: the model the
// next Estimate asks for, how that differs from the run on screen, and the one way a change is made.
import type { Dataset, LogEntry, Project, Thread } from '@ceteris/contracts';
import { builtFrom, datasetColumns, panelNow, retypedReason, retypedVariables, specNow, startingModel } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { actions, useEstimating, useShownRun } from '../../../state';
import { attempt } from '../../../ui/failure';
import { draftLeft, useDraft, usePlaceKey } from '../../../ui/place';
import { UNTOUCHED, answering, askedOf, changedFrom, instrumentsOf, lineOf, modelOf, opening, ownRun, regressorsOf, rowOf, unlocks, type Draft, type AskedFor, type DraftContext } from './draft';
import type { Refused, RefusedDrop } from './Refusal';

export const useDraftAt = (key: string) => useDraft<Draft>(key, 'draft', UNTOUCHED);

/** The draft as last set, which a callback that lands between two drawings changes. */
export const heldDraft = (key: string): Draft => (draftLeft(key, 'draft') as Draft | undefined) ?? UNTOUCHED;

export type StepProps = {
  project: Project;
  log: LogEntry[];
  thread: Thread;
  dataset: Dataset;
  outcome: string;
  focus: string;
};

/** The step's draft with what stands on it, which its hooks and its equation card share. */
export type Step = ReturnType<typeof useModelDraft>;

export function useModelDraft(props: StepProps) {
  const { project, log, thread, dataset, outcome, focus } = props;
  const key = usePlaceKey();
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  const locked = runs.find((r) => r.id === thread.lockedRunId) ?? null;
  const run = useShownRun(thread.id);
  // The run on screen under today's names, for what is estimated next from it.
  const runNow = run && specNow(project, dataset, run);
  const asked = useEstimating(thread.id);
  // While what a panel estimator can't take is being asked, so its line is the first the user reads of it.
  const [explaining, setExplaining] = useState(false);
  const busy = explaining || (asked !== null && asked.error === null);
  const focusTerms = builtFrom(focus, dataset.terms, datasetColumns(dataset, dataset.clean));
  const [draft, setDraft] = useDraftAt(key);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [refusedDrops, setRefusedDrops] = useState<RefusedDrop[]>([]);
  const drops = useRef(0);
  const edits = useRef(0);
  // The last variable dropped among the instruments when the store's reason for no model came.
  const reasonedAt = useRef(0);
  useLayoutEffect(() => {
    reasonedAt.current = drops.current;
  }, [asked?.error]);
  const [opened] = useState(() => opening(project, dataset, run, thread.estimand));
  const at: DraftContext = { project, log, dataset, run, outcome, focusTerms, opened };
  // What the last model was asked for, which its Retry goes by.
  const [askedAs, setAskedAs] = useDraft<AskedFor>(key, 'askedAs', askedOf(draft, at));
  const line = lineOf(draft, at);
  const terms = regressorsOf(draft, at);
  const iv = instrumentsOf(draft, at);
  const next = modelOf(draft, at);
  const { estimator } = next;
  const panel = panelNow(dataset);
  const retyped = retypedVariables(dataset, thread.estimand);
  const notNumber = retypedReason(retyped);
  // The estimand's outcome or variable of interest can have changed since the draft was left.
  const now = answering(draft, at, thread.estimand);
  if (now !== draft) {
    setDraft(now);
    if (rowOf(now, at) !== 'none') setRefusedDrops([{ message: `${outcome} is the outcome now, so it is no longer an instrument.`, terms: [], lastDrop: 0 }]);
  }
  // A run asked for under no panel chose no estimator on the one declared since, so one chosen now waits for Estimate (P2.2).
  const unchosen = run !== null && startingModel(project, dataset, run).estimator === null;
  const nowChosen = unchosen && estimator !== null;
  const from = run && changedFrom(run, draft, at);
  const since = from && { ...from, equation: from.equation || nowChosen };
  const stale = !since || since.equation || since.data;
  const [toInstruments, , openedRow] = useDraft(key, 'toInstruments', false);
  // Whether Enter in the tray adds to the instruments: once focus has been in their row, until it is in the equation.
  const [toRow, setToRow] = useState(toInstruments);
  const [said, setSaid] = useState('');
  const here = useRef(true);

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const announce = (words: string) => {
    // A repeated message is still read out: the region's text changes each time.
    setSaid(said === words ? `${words}\u00a0` : words);
  };

  // What the question took out of the row as Model opened, once there is a region to read it out.
  useEffect(() => {
    if (refusedDrops.length > 0) announce(refusedDrops.map((d) => d.message).join(' '));
  }, []);

  /** The draft becomes another; one that asks for another equation than the locked model's unlocks it (4.3). drop: its number, for a variable dropped among the instruments. */
  const edit = (to: Draft, drop = Infinity) => {
    const was = heldDraft(key);
    // A change of the instruments alone makes the equation the user's own too.
    setDraft(ownRun({ ...to, line: lineOf(to, at) }, at));
    setRefusedDrops((before) => before.filter((d) => drop <= d.lastDrop));
    // Fixed effects' reasons go one by one, as their terms do (P2.2).
    setRefused((now) => (now && 'message' in now && drop > now.lastDrop ? null : now));
    // An instrument that lands after the reason for no model came is a change since only if it was dropped after it too.
    if (!asked || drop > (asked.error ? reasonedAt.current : drops.current)) {
      edits.current += 1;
      actions.equationChanged(thread.id);
    }
    if (rowOf(was, at) !== 'none' && rowOf(to, at) === 'none') setToRow(false);
    if (locked && unlocks(locked, was, to, at)) attempt(actions.unlock(thread.id, { edited: true }));
  };

  return {
    ...props, key, runs, run, runNow, locked, asked, busy, explaining, setExplaining, focusTerms, draft, setDraft, askedAs, setAskedAs, at, line, terms, iv, next, estimator, panel, retyped, notNumber,
    unchosen, nowChosen, since, stale, toInstruments, openedRow, toRow, setToRow, refused, setRefused, refusedDrops, setRefusedDrops, drops, edits, said, announce, here, edit,
  };
}
