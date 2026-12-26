// Check's teaching text (section 10, Detailed only): the notes beside the list and beside each open card. Written for a
// student meeting each assumption for the first time.
import { article } from '../../../shell/datasets/logic';
import { formatCount } from '../../../ui/format';
import type { CardId, IvCardId, PanelCardId, PanelKind, PanelReasoningId, ReasoningId, Verdicts } from './cards';

export type Note = [title: string, text: string];
type Names = { focus: string; outcome: string };

export const LIST_NOTES: Note[] = [
  [
    'Reading the list',
    "Each row is one assumption behind your estimate. A ticked circle means the test found no evidence against it, never that it is confirmed; for normality it can also mean your tests don't rest on it, and the card shows what the test found. Some can't be tested with data; for those you reason it through, and their best status is reasoned through.",
  ],
  [
    'Minimum detectable effect',
    'The smallest effect this model could reliably detect: the standard error of your variable of interest times the sum of two t values, for a 5 percent two-sided test with 80 percent power. The sum is 2.8 in large samples and more with few degrees of freedom (3.11 at 10), and it is the standard approximation, not the exact noncentral t answer. With a square, a log or an interaction beside the variable, it is the standard error of its effect at the averages the line names. Neither number shows the estimate or its sign.',
  ],
  ['Locking', 'marks this model as your answer and shows its result. It is never blocked; the report lists what was still open.'],
];

const WHY4 = "MLR.4 can't be tested with data, so you reason it through, one source of trouble at a time. Its best status is reasoned through, never looks fine.";

export function cardNotes(card: CardId, tab: ReasoningId, { focus, outcome }: Names): Note[] {
  switch (card) {
    case 'mlr1':
      return [
        ['What it assumes', 'The outcome is a sum of your terms, each times a coefficient, plus an error. Logs and squares are fine: they are still terms.'],
        ['RESET', 'adds powers of the fitted values and tests whether they matter. If they do, a square, a log or an interaction is probably missing. It checks functional form only, not omitted variables.'],
        ['The plot', 'An even band around zero is what a well-shaped model leaves behind. A curve in the band points to a missing square or log.'],
        ['Looks fine', 'means no evidence against, not proof. With many rows the test picks up departures too small to matter; with a few dozen, a pass means little.'],
      ];
    case 'mlr3':
      return [
        ['What it assumes', 'No term is an exact combination of the others. If one were, Model would have stopped and named the terms.'],
        ['VIF', "says how much a term's standard error is inflated because the other terms predict it. A variable and its square always move together, so their VIFs are high by construction."],
        ['What to do', 'Nothing, usually. Dropping a term to lower a VIF changes what the other coefficients mean.'],
      ];
    case 'mlr2':
      return [
        ['What it assumes', 'Each row is drawn at random from the population you want to talk about. No test can show how the sample was drawn, so you reason it through.'],
        [
          'Worked example',
          'Keep only people with a wage below 20 and the high earners among the well educated disappear, so the line through what is left is too flat. Keep only people with 12 or more years of education and the line through them is still the right line for them.',
        ],
        ['Groups', 'Workers in firms, students in schools, repeated years of one unit: rows in a group share shocks, so ordinary robust SEs are too small. Cluster-robust SEs by the grouping column allow for that.'],
        ['Your answers', 'stay with the estimand when the model changes.'],
      ];
    case 'mlr4':
      return ({
        'mlr4-omitted': [
          ['Why reason it', WHY4],
          ['Worked example', `A variable that raises ${outcome} and moves with ${focus}, left out of the model, lets ${focus} pick up part of its effect. In a wage equation, more able people tend to get more schooling and would earn more at any level of it.`],
          [
            'With other regressors',
            `the same ratio applies to ${focus} after removing what the other regressors explain. So the sign table is an approximation, and the relationship after the other regressors are accounted for can even have the opposite sign to the raw correlation.`,
          ],
        ],
        'mlr4-measurement': [
          ['The picture', 'Noise in x spreads the points sideways, so the line through them is flatter than the true one.'],
          ['With other regressors', `the ratio uses what is left of true ${focus} after removing what they explain, so the shrinkage is worse, and the other coefficients are biased too.`],
          ['Not a proof', "Noise alone doesn't prove the estimate is too small. If the error isn't random, the bias can go either way, so reason from how the data was recorded."],
        ],
        'mlr4-proxy': [
          ['What a proxy is', "It stands in for something you can't measure, such as a test score for ability. It removes the bias only if both conditions hold."],
          ['Condition 1', `Once the missing variable itself is held fixed, the proxy has no effect of its own on ${outcome}.`],
          ['Condition 2', `Once the proxy is known, ${focus} and the other regressors don't help predict the missing variable any further. Usually the hard one.`],
        ],
        'mlr4-bad': [
          [
            'A channel',
            `is a control caused by ${focus}. Control for it and the path through it is switched off: what is left is the effect of ${focus} among rows with the same value of the channel, a different estimand.`,
          ],
          ['Caused by the outcome', `A control that ${outcome} itself causes biases the estimate.`],
        ],
      } satisfies Record<ReasoningId, Note[]>)[tab];
    case 'mlr5':
      return [
        ['What it assumes', 'The unexplained part of the outcome varies by the same amount at every level of the regressors.'],
        ['Why no test picks the SEs', 'Choosing standard errors by a pretest distorts the final test, so robust SEs are the default and these tests only describe the data.'],
        ['The plot', 'A fan that opens to the right is the usual sign: the spread of the residuals grows with the fitted value. Compare the SE columns to see how much it matters.'],
      ];
    case 'mlr6':
      return [
        ['What it assumes', 'The errors follow a normal distribution.'],
        ['When it matters', 'Only for classical standard errors in small samples. With robust SEs or a large sample, inference relies on large-sample results instead.'],
        ['The Q-Q plot', 'Points on the line mean the residuals look normal. Tails that bend away mean a few very high or very low values.'],
      ];
    case 'influence':
      return [
        ['Leverage', "How unusual a row's regressors are."],
        ["Cook's distance", 'How much the estimates move when that one row is left out. The dashed line is the usual cut-off, 4 divided by the number of rows.'],
        ['What happens next', 'Once the model is locked, Robustness can show the estimate without a point beside the main result. The point stays in the main model.'],
      ];
  }
}

