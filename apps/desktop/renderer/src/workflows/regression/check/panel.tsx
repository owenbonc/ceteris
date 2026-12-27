// A fixed or random effects model's checklist (P2.2), in place of the MLR cards.
import { groupedBy } from '@ceteris/project';
import { formatCount } from '../../../ui/format';
import { cardWithoutNumbers, hausmanVerdict, verdictsOf } from './cards';
import { collinearity, exogeneity, FAILS, followed, handledBySes, sampling, tabOf, untestedShape, type CardContext, type Checklist, type Shown } from './checklist';
import { panelNotes } from './notes';
import { HandledBySes, Hausman, hausmanRow, StrictExogeneity, type LeftOut, type PanelModel } from './PanelCards';
import { BadControls, Measurement, Omitted } from './Reasoning';
import { Mlr6, pIn } from './TestCards';

/** left: what the Hausman test left out of its comparison. */
export type PanelContext = CardContext & { panel: PanelModel; left: LeftOut | null };

export function panelChecklist(at: PanelContext): Checklist {
  const { evidence, panel, left } = at;
  const { view, tests, focus, outcome } = evidence;
  const { unit } = panel;
  const { spec } = at.run;
  const fixed = panel.kind === 'fe';
  const notes = panelNotes({ focus, outcome, unit, kind: panel.kind, clusterBy: spec.se === 'cluster' ? spec.clusterBy : null });
  const strict = (id: 'fe4-feedback' | 'fe4-lagged' | 're4-unit', name: string) => tabOf(at, id, name, notes[id], (saved) => <StrictExogeneity saved={saved} id={id} focus={focus} outcome={outcome} unit={unit} />);
  // RE.4 asks FE.4's questions, then its own.
  const questions = [
    tabOf(at, 'fe4-omitted', 'Omitted variables', notes['fe4-omitted'], (saved) => <Omitted saved={saved} focus={focus} outcome={outcome} over={unit} />),
    tabOf(at, 'fe4-measurement', 'Measurement error', notes['fe4-measurement'], (saved) => <Measurement saved={saved} estimand={at.thread.estimand} focus={focus} outcome={outcome} />),
    tabOf(at, 'fe4-bad', 'Bad controls', notes['fe4-bad'], (saved) => <BadControls saved={saved} focus={focus} outcome={outcome} controls={at.controls} />),
    strict('fe4-feedback', 'Feedback'),
    strict('fe4-lagged', 'Lagged outcome'),
    ...(fixed ? [] : [strict('re4-unit', 'Unit effect')]),
  ];
  const spread = (id: 'fe5' | 're5' | 'fe6') => handledBySes(at, id, notes[id], <HandledBySes card={id} evidence={evidence} unit={unit} groups={groupedBy(at.run)} />);
  const incomparable = hausmanVerdict(tests.hausman) === 'nothing-to-compare';
  const normal = followed('fe7', evidence, spec.se === 'classical' && view && view.n < 250 ? 'violated' : 'looks-fine');
  const normality: Shown = {
    id: 'fe7',
    status: normal,
    missing: cardWithoutNumbers('fe7', tests),
    finding: (precision) => {
      if (view && verdictsOf(tests).jarqueBera === true && normal === 'looks-fine') return `Not needed: ${view.seType === 'cluster' ? `SEs clustered by ${view.clusterBy ?? ''}` : `${formatCount(view.n)} rows`}`;
      return tests.jarqueBera ? `Jarque-Bera ${pIn(tests.jarqueBera, precision)}` : '';
    },
    fails: FAILS.normal,
    fixable: normal === 'violated',
    expands: 'card',
    notes: notes.fe7,
    body: (precision) => <Mlr6 evidence={evidence} precision={precision} />,
  };
  return [
    {
      name: 'Specification',
      cards: [
        untestedShape(at, 'fe1', notes.fe1),
        fixed ? collinearity(at, 'fe3', notes.fe3, unit) : collinearity(at, 're3', notes.re3, unit),
        {
          id: 'hausman',
          // On fixed effects a rejection is consistent with the choice, so only random effects can be violated.
          status: incomparable ? 'cant-test' : followed('hausman', evidence, fixed ? 'looks-fine' : 'violated'),
          // With nothing to compare, no reasoning could close it.
          open: incomparable ? false : undefined,
          missing: cardWithoutNumbers('hausman', tests),
          finding: (precision) => hausmanRow(evidence, panel.kind, precision),
          fails: fixed ? undefined : 'random effects estimates are biased',
          fixable: !fixed,
          expands: 'card',
          notes: notes.hausman,
          body: (precision) => <Hausman evidence={evidence} panel={panel} left={left} precision={precision} />,
        },
      ],
    },
    { name: 'Sample', cards: [sampling(at, 'fe2', 'units missing for a reason related to the outcome: biased', notes.fe2)] },
    { name: 'Exogeneity', cards: [exogeneity(at, fixed ? 'fe4' : 're4', questions)] },
    { name: 'Inference', cards: [spread(fixed ? 'fe5' : 're5'), spread('fe6'), ...(fixed ? [normality] : [])] },
  ];
}
