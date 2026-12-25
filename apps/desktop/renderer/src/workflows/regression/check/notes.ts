// Check's teaching text (section 10, Detailed only): the notes beside the list and beside each open card. Written for a
// student meeting each assumption for the first time.
import { formatCount } from '../../../ui/format';
import type { CardId, ReasoningId, Verdicts } from './cards';

type Note = [title: string, text: string];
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
      const then = { robust: 'Not needed: robust SEs.', hc3: 'Not needed: the conclusion follows the HC3 SEs.', classical: `Not needed: with ${formatCount(n)} rows the tests rest on large-sample results.` }[ses];
      return { verdict: 'Jarque-Bera rejects normal residuals.', then };
    }
  }
}
