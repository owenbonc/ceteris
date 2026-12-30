// A frame's rows as a grid that scrolls inside its card. Only the rows in view are drawn and only their pages are asked
// of the engine (5.1).
import type { Cell, FrameKey } from '@ceteris/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../../state';
import { Skeleton } from '../../ui/card';
import { formatCount } from '../../ui/format';
import { Cut } from '../../ui/name';
import { failureOf, useAskedAgain, type Failure } from './requests';
import { TryAgain } from './TryAgain';

const ROW = 35;
/** A column's least width: the widest ending a cut heading keeps, twelve capitals, and the cell's padding. */
const COLUMN = 124;
/** Room for a digit, and a cell's padding on both sides. */
const [DIGIT, PADDING] = [9, 20];
const PAGE = 200;
const OVERSCAN = 10;

type Page = { positions: number[]; values: (Cell | null)[][] };

/** positions: only these rows of the frame, such as a health finding's, total being their count. */
export function RowsGrid({ frame, columns, total, positions, label }: { frame: FrameKey; columns: string[]; total: number; positions?: number[]; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const [pages, setPages] = useState(() => new Map<number, Page>());
  // Each column's longest whole number so far, in characters.
  const [longest, setLongest] = useState<number[]>([]);
  const [error, setError] = useState<Failure | null>(null);
  const [asks, setAsks] = useState(0);
  const asked = useRef(new Set<number>());
  const frameId = `${frame.dataset}/${frame.pipeline}/${frame.recipes}/${positions?.join(',') ?? ''}`;
  // Some of a file's rows still show their numbers in the whole file, past the count of them.
  const lastRow = [...pages.values()].reduce((most, page) => Math.max(most, (page.positions.at(-1) ?? 0) + 1), Math.max(total, (positions?.at(-1) ?? 0) + 1));
  const rowWidth = 32 + formatCount(lastRow).length * DIGIT;
  const widths = columns.map((_, c) => Math.max(COLUMN, PADDING + (longest[c] ?? 0) * DIGIT));
  const least = widths.reduce((sum, width) => sum + width, rowWidth);

  // A new frame starts from its first page; pages of the old one are dropped.
  useEffect(() => {
    asked.current = new Set();
    setPages(new Map());
    setLongest([]);
    setError(null);
  }, [frameId]);

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => {
      setView({ top: node.scrollTop, height: node.clientHeight });
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(node);
    node.addEventListener('scroll', measure, { passive: true });
    return () => {
      resized.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, []);

  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(total, Math.ceil((view.top + view.height) / ROW) + OVERSCAN);

  const shownFrame = useRef(frameId);
  shownFrame.current = frameId;
  useEffect(() => {
    for (let page = Math.floor(first / PAGE); page * PAGE < last; page++) {
      if (asked.current.has(page)) continue;
      asked.current.add(page);
      const asking = frameId;
      // A page that lands after scrolling on is still kept; one for a frame no longer shown is dropped.
      engine.request('rows', { key: frame, offset: page * PAGE, limit: PAGE, ...(positions && { positions }) }).then(
        ({ positions, values }) => {
          if (shownFrame.current !== asking) return;
          setError(null);
          setPages((held) => new Map(held).set(page, { positions, values }));
          setLongest((held) => columns.map((_, c) => values.reduce((most, row) => Math.max(most, wholeLength(row[c] ?? null)), held[c] ?? 0)));
        },
        (failure: unknown) => {
          if (shownFrame.current !== asking) return;
          asked.current.delete(page);
          setError(failureOf(failure));
        },
      );
    }
    // frameId stands for the frame.
  }, [first, last, frameId, asks]);
  useAskedAgain(error, () => {
    setError(null);
    setAsks((n) => n + 1);
  });

  // Kept while the rows scroll: each name is cut against every other.
  const heads = useMemo(
    () =>
      columns.map((name) => (
        <th key={name} scope="col" className="num" title={name} aria-label={name}>
          <Cut name={name} among={columns} />
        </th>
      )),
    [columns],
  );

  const rows: { index: number; position: number | null; values: (Cell | null)[] | null }[] = [];
  for (let index = first; index < last; index++) {
    const page = pages.get(Math.floor(index / PAGE));
    const at = index % PAGE;
    rows.push({ index, position: page?.positions[at] ?? null, values: page?.values[at] ?? null });
  }

  return (
    <div className="grid-scroll" ref={box} tabIndex={0} role="region" aria-label={label}>
      {error && <p className="grid-error" role="alert">{error.message} <TryAgain failure={error} /></p>}
      <table className="tbl grid" aria-rowcount={total + 1} style={{ minWidth: least }}>
        <colgroup>
          <col style={{ width: rowWidth }} />
          {columns.map((name, c) => (
            // The columns with no width of their own share what the others leave.
            <col key={name} style={{ width: (widths[c] ?? 0) > COLUMN ? widths[c] : undefined }} />
          ))}
        </colgroup>
        <thead>
          <tr aria-rowindex={1}>
            <th scope="col">Row</th>
            {heads}
          </tr>
        </thead>
        <tbody>
          {first > 0 && <tr aria-hidden="true" style={{ height: first * ROW }} />}
          {rows.map(({ index, position, values }) => (
            <tr key={index} aria-rowindex={index + 2} style={{ height: ROW }}>
              {/* The row's place in the original file, counted from 1 as a spreadsheet does. */}
              <td className="tn muted">{position === null ? <Skeleton width={32} /> : formatCount(position + 1)}</td>
              {columns.map((name, c) => {
                const value = values?.[c] ?? null;
                const text = values ? shown(value) : null;
                const power = typeof value === 'number' ? text?.match(/e.*/)?.[0] : undefined;
                return (
                  <td key={name} className="num nm" title={text ?? undefined}>
                    {/* Without its power of ten, 7.4315e+299 cut short would read as seven. */}
                    {text !== null && power ? <span className="grid-power"><span>{text.slice(0, -power.length)}</span><span>{power}</span></span> : (text ?? <Skeleton width="70%" className="grid-sk" />)}
                  </td>
                );
              })}
            </tr>
          ))}
          {last < total && <tr aria-hidden="true" style={{ height: (total - last) * ROW }} />}
        </tbody>
      </table>
    </div>
  );
}

/** A whole number's length as the grid writes it, one held as text for its digits included; 0 for any other value. */
const wholeLength = (value: Cell | null) => (/^-?\d+$/.test(String(value)) ? String(value).length : 0);

const digits = (value: number) => String(value).replace(/e.*$|[-.]/g, '').replace(/^0+/, '').length;

/**
 * A data value as the file holds it; a missing value is an empty cell. A fraction a file stored in single precision reads
 * as it was written, 3.1: from a .dta file it is a single exactly (3.0999999046325684), from text 8 or 9 digits (3.0999999).
 */
function shown(value: Cell | null): string {
  if (value === null) return '';
  if (typeof value !== 'number' || Number.isInteger(value)) return String(value);
  const short = Number(value.toPrecision(7));
  // Past a single's range every value rounds to the same 0.
  const single = Math.fround(value) === value || (Math.fround(value) !== 0 && digits(value) <= 9 && digits(value) - digits(short) >= 2 && !Number.isInteger(short));
  return String(single && Math.fround(short) === Math.fround(value) ? short : value);
}
