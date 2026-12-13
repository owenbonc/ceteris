// The interpretation helpers (5.5): log readings, a quadratic's marginal effect and turning point, an interaction's
// effect at a chosen value, each with its SE and CI. A withheld helper (it uses the variable of interest before the
// look) shows nothing, not a placeholder (rule 5).
import type { HelperRequest, HelperView } from '@ceteris/contracts';
import { useState } from 'react';
import { Teach } from '../../../ui/explain';
import { formatPercent } from '../../../ui/format';
import { formats, type Precision } from './ResultsTable';
import './shared.css';

export type HelperItem = { request: HelperRequest; view: HelperView };

export type HelpersProps = {
  helpers: HelperItem[];
  precision?: Precision;
  /** Reads an interaction's effect at another value of its other variable; undefined goes back to its sample mean. */
  onAt?: (request: Extract<HelperRequest, { kind: 'interaction' }>, at: number | undefined) => void;
};

type WithCi = {
  estimate: number;
  se: number;
  ci: [number, number];
  hc3?: { se: number; ci: [number, number] };
};

export function Helpers({ helpers, precision, onAt }: HelpersProps) {
  const f = formats(precision);
  // "25.04 (SE 1.480; CI 22.12 to 27.95)", with the HC3 interval when the small-sample rule applies (rule 10).
  const est = (x: WithCi, unit = '') =>
    `${f.value(x.estimate)}${unit} (SE ${f.value(x.se)}${unit}; CI ${f.value(x.ci[0])}${unit} to ${f.value(x.ci[1])}${unit}` +
    (x.hc3 ? `; HC3 CI ${f.value(x.hc3.ci[0])}${unit} to ${f.value(x.hc3.ci[1])}${unit})` : ')');
  const shown = helpers.filter((h) => h.view.state === 'shown');
  if (shown.length === 0) return null;
  return (
    <span className="helpers">
      {shown.map(({ request, view }) => {
        if (view.state !== 'shown') return null;
        const key = JSON.stringify(request);
        if (view.kind === 'quadratic' && request.kind === 'quadratic')
          return (
            <span key={key} className="helpers">
              <span>
                Turning point of {request.term}: {est(view.turningPoint)}; {formatPercent(view.sharePast)} of rows past it.
              </span>
              <span>
                Effect of one more {request.term} at {request.term} = {f.value(view.at)}
                {request.at === undefined && ' (its mean)'}: {est(view.marginal)}.
              </span>
              <Teach>
                With a square, the effect of {request.term} changes with {request.term}: it is β<sub>{request.term}</sub> + 2β<sub>{request.square}</sub> × {request.term}.
                Past the turning point the effect changes sign.
              </Teach>
            </span>
          );
        if (view.kind === 'logs' && request.kind === 'logs')
          return (
            <span key={key} className="helpers">
              {view.form === 'log-level' && (
                <span>
                  One more {request.term}: {est(view.effect, '%')} in the outcome{view.exact && `, exactly ${est(view.exact, '%')}`}.
                </span>
              )}
              {view.form === 'log-log' && (
                <span>
                  Elasticity of the outcome to {request.term}: {est(view.effect)}.
                </span>
              )}
              {view.form === 'level-log' && (
                <span>
                  1% more {request.term}: the outcome changes by {est(view.effect)}.
                </span>
              )}
              <Teach>
                {view.form === 'log-level'
                  ? `With a logged outcome, 100 × β is close to the percent change for one more ${request.term}; the exact change is 100(e^β − 1), which matters once β is large.`
                  : view.form === 'log-log'
                    ? `With both logged, a 1% change in ${request.term} goes with a β% change in the outcome.`
                    : `With only ${request.term} logged, a 1% change in it goes with a change of β/100 in the outcome, in the outcome's units.`}
              </Teach>
            </span>
          );
        if (view.kind === 'interaction' && request.kind === 'interaction')
          return (
            <span key={key} className="helpers">
              <span className="helper-at">
                {view.effects.map((e) => (
                  <span key={e.at}>
                    Effect of one more {request.term} at {request.by} = {f.value(e.at)}
                    {request.at === undefined && ' (its mean)'}: {est(e)}.
                  </span>
                ))}
                {onAt && <AtField request={request} onAt={onAt} />}
              </span>
              <Teach>
                With an interaction, the effect of {request.term} depends on {request.by}: it is β<sub>{request.term}</sub> + β<sub>{request.interaction}</sub> ×{' '}
                {request.by}.
              </Teach>
            </span>
          );
        return null;
      })}
    </span>
  );
}

/** The value of the other variable to read the effect at; empty is its sample mean (5.5). */
function AtField({ request, onAt }: { request: Extract<HelperRequest, { kind: 'interaction' }>; onAt: NonNullable<HelpersProps['onAt']> }) {
  const [text, setText] = useState(request.at?.[0] === undefined ? '' : String(request.at[0]));
  const submit = () => {
    const trimmed = text.trim();
    const at = trimmed === '' ? undefined : Number(trimmed);
    if (at === undefined || Number.isFinite(at)) onAt(request, at);
  };
  return (
    <input
      className="field-input tb-value tn"
      inputMode="decimal"
      placeholder="mean"
      aria-label={`Read the effect of ${request.term} at this value of ${request.by}; empty is its sample mean. Enter reads it`}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') submit();
      }}
      onBlur={submit}
    />
  );
}
