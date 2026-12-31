import { ESTIMATORS, type CardState, type Dataset, type FrameKey, type HelperRequest, type HelperView, type ModelSpec, type Project, type Run, type RunView, type TestRequest, type TestView } from '@ceteris/contracts';
import { EngineError, isRefusal } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { engine, theBridge } from './engine';
import { alternative, askedFor, attempts, fail, plainMessage, trying } from './failure';
import { asksOn, current, deskOf, estimating, modelOnScreen, navigate, newId, now, putOnScreen, set, setDesk, state, withDesk, type Estimating, type State } from './store';
import { append, edit, open, persist, saveShown, take, write, type OpenProject } from './writes';

/** Runs an estimate, kept on the desk until it gives its model; a refusal is about the terms asked with, so it is dropped once they have changed (5.5). */
async function kept<T>(threadId: string, spec: ModelSpec, { changes, parentId }: Pick<Estimating, 'changes' | 'parentId'>, job: () => Promise<T>): Promise<T> {
  const opened = open;
  const keep = (asking: Estimating | null, rest: Partial<State> = {}) => {
    set({ desks: withDesk(state, threadId, { asking }), ...rest });
  };
  // Another asked for since has taken its place.
  const own = () => {
    const { asking } = deskOf(state, threadId);
    return asking?.spec === spec ? asking : null;
  };
  keep({ spec, of: asksOn(state, threadId), error: null, edited: false, changes, parentId });
  try {
    const done = await job();
    if (own()) keep(null);
    return done;
  } catch (error) {
    opened.stillOpen();
    if (!(error instanceof EngineError)) {
      if (own()) keep(null);
      throw error;
    }
    const now = own();
    if (now) keep(now.edited && isRefusal(error) ? null : { ...now, error }, modelOnScreen(state) === threadId ? {} : { failure: { message: `${askedFor(spec)}: ${plainMessage(error)}`, attempt: estimating(threadId) } });
    throw error;
  }
}

/**
 * Fits the run, refitting it after a reopen, then puts change (a lock or a row) and the run's first look in the log in
 * one append, so both are there or neither is. The session takes them once the bridge shows the run, so no screen reads
 * it still masked. change answers null once it no longer applies: nothing is logged, and the view stays as it was.
 */
async function reveal(runId: string, change: (project: Project) => domain.Change | null): Promise<RunView> {
  const opened = open;
  const bridge = theBridge();
  await opened.answer(bridge.estimate(current().project, runId));
  return opened.queued(async () => {
    const { project, log } = current();
    // Fitted again only if a change queued before this one, such as the small-sample rule switching on, asks for it.
    const view = await bridge.estimate(project, runId);
    const changed = change(project);
    if (!changed) return view;
    let next = changed;
    const seen = log.some((e) => e.type === 'look' && e.runId === runId);
    const shown = await bridge.reveal(runId, async (look) => {
      if (!seen) next = { project: domain.markLooked(next.project, look), entries: [...next.entries, look] };
      await append(next, 'nothing was changed and no result was shown');
    });
    take(next);
    // The look is logged, so the result shows whether or not the project saves.
    if (next.project !== project) {
      await write(next.project).catch((error: unknown) => {
        fail(new Error(`The result shows and the project’s log has it, but Ceteris couldn’t save the project. It tries again with your next change and when the project closes: ${plainMessage(error)}`, { cause: error }));
      });
    }
    return shown;
  });
}

/** The model a draft asks for, before the engine has looked at the panel's periods. */
function wanted(threadId: string, draft: domain.ModelDraft): ModelSpec {
  const { dataset, estimand } = domain.threadOf(current().project, threadId);
  if (dataset === null) throw new Error('Pick a dataset for this estimand first.');
  const own = domain.datasetOf(current().project, dataset);
  const [first, ...rest] = domain.retypedVariables(own, estimand);
  if (first !== undefined) throw new domain.DraftRefusedError({ refused: 'not-number', variables: [first, ...rest] });
  const made = domain.specToEstimate(own, draft, 0);
  if ('refused' in made) throw new domain.DraftRefusedError(made);
  return made.spec;
}

