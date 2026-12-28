import { sameValue } from './project';
import type { ModelDraft } from './panel';

type Equation = Pick<ModelDraft, 'regressors' | 'estimator' | 'se'>;

const without = (names: string[], others: string[]) => names.filter((name) => !others.includes(name));
const ivOf = ({ estimator }: Equation) => (estimator?.kind === '2sls' ? estimator : null);

/**
 * How a model differs from the one before it, each under the same names. estimator: whether it is another kind; endogenous:
 * the regressor the instruments are for, once another; gained, lost: instruments, none of them lost with the whole row.
 */
export function specChanges(then: Equation, now: Equation) {
  const [ivThen, ivNow] = [ivOf(then), ivOf(now)];
  return {
    added: without(now.regressors, then.regressors),
    removed: without(then.regressors, now.regressors),
    estimator: now.estimator?.kind !== then.estimator?.kind,
    endogenous: ivThen && ivNow && ivThen.endogenous !== ivNow.endogenous ? ivNow.endogenous : null,
    gained: without(ivNow?.instruments ?? [], ivThen?.instruments ?? []),
    lost: ivNow ? without(ivThen?.instruments ?? [], ivNow.instruments) : [],
    se: !sameValue(now.se, then.se),
  };
}

/** "instruments: motheduc, fatheduc". */
export const instrumentList = (names: string[]) => `${names.length === 1 ? 'instrument' : 'instruments'}: ${names.join(', ')}`;
