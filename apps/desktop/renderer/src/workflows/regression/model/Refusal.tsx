// Why a panel estimator can't take the equation (P2.2), as a line at the top of its card with the ways out as buttons:
// regressors that never change within a unit, sets the unit effects make collinear, or rows that repeat a unit and period.
import type { FixedEffectsTerms } from '@ceteris/contracts';
import type { Ref } from 'react';
import { Button, Tip } from '../../../ui/buttons';
import { formatCount } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Cut, Name, type Words } from '../../../ui/name';
import { article } from '../../../shell/datasets/logic';
import type { PeriodSet } from './panel';

export type Refused = { repeats: number } | FixedEffectsTerms;

/** The reasons that still stand: a term taken out resolves its own, and any term of a set resolves the set's. */
export function standing(refused: FixedEffectsTerms, terms: string[]): FixedEffectsTerms {
  return {
    neverChange: refused.neverChange.filter((t) => terms.includes(t)),
    collinear: refused.collinear.filter((set) => set.terms.every((t) => terms.includes(t))),
  };
}

/** The terms that carry the mark in the equation: those a reason names, the period dummies apart where the app says what to leave out. */
export const markedTerms = ({ neverChange, collinear }: FixedEffectsTerms): string[] => [...neverChange, ...collinear.flatMap((set) => set.leaveOut ?? set.terms)];

/** "exper, age and the period dummies": the variables as names, then what else the list ends with. */
export const names = (variables: string[], last?: string): Words => {
  const items: Words = [...variables.map((name) => ({ name })), ...(last === undefined ? [] : [last])];
  return items.flatMap((item, i) => (i === 0 ? [item] : [i === items.length - 1 ? ' and ' : ', ', item]));
};

/** One sentence per reason: the variables that never change together, then each collinear set. */
export function reasons({ neverChange, collinear }: FixedEffectsTerms, unit: string, periods: ReadonlySet<string>): Words[] {
  const one = neverChange.length === 1;
  return [
    ...(neverChange.length > 0 ? [[...names(neverChange), ` never ${one ? 'changes' : 'change'} within `, { name: unit }, `, so fixed effects can’t estimate ${one ? 'it' : 'them'}.`]] : []),
    ...collinear.map(({ terms, leaveOut }): Words => {
      const others = terms.filter((t) => !periods.has(t));
      const moves = leaveOut
        ? [...names(leaveOut), leaveOut.length === 1 ? ' moves one for one with the period dummies' : ' each move one for one with the period dummies']
        : [...names(others, others.length < terms.length ? 'the period dummies' : undefined), ' move together exactly'];
      return ['Within ', { name: unit }, ', ', ...moves, ', so fixed effects can’t tell them apart.'];
    }),
  ];
}

export function Refusal({
  refused,
  unit,
  time,
  focus,
  periods,
  ref,
  onLeaveOut,
  onRandomEffects,
  onSeeRepeats,
}: {
  refused: Refused;
  unit: string;
  time: string | null;
  focus: string;
  /** The period dummies in the equation, as one set. */
  periods: PeriodSet | null;
  ref: Ref<HTMLDivElement>;
  /** name: what the button calls the terms it leaves out, a variable or the whole set of period dummies. */
  onLeaveOut: (terms: string[], name: string) => void;
  onRandomEffects: () => void;
  onSeeRepeats: () => void;
}) {
  const id = 'eq-refusal';
  if ('repeats' in refused) {
    const one = refused.repeats === 1;
    return (
      <Shell ref={ref} id={id} sentences={[[`${formatCount(refused.repeats)} ${one ? 'row repeats' : 'rows repeat'} ${article(unit)} `, { name: unit }, ' and ', { name: time ?? '' }, ', so fixed and random effects can’t estimate this.']]}>
        <Button onClick={onSeeRepeats}>
          See them in Clean
        </Button>
      </Shell>
    );
  }
  const set = new Set(periods?.dummies.map((d) => d.name));
  const marked = [...new Set(markedTerms(refused))].filter((t) => t !== focus && !set.has(t));
  const named = [...refused.neverChange, ...refused.collinear.flatMap(({ terms }) => terms)];
  // Never the variable of interest, which may be a period dummy itself.
  const out = named.some((t) => set.has(t)) ? [...set].filter((t) => t !== focus) : [];
  return (
    <Shell ref={ref} id={id} sentences={reasons(refused, unit, set)}>
      {marked.map((term) => (
        <LeaveOut key={term} name={term} among={marked} onClick={() => { onLeaveOut([term], term); }} />
      ))}
      {periods && out.length > 0 && <LeaveOut name={periods.name} among={marked} onClick={() => { onLeaveOut(out, periods.name); }} />}
      <Button onClick={onRandomEffects}>
        Use random effects
      </Button>
      <InfoLink entry="within" />
    </Shell>
  );
}

function LeaveOut({ name, among, onClick }: { name: string; among: string[]; onClick: () => void }) {
  return (
    <Tip label={`Leave ${name} out`}>
      <Button aria-label={`Leave ${name} out`} onClick={onClick}>
        Leave <Cut className="nm card-note-name" name={name} among={among} /> out
      </Button>
    </Tip>
  );
}

/** Takes focus when it answers a press on Estimate, so it is named by its words for screen readers; Tab goes on to its buttons. */
function Shell({ ref, id, sentences, children }: { ref: Ref<HTMLDivElement>; id: string; sentences: Words[]; children: React.ReactNode }) {
  return (
    <div ref={ref} tabIndex={-1} className="card-note card-note-warn eq-refusal" role="group" aria-labelledby={id}>
      <Icon name="alert" small />
      <span id={id} className="card-note-text">
        {sentences.map((words, i) => (
          <span key={i}>
            {i > 0 && ' '}
            {words.map((word, j) => (typeof word === 'string' ? word : <b key={j}><Name>{word.name}</Name></b>))}
          </span>
        ))}
      </span>
      <span className="card-note-actions">{children}</span>
    </div>
  );
}
