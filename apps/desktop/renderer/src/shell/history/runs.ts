// What History and Compare decide without the engine: which compared run nests which, or why none does (5.5).
import type { Project, Run, Thread } from '@ceteris/contracts';
import { datasetOf, draftOf, estimatorName, nests, sameEstimator, sameModel, sameValue, specNow, threadOf, unitOf, variableName } from '@ceteris/project';

/** Up to four runs side by side (5.10). */
export const MAX_COMPARED = 4;

export type Difference = { bigger: Run; smaller: Run } | { why: string };

/** "motheduc, fatheduc for educ"; empty for a run without instruments. */
export const instruments = ({ spec: { estimator } }: Run) => (estimator.kind === '2sls' ? `${estimator.instruments.join(', ')} for ${estimator.endogenous}` : '');

export const reopenedWords = (number: number) => `Reopened Run ${String(number)}: the same model, so nothing was run again.`;

/** The nested pair "Test the difference" runs on, the bigger run's sample, or why the two can't be compared with an F test. */
export function difference(project: Project, a: Run, b: Run): Difference {
  if (nests(a.spec, b.spec)) return { bigger: b, smaller: a };
  if (nests(b.spec, a.spec)) return { bigger: a, smaller: b };
  if (a.spec.outcome !== b.spec.outcome) return { why: `The runs explain different outcomes (${a.spec.outcome} and ${b.spec.outcome}), so no F test compares them.` };
  const [one, other] = [a.spec.estimator.kind, b.spec.estimator.kind];
  if (one !== other) return { why: `The runs use different estimators (${estimatorName(one, a.panel !== null)} and ${estimatorName(other, b.panel !== null)}), so no F test compares them.` };
  const [unit, otherUnit] = [unitOf(a.spec), unitOf(b.spec)];
  if (unit !== null && otherUnit !== null && unit !== otherUnit) return { why: `The runs have different units (${unit} and ${otherUnit}), so no F test compares them.` };
  if (one === '2sls' && !sameEstimator(a.spec, b.spec)) return { why: `The runs use different instruments (${instruments(a)}; ${instruments(b)}), so no F test compares them.` };
  const rows = (run: Run) => JSON.stringify([...(run.spec.excludeRows ?? [])].sort((x, y) => x - y));
  if (rows(a) !== rows(b)) return { why: 'The runs leave out different rows, and an F test needs one sample.' };
  const terms = (run: Run) => JSON.stringify([...run.spec.regressors].sort());
  if (terms(a) === terms(b)) {
    const underOneSe = (run: Run): Run => ({ ...run, spec: { ...run.spec, se: 'HC1' } });
    // Under today's names, so a Rename of the cluster column is a data change (5.5) and not another SE type.
    const dataset = datasetOf(project, threadOf(project, a.threadId).dataset ?? '');
    const sameSe = sameValue(draftOf(specNow(project, dataset, a)).se, draftOf(specNow(project, dataset, b)).se);
    if (!sameSe && sameModel(project, underOneSe(a), underOneSe(b))) return { why: 'The runs have the same terms: only the SE type differs, so there is no difference to test.' };
    const what = sameSe ? 'the data differs' : 'the data and the SE type differ';
    return { why: `The runs have the same terms: only ${what}, so there are no extra terms to test.` };
  }
  return { why: 'Neither run has every term of the other: an F test compares a model with one it contains.' };
}

/** The variable of interest's name in the run's own frame, from its snapshots, or null when they don't name one. */
export function focusName(project: Project, thread: Thread, run: Run): string | null {
  const { focus } = thread.estimand;
  return focus && variableName(focus, project.pipelines[run.pipelineHash] ?? [], project.recipes[run.recipeHash] ?? []);
}
