// Summary's two charts, drawn from the engine's numbers (§10 chart rule): bars filled with the blue-to-lavender gradient
// and edged in chart mark, points in chart mark. Every mark says its numbers on hover; the cards beside them hold the tables.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { formatCount, formatTicks } from '../../ui/format';

/** A column's place on a chart: its minimum and maximum, from the engine's summary, and how its values read. */
export type Axis = { range: [number, number]; format: (x: number) => string };

const PAD = { right: 12, top: 10, bottom: 34 };
/** The plot's left edge: past the vertical axis's longest number, at the tick size's widest digit. */
const leftOf = (...ticks: string[]) => Math.max(44, 8 + 6.5 * Math.max(...ticks.map((tick) => tick.length)));

/** A histogram from the engine's bin edges and counts; one series, so no legend. */
export function Histogram({ column, format, edges, counts }: { column: string; format: Axis['format']; edges: number[]; counts: number[] }) {
  const gradient = useId();
  const [box, size] = useSize();
  const most = Math.max(1, ...counts);
  const lo = edges[0] ?? 0;
  const hi = edges.at(-1) ?? 1;
  const [startTick, endTick] = formatTicks([lo, hi], format);
  const left = leftOf(formatCount(most));
  const width = Math.max(0, size.width - left - PAD.right);
  const height = Math.max(0, size.height - PAD.top - PAD.bottom);
  const x = (v: number) => left + (hi === lo ? 0 : ((v - lo) / (hi - lo)) * width);
  const y = (n: number) => PAD.top + height - (n / most) * height;
  return (
    <div className="chart" ref={box}>
      {size.width > 0 && (
        <svg width={size.width} height={size.height} role="img" aria-label={`Histogram of ${column}: ${formatCount(counts.length)} bins from ${format(lo)} to ${format(hi)}`}>
          <defs>
            <linearGradient id={gradient} x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" stopColor="var(--blue)" />
              <stop offset="1" stopColor="var(--lav)" />
            </linearGradient>
          </defs>
          <line className="axis" x1={left} x2={left + width} y1={PAD.top + height} y2={PAD.top + height} />
          <line className="axis" x1={left} x2={left} y1={PAD.top} y2={PAD.top + height} />
          <text className="tick" x={left - 6} y={PAD.top + 4} textAnchor="end">
            {formatCount(most)}
          </text>
          <text className="tick" x={left - 6} y={PAD.top + height} textAnchor="end">
            0
          </text>
          {counts.map((n, i) => {
            const from = x(edges[i] ?? lo) + 1;
            const right = x(edges[i + 1] ?? hi) - 1;
            const top = y(n);
            const bottom = PAD.top + height;
            const r = Math.min(4, (right - from) / 2, bottom - top);
            return (
              <path
                key={i}
                className="bar"
                fill={`url(#${gradient})`}
                d={n === 0 ? '' : `M${String(from)},${String(bottom)}V${String(top + r)}Q${String(from)},${String(top)} ${String(from + r)},${String(top)}H${String(right - r)}Q${String(right)},${String(top)} ${String(right)},${String(top + r)}V${String(bottom)}Z`}
              >
                <title>{`${format(edges[i] ?? lo)} to ${format(edges[i + 1] ?? hi)}: ${formatCount(n)} rows`}</title>
              </path>
            );
          })}
          <text className="tick" x={left} y={PAD.top + height + 16} textAnchor="start">
            {startTick}
          </text>
          <text className="tick" x={left + width} y={PAD.top + height + 16} textAnchor="end">
            {endTick}
          </text>
          <text className="axis-title" x={left + width / 2} y={size.height - 4} textAnchor="middle">
            {column}
          </text>
        </svg>
      )}
    </div>
  );
}

/**
 * Every pair of values as a point, on a canvas so 100,000 points draw at once; the nearest point says its values on hover.
 */
