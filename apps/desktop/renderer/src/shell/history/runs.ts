// What History and Compare decide without the engine: which compared run nests which, or why none does (5.5).
import type { ModelSpec, Project, Run, Thread } from '@ceteris/contracts';
import { datasetOf, draftOf, estimatorName, frameOf, nests, readsTheSame, sameEstimator, sameValue, specAs, specVariables, threadOf, unitOf, variableName } from '@ceteris/project';

/** Up to four runs side by side (5.10). */
export const MAX_COMPARED = 4;

export type Difference = { bigger: Run; smaller: Run } | { why: string };

/** "motheduc, fatheduc for educ"; empty for a run without instruments. */
export const instruments = ({ estimator }: ModelSpec) => (estimator.kind === '2sls' ? `${estimator.instruments.join(', ')} for ${estimator.endogenous}` : '');

export const reopenedWords = (number: number) => `Reopened Run ${String(number)}: the same model, so nothing was run again.`;

/** The nested pair "Test the difference" runs on, the bigger run's sample, or why the two can't be compared with an F test. */
export function difference(project: Project, a: Run, b: Run): Difference {
  // Both under the later run's names, since its frame has every variable the earlier one reads.
  const later = project.runs.findIndex((r) => r.id === a.id) > project.runs.findIndex((r) => r.id === b.id) ? a : b;
  const [one, other] = [specAs(project, a, later), specAs(project, b, later)];
  if (nests(one, other)) return { bigger: b, smaller: a };
  if (nests(other, one)) return { bigger: a, smaller: b };
  if (one.outcome !== other.outcome) return { why: `The runs explain different outcomes (${one.outcome} and ${other.outcome}), so no F test compares them.` };
  const [kind, otherKind] = [one.estimator.kind, other.estimator.kind];
  if (kind !== otherKind) return { why: `The runs use different estimators (${estimatorName(kind, a.panel !== null)} and ${estimatorName(otherKind, b.panel !== null)}), so no F test compares them.` };
  const [unit, otherUnit] = [unitOf(one), unitOf(other)];
  if (unit !== null && otherUnit !== null && unit !== otherUnit) return { why: `The runs have different units (${unit} and ${otherUnit}), so no F test compares them.` };
  if (kind === '2sls' && !sameEstimator(one, other)) return { why: `The runs use different instruments (${instruments(one)}; ${instruments(other)}), so no F test compares them.` };
  const rows = ({ excludeRows = [] }: ModelSpec) => JSON.stringify([...excludeRows].sort((x, y) => x - y));
  if (rows(one) !== rows(other)) return { why: 'The runs leave out different rows, and an F test needs one sample.' };
  const terms = ({ regressors }: ModelSpec) => JSON.stringify([...regressors].sort());
  if (terms(one) !== terms(other)) return { why: 'Neither run has every term of the other: an F test compares a model with one it contains.' };
  const dataset = datasetOf(project, threadOf(project, a.threadId).dataset ?? '');
  const sameSe = sameValue(draftOf(one).se, draftOf(other).se);
  if (readsTheSame(frameOf(project, dataset, a), frameOf(project, dataset, b), specVariables(a.spec)))
    return { why: sameSe ? 'The runs are the same model under different names, so there is no difference to test.' : 'The runs have the same terms: only the SE type differs, so there is no difference to test.' };
  return { why: `The runs have the same terms: only ${sameSe ? 'the data differs' : 'the data and the SE type differ'}, so there are no extra terms to test.` };
}

/** The variable of interest's name in the run's own frame, from its snapshots, or null when they don't name one. */
export function focusName(project: Project, thread: Thread, run: Run): string | null {
  const { focus } = thread.estimand;
  return focus && variableName(focus, project.pipelines[run.pipelineHash] ?? [], project.recipes[run.recipeHash] ?? []);
}