/** The one way a draft becomes a model to estimate (P2.2): fixed and random effects only once the engine finds no repeated unit and period. */
async function specOn(opened: OpenProject, dataset: Pick<Dataset, 'panel' | 'clean'>, key: FrameKey, draft: domain.ModelDraft): Promise<ModelSpec> {
  const panel = domain.panelNow(dataset);
  const periods = panel?.time && draft.estimator && ESTIMATORS[draft.estimator.kind].byUnit ? (await opened.answer(engine.request('panelShape', { key, panel }))).periods : null;
  const made = domain.specToEstimate(dataset, draft, periods?.repeats.count ?? 0);
  if ('refused' in made) throw new domain.DraftRefusedError(made);
  return made.spec;
}

export const runActions = {
  /**
   * Runs, through the bridge: an existing run of this model whose data hasn't changed as 5.5 compares it reopens, with no
   * new run and no new look (5.10), except that one the app made for a robustness row becomes the user's, as a new
   * run would (5.10). changes: the lock the user set out to change, if any; the one lockReplaced says goes with the write
   * that keeps the run, so nothing that ends the estimate after it leaves the old lock (5.5). warnings:
   * the engine's notes on the built terms, such as rows a log left out (5.5); reopened: an existing run came back; number: the run's in the estimand's History.
   * onLanded: called once the run is kept, also when what follows gets no answer.
   * Fails with DraftRefusedError when the draft makes no model.
   */
  estimate: (threadId: string, draft: domain.ModelDraft, { parentId, changes = null, onLanded }: { parentId?: string; changes?: domain.LockId | null; onLanded?: (run: Run) => void } = {}): Promise<{ run: Run; number: number; view: RunView; warnings: string[]; reopened: boolean }> =>
    trying(estimating(threadId), async () => kept(threadId, wanted(threadId, draft), { changes, parentId }, async () => {
      const opened = open;
      const thread = domain.threadOf(current().project, threadId);
      const { dataset, estimand } = thread;
      if (dataset === null) throw new Error('Pick a dataset for this estimand first.');
      const own = domain.datasetOf(current().project, dataset);
      const replaced = domain.lockReplaced(current().project, own, thread, wanted(threadId, draft), changes);
      const { clean, terms } = own;
      const { key, said } = await engine.frame(own);
      opened.stillOpen();
      /**
       * Until its first estimate is recorded the estimand can change, and a model of the one before is no run of this one
       * (5.4). The panel can change at any time, and a run recorded after it would read as chosen on it (P2.2).
       */
      const stillAsked = () => {
        const now = current().project.threads.find((t) => t.id === threadId);
        if (!now) throw new Error('The estimand was deleted while its model was being estimated, so the model wasn’t kept.');
        if (now.dataset !== dataset || !domain.sameRef(now.estimand.outcome, estimand.outcome) || !domain.sameRef(now.estimand.focus, estimand.focus))
          throw new Error('The estimand changed while this model was being estimated, so the model wasn’t kept. Estimate again on Model.');
        const ownNow = domain.datasetOf(current().project, dataset);
        if (!domain.sameValue(ownNow.panel, own.panel))
          throw new Error('The panel declared on Data changed while this model was being estimated, so the model wasn’t kept. Estimate again on Model.');
        const [first, ...rest] = domain.retypedVariables(ownNow, now.estimand);
        if (first !== undefined) throw new Error(`${new domain.DraftRefusedError({ refused: 'not-number', variables: [first, ...rest] }).message} The model wasn’t kept.`);
      };
      const spec = await specOn(opened, own, key, draft);
      stillAsked();
      const asked: Run = domain.findRunNow(current().project, own, threadId, spec) ?? {
        id: newId(),
        createdAt: now(),
        threadId,
        spec,
        pipelineHash: key.pipeline,
        recipeHash: key.recipes,
        panel: domain.panelNow(own),
        // As they stood when it was asked: a recipe may be named again before the answer comes.
        columnRecipes: domain.recipesOf(own.meta.columns),
        ...(parentId !== undefined && { parentId }),
        tests: [],
      };
      // Fitted before it is recorded, since its observation count decides the estimand's small-sample rule (rule 10).
      const { n } = await theBridge().estimate(domain.addRun(current().project, { run: asked, clean, terms, now: asked.createdAt }).project, asked.id);
      return opened.queued(async () => {
        stillAsked();
        const { project: before, log } = current();
        const { run, reopened, ...change } = domain.landRun(before, { asked, dataset: own, n, now: now(), log });
        // A run reopened as it was, with no lock to take off, changes nothing.
        if (change.entries.length > 0 || replaced !== null) await saveShown(domain.landing(change, { threadId, replaced, now: now() }));
        const { project } = current();
        const land = () => {
          setDesk(threadId, { landed: run.id });
          onLanded?.(run);
        };
        // The rule just switched on: every run of the estimand is refit under it, its tests with it (rule 10, 5.11). In this
        // turn, so a save or close waits for the refits; one that fails leaves the others refit, but the user's Stop ends them.
        if (!domain.threadOf(before, threadId).smallSample && domain.threadOf(project, threadId).smallSample) {
          const failed: unknown[] = [];
          for (const other of project.runs.filter((r) => r.threadId === threadId)) {
            await theBridge().estimate(project, other.id).catch((error: unknown) => failed.push(error));
            const last = failed.at(-1);
            if (last instanceof EngineError && last.failure.kind === 'cancelled') break;
          }
          if (failed.length > 0) {
            land();
            const unfitted = new Error(`The model is estimated, but not every model of this estimand is fitted again under the small-sample rule yet: each is when it is next shown. ${plainMessage(failed[0])}`, { cause: failed[0] });
            // Its own attempt: a change to the equation leaves it true.
            attempts.set(unfitted, `refits ${threadId}`);
            throw unfitted;
          }
        }
        land();
        const number = project.runs.filter((r) => r.threadId === threadId).findIndex((r) => r.id === run.id) + 1;
        return { run, number, view: await theBridge().estimate(project, run.id), warnings: said.warnings, reopened };
      });
    })),

  /** What the last estimate gave no model for goes with a change to the equation (5.5). */
  equationChanged(threadId: string): void {
    const { asking } = deskOf(state, threadId);
    if (state.failure?.attempt === estimating(threadId)) set({ failure: null });
    if (asking) setDesk(threadId, { asking: asking.error ? null : { ...asking, edited: true } });
  },

  /**
   * A robustness alternative to lockedId, the locked model (5.8): estimated on its own snapshots under the estimand's
   * small-sample rule as it stands. It never switches the rule on nor refits another run (rule 2, rule 10); an existing
   * run with the same spec and snapshots reopens. standard: the app makes it for a standard row, else for one without a
   * debatable control, which the log records.
   * null, with nothing kept, once lockedId is no longer the locked model. Fails with DraftRefusedError for fixed or random
   * effects by a unit other than the one the locked model stands on.
   */
  estimateAlternative: (threadId: string, lockedId: string, asked: ModelSpec, standard?: true): Promise<Run | null> =>
    trying(alternative(lockedId, asked), async () => {
      const opened = open;
      const stale = (project: Project) => domain.threadOf(project, threadId).lockedRunId !== lockedId;
      if (stale(current().project)) return null;
      const locked = current().project.runs.find((r) => r.id === lockedId);
      if (!locked) throw new Error(`The project has no run ${lockedId}.`);
      const { pipelineHash, recipeHash } = locked;
      const clean = current().project.pipelines[pipelineHash];
      const terms = current().project.recipes[recipeHash];
      if (!clean || !terms) throw new Error('The project has lost the snapshots of the locked model’s Clean pipeline or term recipes, so no row can be estimated on its data.');
      const { dataset } = domain.threadOf(current().project, threadId);
      if (dataset === null) throw new Error('Pick a dataset for this estimand first.');
      const panel = domain.panelOf({ clean, panel: domain.datasetOf(current().project, dataset).panel }, locked.spec);
      const unit = domain.unitOf(asked);
      if (panel && unit !== null && unit !== panel.unit) throw new domain.DraftRefusedError({ refused: 'other-unit' });
      // panelOf's names are the snapshots' own, so no Rename is left to apply.
      const spec = await specOn(opened, { panel, clean: [] }, { dataset, pipeline: pipelineHash, recipes: recipeHash }, domain.draftOf(asked));
      const key = { threadId, spec, pipelineHash, recipeHash, panel, columnRecipes: locked.columnRecipes };
      const existing = domain.findRun(current().project, key);
      if (existing) return existing;
      const fresh: Run = { id: newId(), createdAt: now(), ...key, parentId: locked.id, tests: [] };
      // Fitted before it is recorded, so a model the engine refuses leaves no run behind.
      await opened.answer(theBridge().estimate(domain.addRun(current().project, { run: fresh, clean, terms, now: fresh.createdAt }).project, fresh.id));
      const added = await persist(
        (latest) => (stale(latest) ? { project: latest, entries: [], run: null } : domain.addRun(latest, { run: fresh, clean, terms, now: fresh.createdAt, ...(standard ? { standard } : { debatable: true }) })),
        opened,
      ).catch((error: unknown) => {
        // In the project though its save failed, the run is still a row to add.
        const run = state.session?.project.runs.find((r) => r.id === fresh.id);
        if (!run) throw error;
        fail(error);
        return { run };
      });
      return added.run;
    }),

  /** Logs a row the app couldn't add, with why, which the report names under its table (5.8). */
  refuseRow(threadId: string, lockedRunId: string, spec: ModelSpec, reason: string): Promise<void> {
    return trying(alternative(lockedRunId, spec), () =>
      open.queued(async () => {
        const { project, log } = current();
        const next = domain.refuseRow(project, { threadId, lockedRunId, spec, reason, now: now(), log });
        await append(next, 'the report won’t name the row it couldn’t add');
        take(next);
      }),
    );
  },

  runView: (runId: string): Promise<RunView> => theBridge().estimate(current().project, runId),

  /** Rule 5's hidden set for the run, as the bridge masks it, which no test or control list outside Result offers (5.1). */
  hidden: (runId: string): Promise<Set<string>> => theBridge().hidden(current().project, runId),

  async runTest(runId: string, test: TestRequest): Promise<TestView> {
    const opened = open;
    const view = await opened.answer(theBridge().test(current().project, runId, test));
    // A test the run already holds is read, not written again, and a refused one the user sees as withheld was never run.
    const stored = current().project.runs.find((r) => r.id === runId)?.tests.some((t) => domain.sameValue(t, test)) ?? false;
    if (!stored && !theBridge().refused(view)) await opened.queued(() => saveShown({ project: domain.addTest(current().project, { runId, test }), entries: [] }));
    return view;
  },

  /** A test's answer without listing it among the run's own, for the report's Hausman test (P2.2). */
  readTest: (runId: string, test: TestRequest): Promise<TestView> => theBridge().test(current().project, runId, test),

  runHelper: (runId: string, helper: HelperRequest): Promise<HelperView> => theBridge().helper(current().project, runId, helper),

  noteRun: (runId: string, note: string): Promise<void> => edit((project) => domain.noteRun(project, { runId, note })),

  /** change: from the cards as they are once every edit before it is in, so two quick answers never undo each other. */
  setCard: (threadId: string, change: (cards: CardState[]) => CardState): Promise<void> =>
    edit((project) => domain.setCard(project, { threadId, card: change(domain.threadOf(project, threadId).cards) })),

  /**
   * Lock and see result, which opens Result if the user is on Check with that run then (5.6). openCards:
   * the cards still open, which the lock dialog listed; reason: the answer to Why switch (4.3).
   */
  lock: (threadId: string, runId: string, openCards: string[], reason?: string): Promise<RunView> =>
    trying(`lock ${threadId}`, async () => {
      const at = now();
      putOnScreen(threadId, runId);
      const view = await reveal(runId, (project) => domain.lock(project, { threadId, runId, openCards, reason, now: at, log: current().log }));
      const { route } = state;
      if (route.screen === 'estimand' && route.step === 'check' && route.threadId === threadId && deskOf(state, threadId).onScreen === runId) navigate({ ...route, step: 'result' });
      return view;
    }),

  async release(threadId: string, column: string, released: boolean): Promise<void> {
    await persist((project) => domain.setReleased(project, { threadId, column, released, now: now() }));
  },

  /**
   * Puts the locked run back on screen first, so the next lock locks it unless the user moves on. edited: a change to the
   * equation takes the lock off, and the run it was started from stays on screen, as the next model comes from it (4.3).
   */
  async unlock(threadId: string, { edited = false } = {}): Promise<void> {
    const { lockedRunId } = domain.threadOf(current().project, threadId);
    if (lockedRunId && !edited) putOnScreen(threadId, lockedRunId);
    await persist((project) => domain.unlock(project, { threadId, now: now() }));
  },

  /**
   * Adds the run as a robustness row of lockedId and shows its result; nothing once lockedId is no longer the locked
   * model. standard: a row the app fills in (5.8).
   */
  promote: (threadId: string, lockedId: string, runId: string, standard?: true): Promise<void> =>
    trying(`row ${lockedId} ${runId}`, async () => {
      const at = now();
      await reveal(runId, (project) =>
        domain.threadOf(project, threadId).lockedRunId === lockedId ? domain.promote(project, { threadId, runId, lockedRunId: lockedId, now: at, standard }) : null,
      );
    }),
};