/** The notes beside a fixed or random effects model's card (P2.2). */
export function panelNotes(card: PanelCardId, tab: PanelReasoningId, { focus, outcome, unit, kind, clusterBy }: Names & { unit: string; kind: PanelKind; clusterBy: string | null }): Note[] {
  const oneUnit = `${article(unit)} ${unit}`;
  switch (card) {
    case 'fe1':
      return [
        ['What it assumes', `The outcome is a sum of your terms, one constant of its own for each ${unit}, and an error.`],
        ['No RESET', "It isn't established for fixed and random effects, so nothing here tests the shape. Its best status is reasoned through."],
        ['The plot', 'uses the transformed data the model is estimated on. A curve in the band points to a missing square or log.'],
      ];
    case 'fe2':
      return [
        ['What it assumes', `Each ${unit} is drawn at random from the population you want to talk about. Its rows over time can be related.`],
        ['Missing periods', `${oneUnit.replace(/^a/, 'A')} that leaves the panel for a reason related to ${outcome} is selection on the outcome. One that leaves for a reason fixed about it is less of a worry under fixed effects.`],
      ];
    case 'fe3':
      return [
        ['What it assumes', `Every regressor changes over time within at least some ${unit}, and none is an exact combination of the others once each is compared with its own average.`],
        ['VIF', "on the data as fixed effects uses it. A term that hardly changes within a unit leaves little to estimate from, which its standard error shows."],
      ];
    case 're3':
      return [
        ['What it assumes', 'No regressor is an exact combination of the others.'],
        ['VIF', 'on the data as random effects uses it: a precision cost, not a violation.'],
      ];
    case 'fe5':
    case 're5':
      return [
        ['What it assumes', 'The unexplained part of the outcome varies by the same amount in every row.'],
        clusterBy !== null
          ? ['Why nothing tests it', `The SEs clustered by ${clusterBy} are right whether it holds or not, so a test would change nothing.`]
          : ['Why it matters', `Classical SEs need it, and this model uses them. SEs clustered by ${unit} allow for a failure.`],
      ];
    case 'fe6':
      return [
        ['What it assumes', `${oneUnit.replace(/^a/, 'A')}'s errors in different periods are unrelated.`],
        ['Why it matters', `They rarely are: a good year is often followed by another. Classical SEs are then too small, and SEs clustered by ${clusterBy ?? unit} allow for it.`],
      ];
    case 'fe7':
      return cardNotes('mlr6', 'mlr4-omitted', { focus, outcome });
    case 'hausman':
      return [
        ['What it compares', 'Fixed effects is right whether or not what is fixed about a unit is related to the regressors; random effects only if it is not. If the two estimates differ by more than chance, that assumption is in doubt.'],
        ['Two tests', `The robust one allows the errors of one ${clusterBy ?? unit} to move together. The textbook one needs classical SEs to be right, which they rarely are on a panel, so it never sets the status.`],
        ['Before the lock', 'It shows as a statistic and a p value: whether the estimates differ, never either one or its sign. With the standard errors on screen it can give the size of the gap between them.'],
      ];
    case 'fe4':
    case 're4':
      return (
        {
          'fe4-omitted': [
            ['Why reason it', "No data can test this, so you reason it through, one source of trouble at a time. Its best status is reasoned through, never looks fine."],
            kind === 'fe'
              ? ['What is left to worry about', `Only what changes over time within ${unit}. Under fixed effects anything fixed about it, such as ability, is already held constant.`]
              : ['Two kinds', `This asks about what changes over time within ${unit}. Random effects doesn’t hold constant what is fixed about it, such as ability, which the Unit effect tab asks about.`],
          ],
          'fe4-measurement': [
            ['Worse than in a cross-section', kind === 'fe'
                ? `Comparing ${oneUnit} with itself removes much of the real variation in ${focus} and keeps the error, so the estimate can shrink more.`
                : `Random effects takes out part of each ${unit}’s average, and with it part of the real variation in ${focus}, and keeps the error, so the estimate can shrink more.`],
          ],
          'fe4-bad': cardNotes('mlr4', 'mlr4-bad', { focus, outcome }),
          'fe4-feedback': [['Why it matters', `Strict exogeneity needs the error in every period to be unrelated to ${focus} in every period, not only its own. A shock that changes ${focus} later breaks it.`]],
          'fe4-lagged': [
            [
              'Why it matters',
              kind === 'fe'
                ? `The average each ${unit} is compared with holds the later errors, so an earlier ${outcome} is related to them. The bias shrinks as periods are added, not units.`
                : `What is fixed about each ${unit} is in its error in every period, and in every earlier ${outcome}, so the two are related.`,
            ],
          ],
          're4-unit': [['Why it matters', `Random effects compares units with each other too, so anything fixed about ${oneUnit} that is related to a regressor biases it.`]],
        } satisfies Partial<Record<PanelReasoningId, Note[]>>
      )[tab as 'fe4-omitted'];
  }
}

