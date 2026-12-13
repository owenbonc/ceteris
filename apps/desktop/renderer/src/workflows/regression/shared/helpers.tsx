// The interpretation helpers (5.5): log readings, a quadratic's marginal effect and turning point, an interaction's
// effect at a chosen value, each with its SE and CI. A withheld helper (it uses the variable of interest before the
// look) shows nothing, not a placeholder (rule 5).
import { Collapsible } from '@base-ui/react/collapsible';
import type { HelperRequest, HelperView } from '@ceteris/contracts';
import { useState, type ReactNode } from 'react';
import { Teach } from '../../../ui/explain';
import { TextField } from '../../../ui/fields';
import { formatPercent } from '../../../ui/format';
import { Icon } from '../../../ui/icons';
import { formats, type Precision } from './ResultsTable';
import './shared.css';

export type HelperItem = { request: HelperRequest; view: HelperView };

/** A helper that reads at a value of x: a quadratic's marginal effect, or an interaction's effect at a value of its other variable. */
export type AtRequest = Extract<HelperRequest, { kind: 'quadratic' | 'interaction' }>;

export type HelpersProps = {
  helpers: HelperItem[];
  /** 'full', the expanded view, also shows every reading open. */
  precision?: Precision;
  /** Reads a helper at another value of x: next is the request to run in place of request (no at: the sample mean). */
  onAt?: (request: AtRequest, next: AtRequest) => void;
};

type WithCi = {
  estimate: number;
  se: number;
  ci: [number, number];
  hc3?: { se: number; ci: [number, number] };
};

// More readings than this wait behind a closed disclosure, so the table keeps its rows.
const INLINE = 2;

/** The request read at x; undefined goes back to the sample mean. */
function readAt(request: AtRequest, at: number | undefined): AtRequest {
  if (request.kind === 'quadratic') return { kind: 'quadratic', term: request.term, square: request.square, ...(at !== undefined && { at }) };
  return { kind: 'interaction', term: request.term, by: request.by, interaction: request.interaction, ...(at !== undefined && { at: [at] }) };
}

