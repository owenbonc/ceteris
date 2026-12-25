// A run's interpretation helpers as the engine answers them, and what its variable of interest's effect is by them (5.7),
// which Robustness and the Report share.
import type { Dataset, HelperRequest, Project, Run, RunView } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { columnRecipes, frameOf, nameNow } from '@ceteris/project';
import { actions } from '../../../state';
import type { HelperItem } from './helpers';
import { atDummyValues, helperRequests } from './helperRequests';
import { levelOf } from './mde';
import type { Judged, ShownCoef } from './robustness';
import { leading, readsOf, type Read } from './verdict';

/**
 * helpers: a run's interpretation helpers; refused: those the engine refused, with why; binary: its 0/1 regressors, as
 * the engine found them, which they read as groups; level: a term before its log, which a 1 percent reading is of.
 */
export type Readings = {
  helpers: HelperItem[];
  refused: { term: string; why: string }[];
  binary: ReadonlySet<string>;
  level: (term: string) => string;
};

export async function readings(project: Project, dataset: Dataset, run: Run, focus: string, view: RunView | undefined, asked: (request: HelperRequest, level: Readings['level']) => boolean = () => true): Promise<Readings> {
  const { clean, terms: recipes } = frameOf(project, dataset, run);
  const binary = new Set(view?.binary);
  const loaded = columnRecipes(dataset.meta.columns, clean);
  const level = (term: string) => levelOf(term, recipes, loaded);
  const requests = atDummyValues(helperRequests(run.spec, recipes, loaded, focus, view?.gap), binary).filter((request) => asked(request, level));
  const refused: Readings['refused'] = [];
  const helpers = await Promise.all(
    requests.map(async (request): Promise<HelperItem[]> => {
      try {
        return [{ request, view: await actions.runHelper(run.id, request) }];
      } catch (error) {
        if (!(error instanceof EngineError) || error.failure.kind !== 'bad-request') throw error;
        refused.push({ term: request.term, why: error.message });
        return [];
      }
    }),
  );
  return { helpers: helpers.flat(), refused, binary, level };
}

/** The effects the reading of a run's result gives, whose verdict it is (5.7); none where the engine refused it. */
export function readsIn(coef: ShownCoef, { helpers, refused, binary }: Pick<Readings, 'helpers' | 'refused' | 'binary'>): Read[] {
  return refused.some(({ term }) => term === coef.term) ? [] : readsOf(coef, helpers, coef.term, binary);
}

/** What Robustness judges a run by (5.8); null until its look. */
export async function judgedIn(project: Project, dataset: Dataset, run: Run, focus: string | null, view: RunView): Promise<Judged | null> {
  const coef = view.coefs.find((c): c is ShownCoef => c.term === focus && c.state === 'shown');
  if (!coef || !focus) return null;
  const loggedAlone = (level: Readings['level']) => level(focus) !== focus && level(run.spec.outcome) === run.spec.outcome;
  // A helper costs the engine a fit, and a coefficient reads without one, but for its size per 1 percent.
  const found = await readings(project, dataset, run, focus, view, ({ term, kind }, level) => term === focus && kind !== 'gap' && (kind !== 'logs' || loggedAlone(level)));
  const by = leading(found.helpers, focus);
  const now = nameNow(project, dataset, run);
  const reads = readsIn(coef, found).map((read, i) =>
    by?.request.kind === 'interaction' && by.view.kind === 'interaction' ? { ...read, place: `${now(by.request.by)} = ${String(by.view.effects[i]?.at)}` } : read,
  );
  return {
    se: run.spec.se,
    reads,
    ...(found.refused[0] && { refused: found.refused[0].why }),
    ...(loggedAlone(found.level) && { perPercent: by?.view.kind === 'logs' ? [{ effect: by.view.effect, where: '', label: focus }] : reads }),
  };
}