/** The notes beside a 2SLS model's card (P2.3). */
export function ivNotes(card: IvCardId, { focus, outcome, endogenous }: Names & { endogenous: string }): Note[] {
  switch (card) {
    case 'iv1':
      return [
        ['What it assumes', 'The outcome is a sum of your terms, each times a coefficient, plus an error, as in OLS.'],
        ['No RESET', "It isn't established for 2SLS, so nothing here tests the shape. Its best status is reasoned through."],
      ];
    case 'iv2':
      return cardNotes('mlr2', 'mlr4-omitted', { focus, outcome });
    case 'iv3':
      return [
        ['What it assumes', `Once the other regressors are held fixed, the instruments still move ${endogenous}. This is the one part of a good instrument the data can show.`],
        ['Why 10', `With weak instruments 2SLS leans toward OLS's estimate and its standard error is too small, even with many rows. An F of 10 keeps that lean small.`],
      ];
    case 'iv4':
      return [
        ['Two questions', `An instrument has to reach ${outcome} only through ${endogenous}, and be unrelated to everything else that drives ${outcome}. A parent's schooling fails the first if educated parents also help their children find better jobs.`],
        ['What the test can say', `Each instrument alone gives an estimate. The overidentification test asks whether they agree. Two that are wrong in the same way agree too, so agreement is never proof.`],
      ];
    case 'iv5':
      return [['What it assumes', 'The unexplained part of the outcome varies by the same amount at every level of the instruments. Robust SEs allow for a failure.']];
    case 'endogeneity':
      return [
        ['What it compares', `If nothing left out drives both ${endogenous} and ${outcome}, OLS and 2SLS estimate the same thing and OLS is more precise. The test adds the first stage's residual to the OLS equation and asks whether it matters.`],
        ['Before the lock', 'It shows as an F and a p value: whether the estimates differ, never either one or its sign. With the standard errors on screen it can give the exact size of the gap between them.'],
      ];
  }
}

