// The interpretation helpers (5.5): log readings, a quadratic's marginal effect and turning point, an interaction's
// effect at a chosen value, each a row with its SE and interval. A withheld helper (it uses the variable of interest before the
// look) shows nothing, not a placeholder (rule 5).
import { Collapsible } from '@base-ui/react/collapsible';
import type { HelperRequest, HelperView, RunView } from '@ceteris/contracts';
import { useId, useState, type ReactNode } from 'react';
import { Teach } from '../../../ui/explain';
import { TextField } from '../../../ui/fields';
import { formatCount, formatPercent, formatValue } from '../../../ui/format';
import { Icon } from '../../../ui/icons';
import { isEnter } from '../../../ui/keys';
import { Name, Sentence } from '../../../ui/name';
import { Table, Td, Th } from '../../../ui/table';
import { listed } from './hypothesis';
import { atMeans } from './mde';
import { NoSeMark, describedBy, seCell, seIn } from './noSe';
import { formats, type Precision } from './ResultsTable';
import { Beta } from './tests';
import './shared.css';

/** asked: the value it was last asked to be read at, while that has no answer. */
export type HelperItem = { request: HelperRequest; view: HelperView; asked?: AtRequest };

/** The helpers with request asked at another value of x; answeredAt puts the answer in its place, unless another was asked since. */
export const askedAt = (helpers: HelperItem[], request: AtRequest, asked: AtRequest): HelperItem[] => helpers.map((h) => (h.request === request ? { ...h, asked } : h));
export const answeredAt = (helpers: HelperItem[], asked: AtRequest, view: HelperView): HelperItem[] => helpers.map((h) => (h.asked === asked ? { request: asked, view } : h));

/** A helper that reads at a value of x: a quadratic's marginal effect, or an interaction's effect at a value of its other variable. */
export type AtRequest = Extract<HelperRequest, { kind: 'quadratic' | 'interaction' }>;

export type HelpersProps = {
  helpers: HelperItem[];
  /** The run's SE type: beside an HC3 model its interval is HC3's already, and shows once (rule 10). */
  seType: RunView['seType'];
  /** The run's 0/1 regressors, as the engine found them (RunView.binary): each reads as its two groups compared, not one more of it. */
  binary: ReadonlySet<string>;
  /** The variable of interest as an extra gap, when the engine found it to be one (RunView.gap). */
  gap?: RunView['gap'];
  /** A term before its log (exper for lexper), which a 1 percent change is of; the term itself when it isn't a log. */
  level: (term: string) => string;
  /** Beyond 'display' (the expanded view, the exported report), every reading shows open. */
  precision?: Precision;
  /** Reads a helper at another value of x: next is the request to run in place of request (no at: the sample mean). */
  onAt?: (request: AtRequest, next: AtRequest) => void;
};

/** What a row shows of a reading, a turning point's being all a combination's holds but its t and p. */
type WithCi = Extract<HelperView, { state: 'shown'; kind: 'quadratic' }>['turningPoint'];

// More readings than this wait behind a closed disclosure, so the table keeps its rows.
const INLINE = 2;

/** The value a reading is taken at: a whole number as typed or as a dummy's 0 and 1, else in the card's value format. */
export const atText = (x: number, format = formatValue) => (Number.isInteger(x) ? formatCount(x) : format(x));

/** One step of x in a reading: one more of it, or for a 0/1 variable its two groups compared (5.7). */
export const stepOf = (x: string, binary: boolean) => (binary ? `${x} = 1 against ${x} = 0` : `one more ${x}`);

/** "between married = 1 and married = 0": the two groups a 0/1 variable's gap is between. */
export const gapBetween = (x: string) => `between ${x} = 1 and ${x} = 0`;

/** Whether a reading's effect is per 1% of the term's level: the term is logged, with or without the outcome (5.5). */
export const perPercent = (form: Extract<HelperView, { state: 'shown'; form: unknown }>['form']) => form === 'log-log' || form === 'level-log';

/** "per one more educ", or "for female = 1 against female = 0": what an effect in a reading is per (5.7). */
export const perStep = (x: string, binary: boolean) => `${binary ? 'for' : 'per'} ${stepOf(x, binary)}`;

/** The request read at x; undefined goes back to the sample mean. */
function readAt(request: AtRequest, at: number | undefined): AtRequest {
  if (request.kind === 'quadratic') return { kind: 'quadratic', term: request.term, square: request.square, ...(at !== undefined && { at }) };
  return { kind: 'interaction', term: request.term, by: request.by, interaction: request.interaction, ...(at !== undefined && { at: [at] }) };
}

/** A reading's row: its words, the figure with its SE and intervals or why there is none, and a field to read it elsewhere. */
type Reading = { key: string; name: ReactNode; x: WithCi; percent?: boolean; at?: ReactNode };

