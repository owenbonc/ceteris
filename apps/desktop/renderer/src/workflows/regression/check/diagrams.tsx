// The reasoning cards' diagrams (section 10): small SVG pictures in the design system's colours, each with a text
// alternative. The points are a fixed illustration, never the user's data.
import { useId, type ReactNode } from 'react';

export type Sign = '+' | '-' | '?';
const SIGN: Record<Sign, string> = { '+': '+', '-': '−', '?': '?' };
const SIGN_WORD: Record<Sign, string> = { '+': 'raises', '-': 'lowers', '?': 'has an unknown effect on' };

// A fixed scatter in the unit square, from a small linear congruential generator, so every render draws the same picture.
const CLOUD = (() => {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 46 }, () => {
    const x = next();
    return [x, 0.15 + 0.65 * x + (next() - 0.5) * 0.32] as const;
  });
})();

function Arrowhead({ id }: { id: string }) {
  return (
    <defs>
      <marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0 0L10 5L0 10z" className="dg-head" />
      </marker>
    </defs>
  );
}

function Node({ x, y, w = 120, children, sub, lit = false }: { x: number; y: number; w?: number; children: ReactNode; sub?: string; lit?: boolean }) {
  const h = sub ? 46 : 34;
  return (
    <g>
      <rect className={lit ? 'dg-node dg-lit' : 'dg-node'} x={x - w / 2} y={y - h / 2} width={w} height={h} rx={10} />
      <text className="dg-text" x={x} y={sub ? y - 3 : y + 5} textAnchor="middle">
        {children}
      </text>
      {sub && (
        <text className="dg-sub" x={x} y={y + 13} textAnchor="middle">
          {sub}
        </text>
      )}
    </g>
  );
}

function Badge({ x, y, sign }: { x: number; y: number; sign: Sign }) {
  return (
    <g>
      <circle className="dg-badge" cx={x} cy={y} r={11} />
      <text className="dg-text" x={x} y={y + 5} textAnchor="middle">
        {SIGN[sign]}
      </text>
    </g>
  );
}

/** Selection (MLR.2): cutting the sample on x keeps the slope; cutting it on y flattens it. */
export function SelectionDiagram() {
  const panel = (ox: number, cut: 'x' | 'y') => {
    const X = (v: number) => ox + 24 + v * 256;
    const Y = (v: number) => 186 - v * 170;
    const kept = (x: number, y: number) => (cut === 'x' ? x >= 0.4 : y <= 0.55);
    return (
      <g>
        <line className="plot-axis" x1={ox + 24} y1={10} x2={ox + 24} y2={186} />
        <line className="plot-axis" x1={ox + 24} y1={186} x2={ox + 290} y2={186} />
        {CLOUD.map(([x, y], i) => (
          <circle key={i} className={kept(x, y) ? 'dg-dot' : 'dg-dot dg-dropped'} cx={X(x)} cy={Y(y)} r={3} />
        ))}
        {cut === 'x' ? <line className="dg-cut" x1={X(0.4)} y1={10} x2={X(0.4)} y2={186} /> : <line className="dg-cut" x1={ox + 24} y1={Y(0.55)} x2={ox + 290} y2={Y(0.55)} />}
        <line className="plot-guide" x1={X(0)} y1={Y(0.15)} x2={X(1)} y2={Y(0.8)} />
        {cut === 'x' ? <line className="dg-fit" x1={X(0.4)} y1={Y(0.41)} x2={X(1)} y2={Y(0.8)} /> : <line className="dg-fit" x1={X(0)} y1={Y(0.12)} x2={X(1)} y2={Y(0.5)} />}
        <text className="plot-label" x={ox + 157} y={204} textAnchor="middle">
          x
        </text>
        <text className="plot-label" x={ox + 8} y={100}>
          y
        </text>
        <text className="dg-caption" x={ox + 157} y={226} textAnchor="middle">
          {cut === 'x' ? 'Cut on x: same slope' : 'Cut on y: slope too flat'}
        </text>
      </g>
    );
  };
  return (
    <svg
      className="dg"
      viewBox="0 0 620 234"
      role="img"
      aria-label="Two scatter plots of y against x. Left: rows with low x are cut away, and the line through the rest keeps the true slope. Right: rows with high y are cut away, and the line through the rest is flatter than the true one."
    >
      {panel(0, 'x')}
      {panel(320, 'y')}
    </svg>
  );
}

