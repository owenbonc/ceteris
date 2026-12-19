// Check's plots from the engine's diagnose result (5.6): one series each, drawn in the chart mark on white, with a text
// alternative. The points and any level line come from the engine; this module only maps them onto the plot's scale.
import { useId } from 'react';
import { formatValue } from '../../../ui/format';

const W = 640;
const H = 260;
const PAD = { left: 56, right: 16, top: 12, bottom: 44 };
// shortcut: a tick label's width is estimated at 0.6 em of the 11-unit tick text per character, past the y-axis title's
// 22 units, rather than measured; measure it if a font change ever makes a label overflow.
const roomFor = (label: string) => 22 + label.length * 6.6 + 6;
// shortcut: past this many points every k-th is drawn, so a 100,000-row model stays responsive; upgrade to canvas if a
// thinned plot ever hides a pattern that matters.
const MOST = 4000;

type Line = { kind: 'zero' } | { kind: 'diagonal' } | { kind: 'level'; at: number; label: string };

/** The finite values' smallest and largest, or null when there are none. */
function range(values: number[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values)
    if (Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  return Number.isFinite(lo) ? [lo, hi] : null;
}

function extent(values: number[], extra: number[] = []): [number, number] {
  const found = range([...values, ...extra]);
  if (!found) return [0, 1];
  const [lo, hi] = found;
  const pad = hi > lo ? (hi - lo) * 0.05 : 1;
  return [lo - pad, hi + pad];
}

/**
 * A scatter of y against x. lines: a dashed zero line, the 45-degree line (Q-Q) or a labelled level (Cook's cut-off);
 * marked: indices drawn as open rings with a label beside them. ticks: each axis' smallest and largest value as labels,
 * with 0 between them on the y axis, only for a plot whose scale reveals nothing rule 5 hides.
 */
export function Scatter({
  label,
  x,
  y,
  xLabel,
  yLabel,
  lines = [],
  marked = [],
  ticks = false,
}: {
  label: string;
  x: number[];
  y: number[];
  xLabel: string;
  yLabel: string;
  lines?: Line[];
  marked?: { index: number; label: string }[];
  ticks?: boolean;
}) {
  const levels = lines.flatMap((l) => (l.kind === 'level' ? [l.at] : l.kind === 'zero' ? [0] : []));
  const [x0, x1] = extent(x);
  const [y0, y1] = extent(y, levels);
  const sy = (v: number) => H - PAD.bottom - ((v - y0) / (y1 - y0)) * (H - PAD.top - PAD.bottom);
  const yTicks = ticks ? yTicksOf(y, sy).map((v) => ({ v, label: formatValue(v) })) : [];
  const left = Math.max(PAD.left, ...yTicks.map((t) => roomFor(t.label)));
  const sx = (v: number) => left + ((v - x0) / (x1 - x0)) * (W - left - PAD.right);
  const step = Math.max(1, Math.ceil(x.length / MOST));
  const dots: string[] = [];
  for (let i = 0; i < x.length; i += step) {
    const xi = x[i];
    const yi = y[i];
    if (xi !== undefined && yi !== undefined && Number.isFinite(xi) && Number.isFinite(yi)) dots.push(`M${sx(xi).toFixed(1)} ${sy(yi).toFixed(1)}h0`);
  }
  return (
    <svg className="plot" viewBox={`0 0 ${String(W)} ${String(H)}`} role="img" aria-label={label}>
      <line className="plot-axis" x1={left} y1={PAD.top} x2={left} y2={H - PAD.bottom} />
      <line className="plot-axis" x1={left} y1={H - PAD.bottom} x2={W - PAD.right} y2={H - PAD.bottom} />
      {lines.map((line, i) => {
        if (line.kind === 'diagonal') {
          const lo = Math.max(x0, y0);
          const hi = Math.min(x1, y1);
          return <line key={i} className="plot-guide" x1={sx(lo)} y1={sy(lo)} x2={sx(hi)} y2={sy(hi)} />;
        }
        const at = line.kind === 'zero' ? 0 : line.at;
        return (
          <g key={i}>
            <line className="plot-guide" x1={left} y1={sy(at)} x2={W - PAD.right} y2={sy(at)} />
            {line.kind === 'level' && (
              <text className="plot-note" x={W - PAD.right} y={sy(at) - 5} textAnchor="end">
                {line.label}
              </text>
            )}
          </g>
        );
      })}
      <path className="plot-dots" d={dots.join('')} />
      {ticks && <Ticks x={x} y={yTicks} left={left} sx={sx} sy={sy} />}
      {marked.map(({ index, label: text }) => {
        const xi = x[index];
        const yi = y[index];
        if (xi === undefined || yi === undefined) return null;
        return (
          <g key={index}>
            <circle className="plot-ring" cx={sx(xi)} cy={sy(yi)} r={5} />
            <text className="plot-note" x={sx(xi)} y={sy(yi) - 9} textAnchor="middle">
              {text}
            </text>
          </g>
        );
      })}
      <text className="plot-label" x={(left + W - PAD.right) / 2} y={H - 8} textAnchor="middle">
        {xLabel}
      </text>
      <text className="plot-label" transform={`translate(14 ${String((PAD.top + H - PAD.bottom) / 2)}) rotate(-90)`} textAnchor="middle">
        {yLabel}
      </text>
    </svg>
  );
}

// Closer than this to an end, a 0 tick would print over that end's value.
const CLEAR = 14;

/** The y axis' ticks: its smallest and largest value, and 0 between them when it lies clear of both. */
function yTicksOf(y: number[], sy: (v: number) => number): number[] {
  const ys = range(y);
  if (!ys) return [];
  const found = [...new Set(ys)];
  if (ys[0] < 0 && ys[1] > 0 && found.every((v) => Math.abs(sy(v) - sy(0)) > CLEAR)) found.push(0);
  return found;
}

function Ticks({ x, y, left, sx, sy }: { x: number[]; y: { v: number; label: string }[]; left: number; sx: (v: number) => number; sy: (v: number) => number }) {
  const xs = range(x);
  return (
    <g className="plot-ticks">
      <g className="plot-ticks-y">
        {y.map(({ v, label }) => (
          <text key={v} x={left - 6} y={sy(v) + 4} textAnchor="end">
            {label}
          </text>
        ))}
      </g>
      {xs &&
        [...new Set(xs)].map((v, i) => (
          <text key={v} x={sx(v)} y={H - PAD.bottom + 16} textAnchor={i === 0 ? 'start' : 'end'}>
            {formatValue(v)}
          </text>
        ))}
    </g>
  );
}

/** A bar for a VIF in a table row, on a scale shared by the column. */
export function Bar({ value, max }: { value: number; max: number }) {
  const id = useId();
  const width = Math.max(2, Math.min(1, value / max) * 100);
  return (
    <svg className="bar" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="1">
          <stop offset="0" stopColor="var(--blue)" />
          <stop offset="1" stopColor="var(--lav)" />
        </linearGradient>
      </defs>
      <rect className="bar-mark" x="0.5" y="1" width={width - 1} height="8" rx="4" fill={`url(#${id})`} />
    </svg>
  );
}