export function Scatter({ x: xName, y: yName, xs, ys, xAxis: { range: [xlo, xhi], format: formatX }, yAxis: { range: [ylo, yhi], format: formatY } }: { x: string; y: string; xs: number[]; ys: number[]; xAxis: Axis; yAxis: Axis }) {
  const [box, size] = useSize();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ i: number; left: number; top: number } | null>(null);
  const [bottomTick, topTick] = formatTicks([ylo, yhi], formatY);
  const [startTick, endTick] = formatTicks([xlo, xhi], formatX);
  const left = leftOf(bottomTick, topTick);
  const width = Math.max(0, size.width - left - PAD.right);
  const height = Math.max(0, size.height - PAD.top - PAD.bottom);
  const px = (v: number) => left + (xhi === xlo ? width / 2 : ((v - xlo) / (xhi - xlo)) * width);
  const py = (v: number) => PAD.top + height - (yhi === ylo ? height / 2 : ((v - ylo) / (yhi - ylo)) * height);

  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext('2d');
    if (!node || !context || size.width === 0) return;
    const ratio = window.devicePixelRatio || 1;
    node.width = size.width * ratio;
    node.height = size.height * ratio;
    context.scale(ratio, ratio);
    context.clearRect(0, 0, size.width, size.height);
    const style = getComputedStyle(node);
    context.strokeStyle = style.getPropertyValue('--line-strong');
    context.beginPath();
    context.moveTo(left, PAD.top);
    context.lineTo(left, PAD.top + height);
    context.lineTo(left + width, PAD.top + height);
    context.stroke();
    context.fillStyle = style.getPropertyValue('--mark');
    context.globalAlpha = xs.length > 2000 ? 0.25 : 0.7;
    for (let i = 0; i < xs.length; i++) {
      context.beginPath();
      context.arc(px(xs[i] ?? 0), py(ys[i] ?? 0), 2.5, 0, Math.PI * 2);
      context.fill();
    }
    // Redrawn when the size or the points change; the scales follow from them.
  }, [size.width, size.height, left, xs, ys]);

  return (
    <div className="chart" ref={box}>
      <canvas
        ref={canvas}
        style={{ width: size.width, height: size.height }}
        role="img"
        aria-label={`Scatter plot of ${yName} against ${xName}: ${formatCount(xs.length)} rows`}
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const mx = event.clientX - rect.left;
          const my = event.clientY - rect.top;
          let best = -1;
          let distance = 64;
          for (let i = 0; i < xs.length; i++) {
            const d = (px(xs[i] ?? 0) - mx) ** 2 + (py(ys[i] ?? 0) - my) ** 2;
            if (d < distance) {
              distance = d;
              best = i;
            }
          }
          setHover(best < 0 ? null : { i: best, left: px(xs[best] ?? 0), top: py(ys[best] ?? 0) });
        }}
        onMouseLeave={() => { setHover(null); }}
      />
      <span className="tick chart-label" style={{ left, top: PAD.top + height + 4 }}>
        {startTick}
      </span>
      <span className="tick chart-label chart-end" style={{ left: left + width, top: PAD.top + height + 4 }}>
        {endTick}
      </span>
      <span className="tick chart-label chart-ytick" style={{ width: left - 6, top: PAD.top + height - 8 }}>
        {bottomTick}
      </span>
      <span className="tick chart-label chart-ytick" style={{ width: left - 6, top: PAD.top - 2 }}>
        {topTick}
      </span>
      <span className="axis-title chart-label chart-xtitle" style={{ left: left + width / 2, top: size.height - 18 }}>
        {xName}
      </span>
      <span className="axis-title chart-label chart-ytitle" style={{ top: PAD.top + height / 2 }}>
        {yName}
      </span>
      {hover && (
        <span className="chart-tip tn" style={{ left: hover.left, top: hover.top }} role="status">
          {xName} {formatX(xs[hover.i] ?? 0)} · {yName} {formatY(ys[hover.i] ?? 0)}
        </span>
      )}
    </div>
  );
}

/** The element's size, kept current as it resizes. */
function useSize(): [(node: HTMLElement | null) => void, { width: number; height: number }] {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = { width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) };
      setSize((held) => (held.width === next.width && held.height === next.height ? held : next));
    });
    observer.current.observe(node);
  }, []);
  return [ref, size];
}