/** What inference rests on: robust SEs, classical SEs whose conclusion follows HC3 (rule 10), or classical SEs alone, which means 250 rows or more. */
export type Ses = 'robust' | 'hc3' | 'classical';

/**
 * A testable card's lead in Concise: its tests' verdicts at 5 percent in words, then what the model's SEs make of a
 * rejection. null while no test the card follows has a verdict; with one of MLR.5's two, what that one found, by its
 * name. The engine's full sentences show in Detailed.
 * n: the rows the model used; strength: RESET's p and the rows it was read on ("p < 0.001, n = 517"), so MLR.1 says how strong the evidence is.
 */
export function testLead(card: 'mlr1' | 'mlr5' | 'mlr6', verdicts: Verdicts, ses: Ses, n: number, strength = ''): { verdict: string; then: string } | null {
  switch (card) {
    case 'mlr1': {
      const reset = verdicts.reset;
      if (typeof reset !== 'boolean') return null;
      const evidence = strength && ` (${strength})`;
      // A rejection is about the form of the terms, never a verdict that OLS's linearity in parameters failed (Owen, December 14).
      return reset
        ? { verdict: `RESET rejects the functional form${evidence}.`, then: 'A square, a log or an interaction may be missing; the model is still linear in its parameters.' }
        : { verdict: `RESET finds no missing nonlinearity${evidence}.`, then: '' };
    }
    case 'mlr5': {
      const { breuschPagan: bp, white } = verdicts;
      const then = { robust: 'Handled by robust SEs.', hc3: 'Handled by the HC3 SEs.', classical: 'Classical SEs assume it.' }[ses];
      if (typeof bp !== 'boolean' || typeof white !== 'boolean') {
        const [name, rejects] = typeof bp === 'boolean' ? ['Breusch-Pagan', bp] : ['White', white];
        if (typeof rejects !== 'boolean') return null;
        return rejects ? { verdict: `${name} rejects equal spread.`, then } : { verdict: `${name} doesn't reject equal spread.`, then: '' };
      }
      if (!bp && !white) return { verdict: 'Neither test rejects equal spread.', then: '' };
      return { verdict: bp && white ? 'Both tests reject equal spread.' : bp ? "Breusch-Pagan rejects equal spread; White doesn't." : "White rejects equal spread; Breusch-Pagan doesn't.", then };
    }
    case 'mlr6': {
      const jb = verdicts.jarqueBera;
      if (typeof jb !== 'boolean') return null;
      if (!jb) return { verdict: 'No evidence against normal residuals.', then: '' };
      // Fixed effects with classical SEs has no HC3 to fall back on (rule 10), so its small samples rest on normality.
      if (ses === 'classical' && n < 250) return { verdict: 'Jarque-Bera rejects normal residuals.', then: `With classical SEs and ${formatCount(n)} rows, the t and F tests rest on it.` };
      const then = { robust: 'Not needed: robust SEs.', hc3: 'Not needed: the conclusion follows the HC3 SEs.', classical: `Not needed: with ${formatCount(n)} rows the tests rest on large-sample results.` }[ses];
      return { verdict: 'Jarque-Bera rejects normal residuals.', then };
    }
  }
}
