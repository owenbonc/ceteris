// Estimating from Model (5.5): what is asked for and under which lock (4.3), what lands, why nothing did, and where focus goes.
import type { ModelSpec, Panel, Run, RunView } from '@ceteris/contracts';
import { EngineError, isRefusal } from '@ceteris/engine-bridge';
import { DraftRefusedError, draftOf, lockInForce, rowMade, sameRef, specNames, specToEstimate, unitOf, type LockId, type ModelDraft, type SeChoice } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { reopenedWords } from '../../../shell/history/runs';
import { actions, engine, type Estimating } from '../../../state';
import { focusPart } from '../../../ui/focus';
import { useDraft } from '../../../ui/place';
import type { PanelChoice } from '../shared';
import { askedOf, chooseEstimator, chosenIn, landedOn, ownRun, parentOf, refIn, rowOf, startFrom, startingSe, type AskedFor } from './draft';
import { refusalNow, type Refused } from './Refusal';
import { frameOf as currentFrame } from './terms/frame';
import { heldDraft, type Step } from './useModelDraft';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The unit of a fixed or random effects model that is no longer the panel's, else null. */
export const unitGone = (spec: ModelSpec, panel: Panel | null) => (unitOf(spec) === panel?.unit ? null : unitOf(spec));

/**
 * Where focus goes at the next drawing, as the control it was on may go (section 10). A chip: the one that asked, which the
 * new run's card draws anew. refusal: the line while a reason stands, then Estimate, or, while it waits for an estimator, a
 * panel's chip (P2.2), else Next: Check (P2.3).
 */
type FocusNext = 'results' | 'seChip' | 'estimatorChip' | 'refusal' | 'equation' | null;

