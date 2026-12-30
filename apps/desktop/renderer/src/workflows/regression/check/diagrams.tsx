// The reasoning cards' diagrams (section 10): small SVG pictures in the design system's colours, each with a text
// alternative. Each is drawn at one unit to one pixel, 340 wide, so its labels keep the type scale in the narrowest
// panel (Detailed at 1280); a name past 14 characters is cut with an ellipsis and shows in full in its tooltip. The
// points are a fixed illustration, never the user's data.
import { useId, type ReactNode } from 'react';
import { cx } from '../../../ui/buttons';

export type Sign = '+' | '-' | '?';
const SIGN: Record<Sign, string> = { '+': '+', '-': '−', '?': '?' };
const SIGN_WORD: Record<Sign, string> = { '+': 'raises', '-': 'lowers', '?': 'has an unknown effect on' };

const W = 340;
const LONGEST = 14;
export const short = (name: string, longest = LONGEST) => (name.length > longest ? `${name.slice(0, longest - 1)}…` : name);

// A fixed scatter in the unit square, from a small linear congruential generator, so every render draws the same picture.
// Kept to three decimals, so no long run of digits in the drawing can read as a number the page holds back.
const CLOUD = (() => {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return Array.from({ length: 46 }, () => {
    const x = next();
    return [round(x), round(0.15 + 0.65 * x + (next() - 0.5) * 0.32)] as const;
  });
})();
const px = (v: number) => Math.round(v * 10) / 10;

/** Each diagram says it is an illustration, so it is never read as the user's data (Owen, December 14). */
function Frame({ height, label, children }: { height: number; label: string; children: ReactNode }) {
  return (
    <figure className="dg-figure">
      <svg className="dg" width={W} height={height} viewBox={`0 0 ${String(W)} ${String(height)}`} role="img" aria-label={label}>
        {children}
      </svg>
      <figcaption className="dg-figcaption small muted">Illustration, not your data</figcaption>
    </figure>
  );
}

function Arrowhead({ id }: { id: string }) {
  return (
    <defs>
      <marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0 0L10 5L0 10z" className="dg-head" />
      </marker>
    </defs>
  );
}

/** A label that keeps its full name in a tooltip when it had to be cut. */
function Name({ name, suffix = '', longest = LONGEST }: { name: string; suffix?: string; longest?: number }) {
  return (
    <>
      {name.length > longest && <title>{name}</title>}
      {short(name, longest) + suffix}
    </>
  );
}

function Node({ x, y, w = 120, children, sub, lit = false, dashed = false }: { x: number; y: number; w?: number; children: ReactNode; sub?: string; lit?: boolean; dashed?: boolean }) {
  const h = sub ? 46 : 34;
  return (
    <g>
      <rect className={cx('dg-node', lit && 'dg-lit', dashed && 'dg-dashed')} x={x - w / 2} y={y - h / 2} width={w} height={h} rx={10} />
      <text className="dg-text" x={x} y={sub ? y - 3 : y + 5} textAnchor="middle">
        {children}
      </text>
      {sub && (
        <text className="dg-sub" x={x} y={y + 14} textAnchor="middle">
          {sub}
        </text>
      )}
    </g>
  );
}

