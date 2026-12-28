// Model's margin: what the equation, its estimator and its standard errors say, in words.
import { columnRecipes, unitOf } from '@ceteris/project';
import type { RunView } from '@ceteris/contracts';
import { Margin, Teach } from '../../../ui/explain';
import { InfoLink } from '../../../ui/help';
import { Sentence } from '../../../ui/name';
import { helperRequests, listed } from '../shared';
import type { Step } from './useModelDraft';

export function ModelMargin({ step: { dataset, thread, outcome, focus, terms, iv, panel, run, runNow }, shown }: { step: Step; shown: RunView | null }) {
  const logged = new Set([...Object.entries(columnRecipes(dataset.meta.columns, dataset.clean)).flatMap(([name, r]) => (r.kind === 'log' ? [name] : [])), ...dataset.terms.filter((r) => r.kind === 'log').map((r) => r.name)]);
  // The unit the shown model's SEs could be clustered by: its own, or the declared panel's.
  const unit = (runNow && unitOf(runNow)) ?? panel?.unit;

  return (
    <Margin>
      <Teach title="The equation in words">
        {outcome} is explained by {focus}
        {terms.length > 1 && <>, holding <Sentence text={listed(terms.filter((t) => t !== focus))} names={terms} /> fixed</>}, plus an error for everything the equation leaves out.
        The coefficient on {focus} is its effect with the others held fixed.
      </Teach>
      {!run && (
        <Teach title="Build the equation">
          Drag in the variables you need to hold fixed, then estimate it. Every model you estimate is kept in the history.
        </Teach>
      )}
      {terms.some((t) => dataset.terms.some((r) => r.kind === 'power' && r.name === t)) && (
        <Teach title="Squares">
          With a square, the effect of a variable changes as it grows, so one coefficient no longer tells the whole story.
          {helperRequests({ outcome, regressors: terms }, dataset.terms, columnRecipes(dataset.meta.columns, dataset.clean), focus).some((r) => r.kind === 'quadratic') &&
            ' The helper under the table reads the effect at the mean and where it turns.'}
        </Teach>
      )}
      {(logged.has(outcome) || terms.some((t) => logged.has(t))) && (
        <Teach title="Logs">
          With a logged outcome, a coefficient times 100 is roughly the percent change for one more unit; with a logged variable too, it is the percent
          change for a 1 percent change. The helper gives the exact figure.
        </Teach>
      )}
      {iv && (
        <Teach title="Instruments">
          If something the equation leaves out drives both {iv.endogenous} and {outcome}, OLS gives {iv.endogenous} the credit for it. An instrument moves {iv.endogenous} but reaches{' '}
          {outcome} only through it. The first stage explains {iv.endogenous} by the instruments and the other regressors, and 2SLS then uses only the part of {iv.endogenous} they move.{' '}
          <InfoLink entry="instruments" />
        </Teach>
      )}
      {panel && (
        <Teach title="The estimator">
          The same {panel.unit} appears in several rows. Fixed effects compares each {panel.unit} with itself, so nothing fixed about it can bias the result; random effects and pooled OLS
          rest on what is fixed being unrelated to your regressors.{thread.estimand.reading === 'causal' && ' For a causal question fixed effects is the safer choice.'} <InfoLink entry="estimator" />
        </Teach>
      )}
      {runNow && (
        <Teach title="Standard errors">
          {runNow.se === 'cluster'
            ? `Clustered by ${runNow.clusterBy}: the errors of rows in one group may move together, and these standard errors allow for it.`
            : runNow.se === 'classical'
              ? unit
                ? `Classical standard errors assume the errors spread the same in every row and that those of one ${unit} are unrelated. SEs clustered by ${unit} allow for both.`
                : 'Classical standard errors assume the errors spread the same in every row. Robust ones don’t, which is why HC1 is the default.'
              : `${runNow.se} standard errors stay valid when the errors spread more in some rows than others; HC1 matches Stata’s , robust.`}{' '}
          {runNow.estimator.kind === 'ols' && runNow.se !== 'cluster' && runNow.se !== 'HC3' && 'Under 250 rows an HC3 column joins, the more cautious one. '}
          <InfoLink entry="se" />
        </Teach>
      )}
      {shown && shown.visibility !== 'revealed' && (
        <Teach title={`Why ${focus}’s estimate isn’t in the table yet`}>
          Its row shows the standard error now. Its estimate, t, p and confidence interval, and the R² and F that would give it away, fill in when
          you lock the model. Deciding the model before seeing the answer keeps the choice honest.
        </Teach>
      )}
      {run && (
        <Teach title="Specification tests">
          Test whether a control belongs, for example whether a square is needed. For a causal question, a confounder belongs in the model whatever its
          significance, and R² can’t tell you which controls belong.
        </Teach>
      )}
    </Margin>
  );
}