/** Omitted variables (MLR.4): the candidate pointing to both the variable of interest and the outcome, with the guessed signs. */
export function OmittedDiagram({ candidate, focus, outcome, effect, moves }: { candidate: string; focus: string; outcome: string; effect: Sign; moves: Sign }) {
  const head = useId();
  return (
    <svg
      className="dg"
      viewBox="0 0 440 200"
      role="img"
      aria-label={`${candidate}, left out of the model, points to ${focus} and to ${outcome}. Guessed: ${candidate} ${SIGN_WORD[effect]} ${outcome}, and moves ${moves === '+' ? 'together with' : moves === '-' ? 'opposite to' : 'in an unknown direction with'} ${focus}. The effect you want runs from ${focus} to ${outcome}.`}
    >
      <Arrowhead id={head} />
      <line className="dg-edge" x1={190} y1={52} x2={90} y2={146} markerEnd={`url(#${head})`} />
      <line className="dg-edge" x1={250} y1={52} x2={350} y2={146} markerEnd={`url(#${head})`} />
      <line className="dg-edge dg-dashed" x1={152} y1={168} x2={286} y2={168} markerEnd={`url(#${head})`} />
      <text className="dg-sub" x={220} y={160} textAnchor="middle">
        the effect you want
      </text>
      <Node x={220} y={34} w={170} lit>
        {`${candidate} (omitted)`}
      </Node>
      <Node x={90} y={168}>{focus}</Node>
      <Node x={350} y={168}>{outcome}</Node>
      <Badge x={136} y={100} sign={moves} />
      <Badge x={304} y={100} sign={effect} />
    </svg>
  );
}

/** Measurement error (MLR.4): classical noise in x spreads the points sideways and flattens the line through them. */
export function MeasurementDiagram({ focus, outcome }: { focus: string; outcome: string }) {
  const X = (v: number) => 44 + v * 380;
  const Y = (v: number) => 176 - v * 160;
  return (
    <svg
      className="dg"
      viewBox="0 0 440 212"
      role="img"
      aria-label={`A scatter of ${outcome} against ${focus} as recorded. The dashed true relationship is steep; the solid line you estimate through the noisy points is flatter.`}
    >
      <line className="plot-axis" x1={44} y1={10} x2={44} y2={176} />
      <line className="plot-axis" x1={44} y1={176} x2={430} y2={176} />
      {CLOUD.map(([x, y], i) => (
        <circle key={i} className="dg-dot" cx={X(Math.min(1, Math.max(0, x + ((i % 5) - 2) * 0.09)))} cy={Y(y)} r={3} />
      ))}
      <line className="plot-guide" x1={X(0)} y1={Y(0.05)} x2={X(0.86)} y2={Y(0.92)} />
      <line className="dg-fit" x1={X(0)} y1={Y(0.25)} x2={X(0.86)} y2={Y(0.72)} />
      <text className="dg-sub" x={X(0.87)} y={Y(0.93)}>
        true relationship
      </text>
      <text className="dg-sub dg-strong" x={X(0.87)} y={Y(0.7)}>
        what you estimate
      </text>
      <text className="plot-label" x={237} y={204} textAnchor="middle">
        {`${focus} as recorded (true value plus noise)`}
      </text>
      <text className="plot-label" transform="translate(16 93) rotate(-90)" textAnchor="middle">
        {outcome}
      </text>
    </svg>
  );
}

/** Bad controls (MLR.4): a channel between the variable of interest and the outcome. */
export function BadControlDiagram({ focus, outcome, control }: { focus: string; outcome: string; control: string }) {
  const head = useId();
  return (
    <svg
      className="dg"
      viewBox="0 0 440 200"
      role="img"
      aria-label={`${focus} points to ${control}, which points to ${outcome}: ${control} is a channel. A dashed arrow from ${focus} to ${outcome} is the rest of the effect. Controlling for ${control} switches the channel off.`}
    >
      <Arrowhead id={head} />
      <line className="dg-edge" x1={100} y1={146} x2={190} y2={58} markerEnd={`url(#${head})`} />
      <line className="dg-edge" x1={250} y1={58} x2={340} y2={146} markerEnd={`url(#${head})`} />
      <line className="dg-edge dg-dashed" x1={152} y1={168} x2={286} y2={168} markerEnd={`url(#${head})`} />
      <text className="dg-sub" x={220} y={160} textAnchor="middle">
        the rest of the effect
      </text>
      <Node x={220} y={34} w={170} sub="a channel (mediator)">
        {control}
      </Node>
      <Node x={90} y={168}>{focus}</Node>
      <Node x={350} y={168}>{outcome}</Node>
    </svg>
  );
}
