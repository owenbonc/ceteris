// A 2SLS model's checklist (P2.3).
import { groupedBy } from '@ceteris/project';
import type { IvModel } from './answers';
import { cardWithoutNumbers, verdictsOf, withoutResult } from './cards';
import { FAILS, followed, handledBySes, reasonedLine, reasonedThrough, sampling, untestedShape, type CardContext, type Checklist } from './checklist';
import { Endogeneity, ErrorSpread, Exclusion, Relevance, relevanceFinding, savedInstruments } from './InstrumentCards';
import { ivNotes } from './notes';
import { pIn } from './TestCards';

type IvContext = CardContext & { iv: IvModel };

export function ivChecklist(at: IvContext): Checklist {
  const { thread, evidence, iv } = at;
  const { view, viewFailed, tests, focus, outcome } = evidence;
  const notes = ivNotes({ focus, outcome, endogenous: iv.endogenous.name });
  const { overid, endogeneity } = verdictsOf(tests);
  const saved = savedInstruments(thread.id, thread.cards, iv);
  const marks = saved.each.map(({ answer }) => answer);
  const waiting = iv.instruments.length > 1 && overid === undefined;
  const first = view?.firstStage;
  const weak = first?.weak;
  return [
    {
      name: 'Specification',
      cards: [
        untestedShape(at, 'iv1', notes.iv1),
        {
          id: 'endogeneity',
          // A rejection is consistent with using instruments, so it is never violated.
          status: followed('endogeneity', evidence, 'looks-fine'),
          missing: cardWithoutNumbers('endogeneity', tests),
          finding: (precision) => (endogeneity === undefined ? '' : `${endogeneity === true ? 'Consistent with using instruments' : 'No evidence they differ'}${precision === 'full' ? ` · ${pIn(tests.endogeneity, precision)}` : ''}`),
          expands: 'card',
          notes: notes.endogeneity,
          body: (precision) => <Endogeneity evidence={evidence} model={iv} precision={precision} />,
        },
      ],
    },
    { name: 'Sample', cards: [sampling(at, 'iv2', FAILS.sample, notes.iv2)] },
    {
      name: 'Exogeneity',
      cards: [
        {
          id: 'iv3',
          status: !view ? 'not-checked' : weak === undefined ? 'cant-test' : weak ? 'violated' : 'looks-fine',
          missing: viewFailed ? withoutResult(viewFailed) : undefined,
          finding: (precision) => relevanceFinding(first, precision),
          detail: relevanceFinding(first, 'display'),
          fails: '2SLS has nothing to work with',
          fixable: weak === true,
          expands: 'card',
          notes: notes.iv3,
          body: (precision) => <Relevance evidence={evidence} model={iv} precision={precision} />,
        },
        {
          id: 'iv4',
          status: overid === true ? 'violated' : waiting ? 'not-checked' : reasonedThrough(marks),
          // A rejection still leaves the reasoning open.
          open: overid === true && !saved.reasoned ? true : undefined,
          problem: overid === false ? 'The instruments agree, which can’t show that any of them is valid' : undefined,
          // Without an overidentification test the instruments still have their reasoning.
          missing: tests.overid?.state === 'failed' ? cardWithoutNumbers('iv4', tests) : undefined,
          finding: () => (overid === true ? 'Rejects: the instruments don’t agree' : reasonedLine(marks)),
          detail: saved.reasoned || waiting ? undefined : reasonedLine(marks),
          fails: "2SLS is biased, and more data doesn't fix it",
          fixable: overid === true,
          expands: 'card',
          notes: notes.iv4,
          mark: saved,
          body: (precision) => <Exclusion evidence={evidence} model={iv} each={saved.each} precision={precision} />,
        },
      ],
    },
    { name: 'Inference', cards: [handledBySes(at, 'iv5', notes.iv5, <ErrorSpread evidence={evidence} groups={groupedBy(at.run)} />)] },
  ];
}
