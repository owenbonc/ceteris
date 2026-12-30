// An OLS model's checklist (5.6): MLR.1 to MLR.6 and the influential points.
import { groupedBy } from '@ceteris/project';
import { formatCount } from '../../../ui/format';
import type { useInstrumentsLink } from '../model/instruments';
import { cardWithoutNumbers, withoutDiagnose } from './cards';
import { badControls, collinearity, exogeneity, FAILS, followed, sampling, tabOf, type CardContext, type Checklist } from './checklist';
import { olsNotes } from './notes';
import { Measurement, Omitted, Proxy } from './Reasoning';
import { Influence, Mlr1, Mlr5, Mlr6, pIn, sesOf } from './TestCards';

/** instrument: absent when the estimand's reading is an association. */
type OlsContext = CardContext & { instrument?: ReturnType<typeof useInstrumentsLink> };

export function olsChecklist(at: OlsContext): Checklist {
  const { evidence } = at;
  const { view, tests, diagnose, focus, outcome } = evidence;
  const notes = olsNotes({ focus, outcome });
  const ses = view && sesOf(view);
  const spread = followed('mlr5', evidence);
  // No conclusion rests on normality, so it is fine whatever Jarque-Bera finds: SEs are robust, HC3 leads (rule 10), or the sample is large.
  const normal = followed('mlr6', evidence, 'looks-fine');
  return [
    {
      name: 'Specification',
      cards: [
        {
          id: 'mlr1',
          status: followed('mlr1', evidence),
          missing: cardWithoutNumbers('mlr1', tests),
          problem: 'RESET rejects the functional form. A square, a log or an interaction may be missing',
          finding: (precision) => (tests.reset ? `RESET ${pIn(tests.reset, precision)}` : ''),
          fails: FAILS.shape,
          fixable: true,
          expands: 'card',
          notes: notes.mlr1,
          body: (precision) => <Mlr1 evidence={evidence} precision={precision} />,
        },
        collinearity(at, 'mlr3', notes.mlr3),
      ],
    },
    { name: 'Sample', cards: [sampling(at, 'mlr2', FAILS.sample, notes.mlr2)] },
    {
      name: 'Exogeneity',
      cards: [
        exogeneity(at, 'mlr4', [
          tabOf(at, 'mlr4-omitted', 'Omitted variables', notes['mlr4-omitted'], (saved) => <Omitted saved={saved} focus={focus} outcome={outcome} instrument={at.instrument} />),
          tabOf(at, 'mlr4-measurement', 'Measurement error', notes['mlr4-measurement'], (saved) => <Measurement saved={saved} estimand={at.thread.estimand} focus={focus} outcome={outcome} />),
          tabOf(at, 'mlr4-proxy', 'Proxy variables', notes['mlr4-proxy'], (saved) => <Proxy saved={saved} focus={focus} outcome={outcome} columns={at.columns} />),
          badControls(at, 'mlr4-bad', notes['mlr4-bad']),
        ]),
      ],
    },
    {
      name: 'Inference',
      cards: [
        {
          id: 'mlr5',
          status: spread,
          handled: ses !== 'classical',
          missing: cardWithoutNumbers('mlr5', tests),
          problem: 'Equal spread is rejected, and classical SEs assume it',
          finding: () => {
            if (spread === 'violated') return ses === 'classical' ? 'Classical SEs assume equal spread' : `Handled by ${ses === 'hc3' ? 'HC3' : 'robust'} SEs`;
            return spread === 'looks-fine' ? 'No evidence against equal spread' : '';
          },
          fails: `${FAILS.spread}. The estimates stay unbiased`,
          fixable: true,
          expands: 'card',
          notes: notes.mlr5,
          body: (precision) => <Mlr5 evidence={evidence} groups={groupedBy(at.run)} precision={precision} />,
        },
        {
          id: 'mlr6',
          status: normal,
          missing: cardWithoutNumbers('mlr6', tests),
          finding: () => (ses && normal === 'looks-fine' ? `Not needed: ${{ robust: 'robust SEs, ', hc3: 'HC3 SEs, ', classical: '' }[ses]}${formatCount(view.n)} rows` : ''),
          fails: FAILS.normal,
          expands: 'card',
          notes: notes.mlr6,
          body: (precision) => <Mlr6 evidence={evidence} precision={precision} />,
        },
      ],
    },
    {
      name: 'Influence',
      cards: [
        {
          id: 'influence',
          status: null,
          missing: withoutDiagnose("Cook's distance", diagnose)[0],
          finding: () => {
            if (diagnose?.state !== 'shown' || !diagnose.influential) return '';
            const n = diagnose.influential.rows.length;
            return n === 0 ? 'None above the cut-off' : `${String(n)} above the cut-off`;
          },
          expands: 'card',
          notes: notes.influence,
          body: (precision) => <Influence evidence={evidence} precision={precision} />,
        },
      ],
    },
  ];
}