function Badge({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return (
    <g>
      <circle className="dg-badge" cx={x} cy={y} r={11} />
      <text className="dg-text" x={x} y={y + 5} textAnchor="middle">
        {children}
      </text>
    </g>
  );
}

/** Three nodes in a triangle: one on top pointing to the variable of interest and the outcome, joined below by the effect. */
function Triangle({ head, top, focus, outcome, below }: { head: string; top: ReactNode; focus: string; outcome: string; below: string }) {
  return (
    <>
      <Arrowhead id={head} />
      <line className="dg-edge dg-dashed" x1={124} y1={150} x2={214} y2={150} markerEnd={`url(#${head})`} />
      <text className="dg-sub" x={170} y={188} textAnchor="middle">
        {below}
      </text>
      {top}
      <Node x={62} y={150}>
        <Name name={focus} />
      </Node>
      <Node x={278} y={150}>
        <Name name={outcome} />
      </Node>
    </>
  );
}

/** Selection (MLR.2): cutting the sample on x keeps the slope; cutting it on y flattens it. */
export function SelectionDiagram() {
  const panel = (ox: number, cut: 'x' | 'y') => {
    const X = (v: number) => ox + 14 + v * 146;
    const Y = (v: number) => 150 - v * 140;
    const kept = (x: number, y: number) => (cut === 'x' ? x >= 0.4 : y <= 0.55);
    return (
      <g>
        <line className="plot-axis" x1={ox + 14} y1={8} x2={ox + 14} y2={150} />
        <line className="plot-axis" x1={ox + 14} y1={150} x2={ox + 162} y2={150} />
        {CLOUD.map(([x, y], i) => (
          <circle key={i} className={kept(x, y) ? 'dg-dot' : 'dg-dot dg-dropped'} cx={px(X(x))} cy={px(Y(y))} r={2.5} />
        ))}
        {cut === 'x' ? <line className="dg-cut" x1={X(0.4)} y1={8} x2={X(0.4)} y2={150} /> : <line className="dg-cut" x1={ox + 14} y1={Y(0.55)} x2={ox + 162} y2={Y(0.55)} />}
        <line className="plot-guide" x1={X(0)} y1={Y(0.15)} x2={X(1)} y2={Y(0.8)} />
        {cut === 'x' ? <line className="dg-fit" x1={X(0.4)} y1={Y(0.41)} x2={X(1)} y2={Y(0.8)} /> : <line className="dg-fit" x1={X(0)} y1={Y(0.12)} x2={X(1)} y2={Y(0.5)} />}
        <text className="plot-label" x={ox + 88} y={166} textAnchor="middle">
          x
        </text>
        <text className="plot-label" x={ox} y={80}>
          y
        </text>
        <text className="dg-caption" x={ox + 88} y={188} textAnchor="middle">
          {cut === 'x' ? 'Cut on x: same slope' : 'Cut on y: slope too flat'}
        </text>
      </g>
    );
  };
  return (
    <Frame
      height={218}
      label="Two scatter plots of y against x. Left: rows with low x are cut away, and the line through the rest keeps the true slope. Right: rows with high y are cut away, and the line through the rest is flatter than the true one."
    >
      {panel(0, 'x')}
      {panel(176, 'y')}
      <line className="plot-guide" x1={40} y1={208} x2={62} y2={208} />
      <text className="dg-sub" x={68} y={212}>
        true line
      </text>
      <line className="dg-fit" x1={140} y1={208} x2={162} y2={208} />
      <text className="dg-sub" x={168} y={212}>
        line through the rows kept
      </text>
    </Frame>
  );
}

/** Omitted variables (MLR.4): the candidate pointing to both the variable of interest and the outcome, with the guessed signs. */
export function OmittedDiagram({ candidate, focus, outcome, effect, moves }: { candidate: string; focus: string; outcome: string; effect: Sign; moves: Sign }) {
  const head = useId();
  return (
    <Frame
      height={196}
      label={`${candidate}, left out of the model, points to ${focus} and to ${outcome}. Guessed: ${candidate} ${SIGN_WORD[effect]} ${outcome}, and moves ${moves === '+' ? 'together with' : moves === '-' ? 'opposite to' : 'in an unknown direction with'} ${focus}. The effect you want runs from ${focus} to ${outcome}.`}
    >
      <line className="dg-edge" x1={140} y1={42} x2={76} y2={131} markerEnd={`url(#${head})`} />
      <line className="dg-edge" x1={200} y1={42} x2={264} y2={131} markerEnd={`url(#${head})`} />
      <Triangle
        head={head}
        focus={focus}
        outcome={outcome}
        below="the effect you want"
        top={
          <Node x={170} y={24} w={196} lit>
            <Name name={candidate} suffix=" (omitted)" />
          </Node>
        }
      />
      <Badge x={94} y={82}>
        {SIGN[moves]}
      </Badge>
      <Badge x={246} y={82}>
        {SIGN[effect]}
      </Badge>
    </Frame>
  );
}

/** Measurement error (MLR.4): classical noise in x spreads the points sideways and flattens the line through them. */
export function MeasurementDiagram({ focus, outcome }: { focus: string; outcome: string }) {
  // The cloud takes the left of the plot so the two lines' labels sit clear of it at the right.
  const X = (v: number) => 36 + v * 186;
  const Y = (v: number) => 160 - v * 148;
  return (
    <Frame height={196} label={`A scatter of ${outcome} against ${focus} as recorded. The dashed true relationship is steep; the solid line you estimate through the noisy points is flatter.`}>
      <line className="plot-axis" x1={36} y1={8} x2={36} y2={160} />
      <line className="plot-axis" x1={36} y1={160} x2={334} y2={160} />
      {CLOUD.map(([x, y], i) => (
        <circle key={i} className="dg-dot" cx={px(X(Math.min(1, Math.max(0, x + ((i % 5) - 2) * 0.09))))} cy={px(Y(y))} r={2.5} />
      ))}
      <line className="plot-guide" x1={X(0)} y1={Y(0.05)} x2={X(1)} y2={Y(0.92)} />
      <line className="dg-fit" x1={X(0)} y1={Y(0.25)} x2={X(1)} y2={Y(0.72)} />
      <text className="dg-sub" x={334} y={Y(0.92) + 4} textAnchor="end">
        true relationship
      </text>
      <text className="dg-sub dg-strong" x={334} y={Y(0.72) + 4} textAnchor="end">
        what you estimate
      </text>
      <text className="plot-label" x={185} y={180} textAnchor="middle">
        <Name name={focus} suffix=" as recorded, with noise" />
      </text>
      <text className="plot-label" transform="translate(14 84) rotate(-90)" textAnchor="middle">
        <Name name={outcome} />
      </text>
    </Frame>
  );
}

/** Proxy variables (MLR.4): the proxy stands in for the omitted variable; the two conditions sit numbered on their arrows. */
export function ProxyDiagram({ missing, proxy, focus, outcome }: { missing: string; proxy: string | null; focus: string; outcome: string }) {
  const head = useId();
  return (
    <Frame
      height={222}
      label={`${missing}, left out of the model, points to ${focus}, to ${outcome} and to ${proxy ?? 'a proxy'}, which stands in for it. Condition 1, on the arrow from the proxy to ${outcome}: the proxy has no effect of its own. Condition 2, on the arrow from ${missing} to ${focus}: given the proxy, the other regressors don't predict ${missing}.`}
    >
      <Arrowhead id={head} />
      <line className="dg-edge" x1={186} y1={28} x2={216} y2={28} markerEnd={`url(#${head})`} />
      <line className="dg-edge" x1={140} y1={46} x2={262} y2={161} markerEnd={`url(#${head})`} />
      <line className="dg-edge dg-dotted" x1={90} y1={46} x2={68} y2={161} markerEnd={`url(#${head})`} />
      <line className="dg-edge dg-dotted" x1={278} y1={52} x2={278} y2={161} markerEnd={`url(#${head})`} />
      <line className="dg-edge dg-dashed" x1={124} y1={180} x2={214} y2={180} markerEnd={`url(#${head})`} />
      <text className="dg-sub" x={170} y={216} textAnchor="middle">
        the effect you want
      </text>
      <Node x={110} y={28} w={150} lit>
        <Name name={missing} suffix=" (omitted)" />
      </Node>
      {proxy === null ? (
        <Node x={278} y={28} sub="none chosen">
          proxy
        </Node>
      ) : (
        <Node x={278} y={28} sub="proxy">
          <Name name={proxy} />
        </Node>
      )}
      <Node x={62} y={180}>
        <Name name={focus} />
      </Node>
      <Node x={278} y={180}>
        <Name name={outcome} />
      </Node>
      <Badge x={79} y={104}>
        2
      </Badge>
      <Badge x={278} y={106}>
        1
      </Badge>
    </Frame>
  );
}

/** Bad controls (MLR.4): a channel between the variable of interest and the outcome. */
export function BadControlDiagram({ focus, outcome, control }: { focus: string; outcome: string; control: string }) {
  const head = useId();
  return (
    <Frame
      height={196}
      label={`${focus} points to ${control}, which points to ${outcome}: ${control} is a channel. A dashed arrow from ${focus} to ${outcome} is the rest of the effect. Controlling for ${control} switches the channel off.`}
    >
      <line className="dg-edge" x1={76} y1={131} x2={136} y2={53} markerEnd={`url(#${head})`} />
      <line className="dg-edge" x1={204} y1={53} x2={264} y2={131} markerEnd={`url(#${head})`} />
      <Triangle
        head={head}
        focus={focus}
        outcome={outcome}
        below="the rest of the effect"
        top={
          <Node x={170} y={28} w={170} sub="a channel (mediator)">
            <Name name={control} />
          </Node>
        }
      />
    </Frame>
  );
}

// Three nodes side by side leave each name fewer letters than the other diagrams' two.
const NARROW = 11;
const MOST_DRAWN = 3;

/** Exclusion (2SLS.4): the instruments move the regressor, which moves the outcome; the two arrows that must not exist are dashed and crossed. */
export function InstrumentDiagram({ instruments, endogenous, outcome }: { instruments: string[]; endogenous: string; outcome: string }) {
  const head = useId();
  const drawn = instruments.length > MOST_DRAWN ? instruments.slice(0, MOST_DRAWN - 1) : instruments;
  const rows = [...drawn, ...(drawn.length < instruments.length ? [null] : [])];
  const top = 100;
  const last = top + (rows.length - 1) * 42;
  const mid = (top + last) / 2;
  const arrow = `url(#${head})`;
  return (
    <Frame
      height={last + 96}
      label={`${instruments.join(', ')} ${instruments.length === 1 ? 'points' : 'point'} to ${endogenous}, which points to ${outcome}. What the model leaves out points to ${endogenous} and to ${outcome}. Two dashed, crossed arrows must not exist: from an instrument straight to ${outcome}, and from what the model leaves out to an instrument.`}
    >
      <Arrowhead id={head} />
      <path className="dg-edge dg-dashed dg-open" d={`M130 24C80 24 53 40 53 ${String(top - 19)}`} markerEnd={arrow} />
      <path className="dg-edge dg-dashed dg-open" d={`M53 ${String(last + 17)}C53 ${String(last + 72)} 290 ${String(last + 72)} 290 ${String(mid + 20)}`} markerEnd={arrow} />
      <line className="dg-edge" x1={204} y1={42} x2={180} y2={mid - 20} markerEnd={arrow} />
      <line className="dg-edge" x1={256} y1={42} x2={282} y2={mid - 20} markerEnd={arrow} />
      {rows.map((_, i) => (
        <line key={i} className="dg-edge" x1={102} y1={top + i * 42} x2={127} y2={mid} markerEnd={arrow} />
      ))}
      <line className="dg-edge" x1={218} y1={mid} x2={242} y2={mid} markerEnd={arrow} />
      <Node x={228} y={24} w={196} dashed>
        what the model leaves out
      </Node>
      {rows.map((name, i) => (
        <Node key={name ?? ''} x={53} y={top + i * 42} w={98}>
          {name === null ? `${String(instruments.length - drawn.length)} more` : <Name name={name} longest={NARROW} />}
        </Node>
      ))}
      <Node x={173} y={mid} w={90} lit>
        <Name name={endogenous} longest={NARROW} />
      </Node>
      <Node x={290} y={mid} w={94}>
        <Name name={outcome} longest={NARROW} />
      </Node>
      <Badge x={72} y={44}>
        ×
      </Badge>
      <Badge x={150} y={last + 57}>
        ×
      </Badge>
      <text className="dg-sub" x={168} y={last + 82}>
        must not exist
      </text>
    </Frame>
  );
}