export function Helpers({ helpers, seType, binary, gap, level, precision = 'display', onAt }: HelpersProps) {
  const id = useId();
  const f = formats(precision);
  const readings: Reading[] = [];
  const teach: { key: string; text: ReactNode }[] = [];
  for (const { request, view } of helpers) {
    if (view.state !== 'shown') continue;
    const key = JSON.stringify(request);
    const step = stepOf(request.term, binary.has(request.term));
    const names = [request.term, level(request.term), ...('by' in request ? [request.by] : []), ...(view.kind === 'gap' ? [view.of, view.at] : [])];
    const say = (text: string) => <Sentence text={text} names={names} />;
    // A sentence may start with "One more", never with a capitalised variable name.
    const lead = step.replace(/^one more/, 'One more');
    // With the term logged, the engine reads a square's or an interaction's effect per 1% of it (5.5).
    const effectOf = view.kind !== 'gap' && view.kind !== 'logs' && perPercent(view.form) ? `1% more ${level(request.term)}` : step;
    if (view.kind === 'quadratic' && request.kind === 'quadratic') {
      readings.push(
        {
          key: `${key}:turn`,
          name: (
            <>
              {say(`Turning point of ${request.term}`)}
              {'sharePast' in view && <span className="muted"> · {formatPercent(view.sharePast)} of rows past it</span>}
            </>
          ),
          x: view.turningPoint,
        },
        {
          key,
          name: say(`Effect of ${effectOf} at ${request.term} = ${atText(view.at, f.value)}${request.at === undefined ? ' (its mean)' : ''}`),
          x: view.marginal,
          at: onAt && <AtField request={request} x={request.term} value={view.at} onAt={onAt} />,
        },
      );
      if (view.marginal.exact)
        readings.push({ key: `${key}:exact`, name: say(`${lead} at ${request.term} = ${atText(view.at, f.value)}${request.at === undefined ? ' (its mean)' : ''}: exact % change`), x: view.marginal.exact, percent: true });
      teach.push({
        key,
        text: (
          <>
            With a square, the effect of <Name>{request.term}</Name> changes with <Name>{request.term}</Name>: it is <Beta term={request.term} /> + 2
            <Beta term={request.square} /> × <Name>{request.term}</Name>.{'sharePast' in view && ' Past the turning point the effect changes sign.'}
          </>
        ),
      });
    }
    if (view.kind === 'average') {
      const at = atMeans(view.at, binary, f.value);
      const effect = gap?.term === request.term ? `Gap ${gapBetween(gap.of)}, at ${stepOf(gap.at, true)}` : `Effect of ${effectOf}`;
      const said = (text: string) => <Sentence text={text} names={[...names, ...Object.keys(view.at), ...(gap ? [gap.of, gap.at] : [])]} />;
      readings.push({ key, name: said(`${effect}, ${at}`), x: view.effect });
      if (view.effect.exact) readings.push({ key: `${key}:exact`, name: said(`${lead}, ${at}: exact % change`), x: view.effect.exact, percent: true });
      teach.push({
        key,
        text: said(
          `The effect of ${request.term} changes with ${listed(Object.keys(view.at))}, so it is read where each is at its average over the rows the model used. It is ${request.term}’s coefficient plus what every other term built from ${request.term} adds there, with a standard error of its own.`,
        ),
      });
    }
    if (view.kind === 'gap') {
      readings.push({ key, name: say(`Gap ${gapBetween(view.of)}, at ${stepOf(view.at, true)}`), x: view.effect });
      teach.push({
        key,
        text: say(
          `The coefficient of ${request.term} is how much the gap ${gapBetween(view.of)} differs between ${view.at}’s two groups, in the outcome’s own units: the difference between two percentage gaps is not one percentage.`,
        ),
      });
    }
    if (view.kind === 'logs' && request.kind === 'logs') {
      readings.push({
        key,
        name: say(
          view.form === 'log-level'
            ? `${lead}: % change in the outcome`
            : view.form === 'log-log'
              ? `Elasticity of the outcome to ${level(request.term)}`
              : `1% more ${level(request.term)}: change in the outcome`,
        ),
        x: view.effect,
        percent: view.form === 'log-level',
      });
      if (view.exact) readings.push({ key: `${key}:exact`, name: say(`${lead}: exact % change`), x: view.exact, percent: true });
      teach.push({
        key,
        text: say(
          view.form === 'log-level'
            ? `With a logged outcome, 100 × β is close to the percent change for ${step}; the exact change is 100(e^β − 1), which matters once β is large.`
            : view.form === 'log-log'
              ? `With both logged, a 1% change in ${level(request.term)} goes with a β% change in the outcome.`
              : `With only ${request.term} logged, a 1% change in ${level(request.term)} goes with a change of β/100 in the outcome, in the outcome's units.`,
        ),
      });
    }
    if (view.kind === 'interaction' && request.kind === 'interaction') {
      view.effects.forEach((e, i) => {
        readings.push({
          key: `${key}:${String(e.at)}`,
          name: say(`Effect of ${effectOf} at ${request.by} = ${atText(e.at, f.value)}${request.at === undefined ? ' (its mean)' : ''}`),
          x: e,
          // Read at one value, it can be read at another; a 0/1 variable is read at both of its values, with nothing to pick.
          at: view.effects.length === 1 && i === 0 && onAt && <AtField request={request} x={request.by} value={e.at} onAt={onAt} />,
        });
        if (e.exact)
          readings.push({ key: `${key}:${String(e.at)}:exact`, name: say(`${lead} at ${request.by} = ${atText(e.at, f.value)}${request.at === undefined ? ' (its mean)' : ''}: exact % change`), x: e.exact, percent: true });
      });
      teach.push({
        key,
        text: (
          <>
            With an interaction, the effect of <Name>{request.term}</Name> depends on <Name>{request.by}</Name>: it is <Beta term={request.term} /> +{' '}
            <Beta term={request.interaction} /> × <Name>{request.by}</Name>.
          </>
        ),
      });
    }
  }
  if (readings.length === 0) return null;
  const hc3Of = (x: Reading['x']) => ('estimate' in x ? x.hc3 : undefined);
  const hc3 = seType !== 'HC3' && readings.some((r) => hc3Of(r.x));
  const reasons = [...new Set(readings.flatMap(({ x }) => [x, hc3Of(x) ?? []].flat()).flatMap((x) => ('unavailable' in x ? [x.unavailable] : [])))];
  const whyOf = describedBy(id, reasons);
  const table = (
    <>
      <Table className="readings">
        <thead>
          <tr>
            <Th scope="col">Reading</Th>
            <Th scope="col" num>
              Estimate
            </Th>
            <Th scope="col" num>
              SE
            </Th>
            <Th scope="col" colSpan={2} num>
              [95% conf. interval]
            </Th>
            {hc3 && (
              <Th scope="col" colSpan={2} num>
                [95% conf. interval, HC3]
              </Th>
            )}
          </tr>
        </thead>
        <tbody>
          {readings.map((r) => {
            const n = r.percent ? f.percent : f.value;
            const small = hc3Of(r.x);
            return (
            <tr key={r.key}>
              <th scope="row">
                {r.name}
                {r.at}
              </th>
              <Td num aria-describedby={'estimate' in r.x ? undefined : whyOf(r.x)}>
                {'estimate' in r.x ? n(r.x.estimate) : <NoSeMark />}
              </Td>
              <Td num aria-describedby={'estimate' in r.x ? whyOf(seIn(r.x)) : undefined}>
                {'estimate' in r.x && seCell(seIn(r.x), n)}
              </Td>
              <Td num>{!('unavailable' in r.x) && n(r.x.ci[0])}</Td>
              <Td num>{!('unavailable' in r.x) && n(r.x.ci[1])}</Td>
              {hc3 &&
                (small && 'unavailable' in small ? (
                  <Td colSpan={2} num aria-describedby={whyOf(small)}>
                    <NoSeMark />
                  </Td>
                ) : (
                  <>
                    <Td num>{small && n(small.ci[0])}</Td>
                    <Td num>{small && n(small.ci[1])}</Td>
                  </>
                ))}
            </tr>
            );
          })}
        </tbody>
      </Table>
      {reasons.map((why, i) => (
        <p key={why} id={`${id}-${String(i)}`} className="small muted">
          {why}
        </p>
      ))}
      {teach.map((t) => (
        <Teach key={t.key}>{t.text}</Teach>
      ))}
    </>
  );
  if (readings.length <= INLINE || precision !== 'display') return table;
  return (
    <Collapsible.Root className="readings-fold">
      <Collapsible.Trigger className="readings-toggle panel-fold">
        Readings · {readings.length}
        <Icon name="chevd" small />
      </Collapsible.Trigger>
      <Collapsible.Panel className="panel-body">{table}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** The value of x to read the effect at, holding the value read now (its sample mean at first); empty is the mean (5.5). */
function AtField({ request, x, value, onAt }: { request: AtRequest; x: string; value: number; onAt: NonNullable<HelpersProps['onAt']> }) {
  const [text, setText] = useState(String(Number(value.toFixed(3))));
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
      label={`Value of ${x} to read the effect at`}
      aria-label={`Value of ${x} to read the effect at: empty is its sample mean, Enter reads it`}
      inputMode="decimal"
      value={text}
      error={error}
      onChange={(e) => {
        setText(e.target.value);
        setError(null);
      }}
      onKeyDown={(e) => {
        if (isEnter(e)) submit();
      }}
      onBlur={submit}
    />
  );
}
