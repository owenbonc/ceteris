// How the file was read (5.1): the first data row, which the user can set until something is built on the data, and what
// reading decided that the user should know: text over numbers, names changed, and columns read as numbers or kept as text.
import type { Dataset, Project } from '@ceteris/contracts';
import { columnName, readingFixed } from '@ceteris/project';
import { Fragment, useState, type ReactNode } from 'react';
import { actions } from '../../state';
import { Button } from '../../ui/buttons';
import { attempt } from '../../ui/failure';
import { formatCount } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { Name } from '../../ui/name';
import { placeKey, stepScreen } from '../../ui/place';
import { draftReadNumber } from './Clean';
import { numbersToRead } from './logic';

// A sample's and a .dta file's names aren't in a row the user could have set (5.1).
const rowOf = (meta: Dataset['meta']) => (meta.format === 'sample' ? null : meta.reading.firstRow);

export function FirstDataRow({ project, dataset }: { project: Project; dataset: Dataset }) {
  const row = rowOf(dataset.meta);
  if (row === null) return null;
  return (
    <div className="ds-source sec">
      <FirstRow key={row} hash={dataset.meta.hash} row={row} fixed={readingFixed(project, dataset.meta.hash)} />
    </div>
  );
}

export function ReadingNotes({ dataset }: { dataset: Dataset }) {
  const { meta } = dataset;
  const { reading } = meta;
  const all = meta.columns.map((c) => c.name);
  const kept = (why: 'leadingZero' | 'longWhole') => reading.keptText.filter((k) => k.why === why).map((k) => k.column);
  const names = (columns: string[]) => <Names columns={columns} among={all} />;
  const unnamed = reading.renamed.filter((r) => !r.was).map((r) => r.column);
  const repeated = reading.renamed.filter((r) => r.was);
  const toRead = numbersToRead(dataset);
  const notes: [columns: string[], note: (one: boolean) => ReactNode][] = [
    [
      reading.textAbove,
      (one) => (
        <span className="ds-flag">
          <Icon name="alert" small />
          <span>
            Row {rowOf(meta) ?? ''} holds text in {names(reading.textAbove)}, over numbers. If it holds names or units, set the first data row below it; if it is data, {one ? 'the column stays' : 'the columns stay'} text.
          </span>
        </span>
      ),
    ],
    [
      toRead,
      (one) => (
        <span className="ds-suggest">
          <span>
            {names(toRead)} {one ? 'looks' : 'look'} like numbers but {one ? 'holds' : 'hold'} text, such as a decimal comma or a % sign.
          </span>
          <Button
            onClick={() => {
              draftReadNumber(placeKey(true, stepScreen(meta.hash, 'clean')), toRead.map((name) => columnName(name, dataset.clean)));
              attempt(actions.reach({ screen: 'dataset', dataset: meta.hash, step: 'clean' }));
            }}
          >
            Read as number
          </Button>
        </span>
      ),
    ],
    [
      reading.renamed.map((r) => r.column),
      (one) => (
        <>
          {one ? 'One column has' : `${formatCount(reading.renamed.length)} columns have`} no name of {one ? 'its' : 'their'} own in the file:{' '}
          {unnamed.length > 0 && <>{unnamed.length === 1 ? 'the empty name is' : 'the empty names are'} now {names(unnamed)}</>}
          {repeated.map(({ column, was }, i) => (
            <Fragment key={column}>
              {(i > 0 || unnamed.length > 0) && ', '}a repeated <Name among={all}>{was}</Name> is now {names([column])}
            </Fragment>
          ))}
          .
        </>
      ),
    ],
    [reading.textNumbers, () => <>{names(reading.textNumbers)}: stored as text in Excel, read as numbers.</>],
    [kept('leadingZero'), (one) => <>{names(kept('leadingZero'))}: kept as text, since {one ? 'it has' : 'they have'} leading zeros, as ids and codes do.</>],
    [kept('longWhole'), (one) => <>{names(kept('longWhole'))}: kept as text to keep every digit, since {one ? 'it has' : 'they have'} long whole numbers beside empty cells.</>],
  ];
  const shown = notes.filter(([columns]) => columns.length > 0);
  if (shown.length === 0) return null;
  return (
    <ul className="ds-notes small" aria-label="How the file was read">
      {shown.map(([columns, note], i) => (
        <li key={i}>{note(columns.length === 1)}</li>
      ))}
    </ul>
  );
}

function Names({ columns, among }: { columns: string[]; among: string[] }) {
  return columns.map((name, i) => (
    <Fragment key={name}>
      {i > 0 && (i === columns.length - 1 ? ' and ' : ', ')}
      <b>
        <Name among={among}>{name}</Name>
      </b>
    </Fragment>
  ));
}

/** Saved when the field is left, which reads the file again. */
function FirstRow({ hash, row, fixed }: { hash: string; row: number; fixed: string | null }) {
  const [text, setText] = useState(String(row));
  const [reading, setReading] = useState(false);
  const save = () => {
    const next = Number(text);
    if (next === row) return;
    if (!/^\d+$/.test(text.trim()) || next < 2) {
      setText(String(row));
      actions.fail(new Error('The first data row is 2 or later, since the column names are above it.'));
      return;
    }
    setReading(true);
    attempt(
      actions.setFirstRow(hash, next).catch((error: unknown) => {
        setText(String(row));
        setReading(false);
        throw error;
      }),
    );
  };
  if (fixed) {
    return (
      <span>
        <b>First data row</b> <span className="tn">{formatCount(row)}</span> <span className="muted">· can’t change now, since {fixed}</span>
      </span>
    );
  }
  return (
    <>
      <label htmlFor="ds-first-row">
        <b>First data row</b>
      </label>
      <input
        id="ds-first-row"
        className="field-input ds-firstrow tn"
        inputMode="numeric"
        value={text}
        disabled={reading}
        aria-describedby="ds-first-row-note"
        onChange={(event) => { setText(event.target.value); }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          // The key is spent committing, so it can't also press whatever takes focus next.
          event.preventDefault();
          event.currentTarget.blur();
        }}
      />
      <span id="ds-first-row-note" className="muted" aria-live="polite">
        {reading ? 'Reading the file again…' : 'The column names are above it. Rows count as in a spreadsheet.'}
      </span>
    </>
  );
}
