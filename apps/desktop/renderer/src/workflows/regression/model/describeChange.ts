import type { ModelSpec } from '@ceteris/contracts';
import { draftOf, estimatorName, instrumentList, specChanges, type ModelDraft } from '@ceteris/project';
import { seChoiceLabel } from '../shared';

/** "+ nonwhite; without tenure; estimator: 2SLS; + instruments: motheduc": how the next model differs from the run shown, its SE type too, unless the estimator changed. nowChosen: its estimator is a choice the run didn't make. */
export function describeChange(next: ModelDraft, before: ModelSpec, onPanel: boolean, nowChosen: boolean): { what: 'Equation' | 'Estimator' | 'SE type'; how: string } {
  const change = specChanges(draftOf(before), next);
  const other = next.estimator && (nowChosen || change.estimator) && estimatorName(next.estimator.kind, onPanel);
  const parts = [
    change.added.length > 0 && `+ ${change.added.join(', ')}`,
    change.removed.length > 0 && `without ${change.removed.join(', ')}`,
    other && `estimator: ${other}`,
    change.endogenous !== null && `instruments for ${change.endogenous}`,
    change.gained.length > 0 && `+ ${instrumentList(change.gained)}`,
    change.lost.length > 0 && `without ${instrumentList(change.lost)}`,
  ].filter(Boolean);
  if (next.estimator && !other && change.se) {
    if (parts.length === 0) return { what: 'SE type', how: seChoiceLabel(next.se) };
    parts.push(`SE: ${seChoiceLabel(next.se)}`);
  }
  return other && parts.length === 1 ? { what: 'Estimator', how: other } : { what: 'Equation', how: parts.join('; ') };
}
