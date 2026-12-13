// The interpretation helpers (5.5): log readings, a quadratic's marginal effect and turning point, an interaction's
// effect at a chosen value, each with its SE and CI. A withheld helper (it uses the variable of interest before the
// look) shows nothing, not a placeholder (rule 5).
import type { HelperRequest, HelperView } from '@ceteris/contracts';
import { useState } from 'react';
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
  const est = (x: WithCi, unit = '') =>
    `${f.value(x.estimate)}${unit} (${f.value(x.se)}) · CI ${f.value(x.ci[0])}${unit} to ${f.value(x.ci[1])}${unit}` +
    (x.hc3 ? ` · HC3 CI ${f.value(x.hc3.ci[0])}${unit} to ${f.value(x.hc3.ci[1])}${unit}` : '');
  return (
    <>
      {helpers.map(({ request, view }) => {
        if (view.state !== 'shown') return null;
        const key = JSON.stringify(request);
        if (view.kind === 'quadratic' && request.kind === 'quadratic')
          return (
            <span key={key}>
              Turning point of {request.term} {est(view.turningPoint)} · {formatPercent(view.sharePast)} past it · effect of {request.term} at{' '}
              {f.value(view.at)} {est(view.marginal)}
            </span>
          );
        if (view.kind === 'logs' && request.kind === 'logs') {
          const reading =
            view.form === 'log-level'
              ? `One more ${request.term}: ${est(view.effect, '%')}`
              : view.form === 'log-log'
                ? `Elasticity of ${request.term}: ${est(view.effect)}`
                : `1% more ${request.term}: ${est(view.effect)}`;
          return (
            <span key={key}>
              {reading}
              {view.exact && ` · exact ${est(view.exact, '%')}`}
            </span>
          );
        }
        if (view.kind === 'interaction' && request.kind === 'interaction')
          return (
            <span key={key} className="helper-at">
              {view.effects.map((e) => (
                <span key={e.at}>
                  Effect of {request.term} at {request.by} = {f.value(e.at)}: {est(e)}
                </span>
              ))}
              {onAt && <AtField request={request} onAt={onAt} />}
            </span>
          );
        return null;
      })}
    </>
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
      className="tb-num tn"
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