export function Helpers({ helpers, precision, onAt }: HelpersProps) {
  const f = formats(precision);
  const lead = (x: WithCi, unit = '') => `${f.value(x.estimate)}${unit}`;
  // "SE 1.480; CI 22.12 to 27.95", with the HC3 interval when the small-sample rule applies (rule 10).
  const spread = (x: WithCi, unit = '') =>
    `SE ${f.value(x.se)}${unit}; CI ${f.value(x.ci[0])}${unit} to ${f.value(x.ci[1])}${unit}` +
    (x.hc3 ? `; HC3 CI ${f.value(x.hc3.ci[0])}${unit} to ${f.value(x.hc3.ci[1])}${unit}` : '');
  const quiet = (text: string) => <span className="muted"> ({text})</span>;
  const readings: { key: string; line: ReactNode }[] = [];
  for (const { request, view } of helpers) {
    if (view.state !== 'shown') continue;
    const key = JSON.stringify(request);
    if (view.kind === 'quadratic' && request.kind === 'quadratic') {
      readings.push(
        {
          key: `${key}:turn`,
          line: (
            <>
              Turning point of {request.term}: {lead(view.turningPoint)}, {formatPercent(view.sharePast)} of rows past it{quiet(spread(view.turningPoint))}
            </>
          ),
        },
        {
          key,
          line: (
            <>
              Effect of one more {request.term} at {request.term} = {f.value(view.at)}
              {request.at === undefined && ' (its mean)'}: {lead(view.marginal)}
              {quiet(spread(view.marginal))}
              {onAt && <AtField request={request} x={request.term} onAt={onAt} />}
              <Teach>
                With a square, the effect of {request.term} changes with {request.term}: it is β<sub>{request.term}</sub> + 2β<sub>{request.square}</sub> ×{' '}
                {request.term}. Past the turning point the effect changes sign.
              </Teach>
            </>
          ),
        },
      );
    }
    if (view.kind === 'logs' && request.kind === 'logs') {
      const teach = (
        <Teach>
          {view.form === 'log-level'
            ? `With a logged outcome, 100 × β is close to the percent change for one more ${request.term}; the exact change is 100(e^β − 1), which matters once β is large.`
            : view.form === 'log-log'
              ? `With both logged, a 1% change in ${request.term} goes with a β% change in the outcome.`
              : `With only ${request.term} logged, a 1% change in it goes with a change of β/100 in the outcome, in the outcome's units.`}
        </Teach>
      );
      const exact = view.exact ? `; exactly ${lead(view.exact, '%')}: ${spread(view.exact, '%')}` : '';
      readings.push({
        key,
        line:
          view.form === 'log-level' ? (
            <>
              One more {request.term}: {lead(view.effect, '%')} in the outcome{quiet(spread(view.effect, '%') + exact)}
              {teach}
            </>
          ) : view.form === 'log-log' ? (
            <>
              Elasticity of the outcome to {request.term}: {lead(view.effect)}
              {quiet(spread(view.effect))}
              {teach}
            </>
          ) : (
            <>
              1% more {request.term}: the outcome changes by {lead(view.effect)}
              {quiet(spread(view.effect))}
              {teach}
            </>
          ),
      });
    }
    if (view.kind === 'interaction' && request.kind === 'interaction')
      view.effects.forEach((e, i) => {
        const last = i === view.effects.length - 1;
        readings.push({
          key: `${key}:${String(e.at)}`,
          line: (
            <>
              Effect of one more {request.term} at {request.by} = {f.value(e.at)}
              {request.at === undefined && ' (its mean)'}: {lead(e)}
              {quiet(spread(e))}
              {last && onAt && <AtField request={request} x={request.by} onAt={onAt} />}
              {last && (
                <Teach>
                  With an interaction, the effect of {request.term} depends on {request.by}: it is β<sub>{request.term}</sub> + β<sub>{request.interaction}</sub> ×{' '}
                  {request.by}.
                </Teach>
              )}
            </>
          ),
        });
      });
  }
  if (readings.length === 0) return null;
  const list = (
    <ul className="readings">
      {readings.map((r) => (
        <li key={r.key}>{r.line}</li>
      ))}
    </ul>
  );
  if (readings.length <= INLINE || precision === 'full') return list;
  return (
    <Collapsible.Root className="readings-fold">
      <Collapsible.Trigger className="readings-toggle panel-fold">
        Readings · {readings.length}
        <Icon name="chevd" small />
      </Collapsible.Trigger>
      <Collapsible.Panel className="panel-body">{list}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** The value of x to read the effect at; empty is its sample mean (5.5). */
function AtField({ request, x, onAt }: { request: AtRequest; x: string; onAt: NonNullable<HelpersProps['onAt']> }) {
  const start = request.kind === 'quadratic' ? request.at : request.at?.[0];
  const [text, setText] = useState(start === undefined ? '' : String(start));
  // The text last read, so leaving the field after Enter asks nothing more.
  const [read, setRead] = useState(text.trim());
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const trimmed = text.trim();
    if (trimmed === read) return;
    const at = trimmed === '' ? undefined : Number(trimmed);
    if (at !== undefined && !Number.isFinite(at)) {
      setError('Give a number');
      return;
    }
    setRead(trimmed);
    onAt(request, readAt(request, at));
  };
  return (
    <TextField
      className="helper-at"
      label={`Read at ${x}`}
      aria-label={`Read at ${x}: empty is its sample mean, Enter reads it`}
      inputMode="decimal"
      placeholder="mean"
      value={text}
      error={error}
      onChange={(e) => {
        setText(e.target.value);
        setError(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') submit();
      }}
      onBlur={submit}
    />
  );
}