/** take: how the masked view of a run that landed is put on screen. */
export function useEstimate(step: Step, take: (run: Run, view: RunView) => void) {
  const { key, log, thread, dataset, outcome, focus, runs, run, runNow, asked, busy, explaining, setExplaining, draft, setDraft, setAskedAs, at, terms, iv, estimator, panel, retyped } = step;
  const { unchosen, since, setToRow, refused, setRefused, refusedDrops, setRefusedDrops, drops, edits, announce, here } = step;
  const [compared, setCompared] = useDraft<string[] | null>(key, 'compare', null);
  const [reopened, setReopened] = useState<string | null>(null);
  const failure = explaining ? undefined : asked?.error?.failure;
  const refusedByEngine = isRefusal(asked?.error);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [entering, setEntering] = useState(false);
  const card = useRef<HTMLElement>(null);
  const top = useRef<number | null>(null);
  const seChip = useRef<HTMLButtonElement>(null);
  const estimatorChip = useRef<HTMLButtonElement>(null);
  const refusal = useRef<HTMLDivElement>(null);
  const resultsCard = useRef<HTMLElement>(null);
  const estimateButton = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<FocusNext>(null);
  /** Whether focus is where the app left it, on nothing or on the card, or still on one of these: the user may be elsewhere by now. */
  const stillHere = (...askers: RefObject<HTMLElement | null>[]) => [document.body, card.current, ...askers.map((ref) => ref.current)].some((el) => el === document.activeElement);

  /** Why the model an estimate was asked for can't be asked for again (5.5, P2.2), or null when it can. */
  const noRetry = ({ spec, of }: Estimating) => {
    const gone = specNames(spec).find((name) => refIn(name, dataset) === null);
    if (gone !== undefined) return `It has no Retry, since ${gone} is no longer a variable’s name.`;
    const other = of && specNames(spec).find((name) => !sameRef(refIn(name, of.dataset), refIn(name, dataset)));
    if (other) return `It has no Retry, since ${other} is another variable’s name now.`;
    if (spec.outcome !== outcome || !spec.regressors.includes(focus)) return 'It has no Retry, since the question has changed.';
    if (retyped.length > 0)
      return `It has no Retry, since ${retyped.length === 2 ? 'the outcome and variable of interest are no longer numbers' : retyped[0] === 'outcome' ? 'the outcome is no longer a number' : 'the variable of interest is no longer a number'}.`;
    const unit = unitGone(spec, panel);
    if (unit !== null) return `It has no Retry, since ${unit} is no longer the panel’s unit.`;
    return panel && !of?.dataset.panel ? `It has no Retry, since it was asked for under no panel.${estimator === null ? ' Choose an estimator first.' : ''}` : null;
  };

  // The first estimate slides the equation from the middle to the top (about 300 ms, easing out; instant under reduced motion).
  useLayoutEffect(() => {
    const node = card.current;
    if (top.current === null || !node || !run) return;
    const delta = top.current - node.getBoundingClientRect().top;
    top.current = null;
    if (delta === 0 || reduced()) return;
    const tokens = getComputedStyle(document.documentElement);
    node.animate([{ transform: `translateY(${String(delta)}px)` }, { transform: 'none' }], {
      duration: parseFloat(tokens.getPropertyValue('--dur-drawer')),
      easing: tokens.getPropertyValue('--ease-out'),
    });
  }, [run === null]);

  /** What the refusal line says of a failed estimate (P2.2), or null when a panel estimator's own limits aren't why. */
  const refusedBy = async (error: unknown, to: ModelDraft): Promise<Refused | null> => {
    if (error instanceof DraftRefusedError && error.refusal.refused === 'repeated-periods') return { repeats: error.refusal.rows };
    if (error instanceof EngineError && to.estimator?.kind === '2sls' && (error.failure.kind === 'bad-instrument' || error.failure.kind === 'collinear')) {
      // The constant can be in a collinear set, but nobody can take it out.
      return { message: error.failure.message, terms: error.failure.terms.filter((t) => t !== 'const'), lastDrop: drops.current };
    }
    if (!(error instanceof EngineError) || to.estimator?.kind !== 'fe' || (error.failure.kind !== 'never-changes' && error.failure.kind !== 'collinear')) return null;
    const made = specToEstimate(dataset, to, 0);
    if (!('spec' in made)) return null;
    try {
      // The failure names the first reason; this names them all.
      const { key } = await currentFrame(dataset);
      const all = await engine.request('fixedEffectsTerms', { key, spec: made.spec, time: panel?.time ?? null });
      return all.neverChange.length + all.collinear.length > 0 ? all : null;
    } catch {
      return null;
    }
  };

  /**
   * Estimates the model; its triggers wait while it runs. changes: the lock the user set out to change (4.3), which another equation
   * takes off too, not only changed data (5.5). then: where focus goes once it has landed. asks: what it is asked for and the run it
   * comes from, the draft's as it stands, or for a Retry what they first were.
   */
  const estimate = async (to: ModelDraft, changes: LockId | null = null, then: FocusNext = 'results', asks?: { asked: AskedFor; parentId: string | undefined }) => {
    if (busy) return;
    const pressed = heldDraft(key);
    if (!asks) setDraft({ ...pressed, grows: { ...pressed.grows, own: undefined } });
    const { asked, parentId } = asks ?? { asked: askedOf(pressed, at), parentId: parentOf(pressed.grows, run) };
    const first = runs.length === 0;
    if (first && card.current) top.current = card.current.getBoundingClientRect().top;
    setAskedAs(asked);
    const edited = edits.current;
    // The answer to an estimate asked for before a start from a run leaves focus alone. A new question is another equation too, but
    // grows from no run.
    const startedSince = () => {
      const { of, from } = heldDraft(key).grows;
      return of !== pressed.grows.of && from !== null;
    };
    const row = rowOf(heldDraft(key), at);
    try {
      const result = await actions.estimate(thread.id, to, { parentId, changes, onLanded: (as) => { setDraft((now) => landedOn(now, asked, as, at)); } });
      setReopened(result.reopened ? result.run.id : null);
      take(result.run, result.view);
      setWarnings(result.warnings);
      setRefused(null);
      // One refused while the model was estimated keeps its reason.
      setRefusedDrops((now) => now.filter((d) => !refusedDrops.includes(d)));
      if (rowOf(heldDraft(key), at) === row) setToRow(false);
      setCompared(null);
      if (first) setEntering(true);
      if (!startedSince()) focusNext.current = then;
      // History, which an only run doesn't have, says a reopened run itself.
      const landed = !result.reopened ? [`Estimated Run ${String(result.number)}.`] : runs.length < 2 ? [reopenedWords(result.number)] : [];
      announce([...landed, ...result.warnings].join(' '));
    } catch (error) {
      top.current = null;
      const stayed = here.current;
      setExplaining(true);
      const reason = stayed ? await refusedBy(error, to) : null;
      setExplaining(false);
      // On an equation changed since, an instrument's reason never shows; fixed effects' go by the terms still in it (P2.2).
      const why = reason && 'message' in reason && (edits.current !== edited || startedSince()) ? null : reason;
      setRefused(why);
      // Only from the control that asked: the user may be typing elsewhere by now. Retry leaves its focus on the card.
      if (why !== null && !startedSince() && stillHere(refusal, estimateButton, estimatorChip, seChip)) focusNext.current = 'refusal';
      // An estimator chosen for the run on screen stays chosen, so the reason and the next estimate are of it.
      const held = heldDraft(key);
      const unmoved = askedOf(held, at);
      if (panel && !held.grows.own && unmoved.of === asked.of && unmoved.kind === asked.kind && (unchosen || to.estimator?.kind !== runNow?.estimator.kind)) {
        const chosen = { ...held, grows: { ...held.grows, chosen: to.estimator && chosenIn(to.estimator), changes } };
        setDraft(chosen);
        setAskedAs(askedOf(chosen, at));
      }
      // Model says what the engine answered while the user was on it, and the store what it answered once they had left.
      const said = here.current ? why !== null || error instanceof EngineError : !stayed && error instanceof EngineError;
      if (!said) actions.fail(error);
    }
  };

  /**
   * History's "start from this run": its model comes back into the equation, shown, and the next estimate grows from it.
   * A row the app made comes back as its equation alone, beside the locked model it was made under, and never shows
   * itself, so it never becomes the main model (5.6, 5.8).
   */
  const restart = (from: Run) => {
    const shown = (rowMade(log, from.id) ? from.parentId : undefined) ?? from.id;
    actions.showRun(thread.id, shown);
    setReopened(null);
    setDraft((now) => startFrom(now, from, at, shown));
    setWarnings([]);
    actions.equationChanged(thread.id);
    setRefused(null);
    setRefusedDrops([]);
    setToRow(false);
    setCompared(null);
    focusNext.current = 'equation';
  };

  /** A new SE type for the model on screen; a failure leaves the chip and the card on the run shown. */
  const changeSe = async (to: SeChoice) => {
    if (!run || !runNow) return;
    // An equation that comes from another run stays its own.
    const other = parentOf(draft.grows, run) === run.id ? undefined : { asked: { of: null, kind: null }, parentId: run.id };
    await estimate({ outcome, regressors: runNow.regressors, estimator: draftOf(runNow).estimator, se: to }, lockInForce(thread), 'seChip', other);
  };

  /**
   * Another estimator, from the SEs a new model starts with, or the shown run's own with its SEs: it waits for Estimate
   * before the first run and while the equation has changed since the shown one; otherwise it estimates that run's
   * equation at once, as an SE type does, and waits only if refused. Chosen by name, it closes the instruments row (P2.3).
   */
  const changeEstimator = async (kind: PanelChoice) => {
    setToRow(false);
    setRefusedDrops([]);
    if (!runNow || since?.equation) {
      setDraft((now) => chooseEstimator(now, { ...now.grows, chosen: kind, changes: lockInForce(thread) }));
      actions.equationChanged(thread.id);
      return;
    }
    setDraft((now) => ownRun(chooseEstimator(now, { from: null, chosen: null }), at));
    await estimate({ outcome, regressors: runNow.regressors, estimator: { kind }, se: startingSe({ kind }, run, at) }, lockInForce(thread), 'estimatorChip');
  };

  // The line shows while what was refused is still what the next estimate would ask for.
  const why = refusalNow(refused, estimator?.kind ?? null, terms, iv && iv.instruments);

  // The engine's refusals the line above has no reason for, also of an estimate asked for before Model was left (5.5). A refused
  // Retry left its focus on the card, and on nothing once the line is drawn again after its reasons were asked for.
  useEffect(() => {
    if (failure && refusedByEngine && stillHere()) focusNext.current = 'refusal';
  }, [failure, refusedByEngine]);
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === 'refusal') {
      (refusal.current ?? (estimator === null ? null : estimateButton.current) ?? estimatorChip.current ?? checkButton.current)?.focus();
      return;
    }
    if (next === null || !stillHere()) return;
    const chip = next === 'seChip' ? seChip.current : next === 'estimatorChip' ? estimatorChip.current : null;
    if (next === 'equation') {
      if (card.current) focusPart(card.current);
    } else if (chip) chip.focus();
    else if (resultsCard.current) {
      resultsCard.current.focus({ preventScroll: true });
      // Only its title has to be in view: scrolled to whole, the card would push the equation out.
      resultsCard.current.querySelector('.card-head')?.scrollIntoView({ block: 'nearest' });
    }
  });

  return {
    estimate, changeSe, changeEstimator, restart, noRetry, failure, refusedByEngine, why, reopened, warnings, compared, setCompared, entering, setEntering,
    card, refusal, focusNext, estimateButton, checkButton, estimatorChip, seChip, resultsCard,
  };
}
