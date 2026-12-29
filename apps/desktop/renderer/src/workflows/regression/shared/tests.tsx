// The test builder and the list of tests run (5.5's specification tests, 5.7's hypothesis tests): plain questions in,
// each test out as its reading, its null as a formula, and its statistics under the model's SE type with the classical
// version beside them and HC3 where the small-sample rule applies (rule 10).
import type { TestRequest, TestView } from '@ceteris/contracts';
import { groupedBy } from '@ceteris/project';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { actions, plainMessage } from '../../../state';
import { Button, IconButton, cx } from '../../../ui/buttons';
import { Teach } from '../../../ui/explain';
import { Select } from '../../../ui/fields';
import { focusPart } from '../../../ui/focus';
import { formatCount } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { isEscape } from '../../../ui/keys';
import { Name, Sentence, isolated } from '../../../ui/name';
import { Table, Td, Th } from '../../../ui/table';
import { ASKS, NO_TEXTBOOK, blankDraft, formulaOf, freeOfSe, inSeOrder, isRestrictionTest, listed, nullOf, oncePerSe, questionOf, requestOf, seName, statOf, termsOf, wordsOf, type Ask, type Draft, type Line, type TestOf } from './hypothesis';
import type { ListedTest, UnansweredTest } from './hooks';
import { formats, type Asked, type Precision, type RowGroups } from './ResultsTable';
import './shared.css';

export const Beta = ({ term }: { term: string }) => (
  <span className="beta">
    β
    <sub>
      <Name>{term}</Name>
    </sub>
  </span>
);

function FormulaLine({ line }: { line: Line }) {
  if (line.kind === 'text') return line.text;
  if (line.kind === 'chain') {
    return (
      <>
        {line.terms.map((term, i) => (
          <span key={term}>
            {i > 0 && ' = '}
            <Beta term={term} />
          </span>
        ))}
        {line.zero && ' = 0'}
      </>
    );
  }
  return (
    <>
      {line.parts.map((part) => (
        <span key={part.term}>
          {part.sign && ` ${part.sign} `}
          {part.weight !== null && `${String(part.weight)} `}
          <Beta term={part.term} />
        </span>
      ))}
      {` = ${String(line.value).replace('-', '−')}`}
    </>
  );
}

/** A test's null hypothesis, written with its components (5.12): H₀: β_exper = β_expersq = 0. */
export function Formula({ lines }: { lines: Line[] }) {
  return (
    <span className="null tn">
      <span className="null-h">
        H<sub>0</sub>:
      </span>{' '}
      {lines.map((line, i) => (
        <span key={i}>
          {i > 0 && ', '}
          <FormulaLine line={line} />
        </span>
      ))}
    </span>
  );
}

export type TestBuilderProps = {
  /** The terms it offers, in the model's order. On Model, never the variable of interest or a term built from it. */
  terms: string[];
  /** The question it opens on. */
  ask?: Ask;
  /** The model's SE type, named beside the formula. */
  seLabel: string;
  /** The expected sign's direction, which adds the one-sided p to a t test (5.7). */
  direction?: '+' | '-';
  /** A line under the question, such as where the tests with the variable of interest are. */
  note?: ReactNode;
  /** The run's 0/1 regressors, as the engine found them (RunView.binary): a test of one reads as its two groups. */
  binary: ReadonlySet<string>;
  onRun: (test: TestOf) => Promise<void>;
  onClose: () => void;
};

function TermPick({ terms, value, onChange, label }: { terms: string[]; value: string | null; onChange: (term: string) => void; label: string }) {
  return <Select label={label} value={value} onChange={onChange} options={terms.map((t) => ({ value: t, label: t }))} placeholder="term" />;
}

/** A weighted sum of coefficients equal to a value, written as it reads: term − term = value. */
function Combination({
  terms,
  rows,
  value,
  onChange,
  label,
}: {
  terms: string[];
  rows: Draft['combination'];
  value: string;
  onChange: (rows: Draft['combination'], value: string) => void;
  label: string;
}) {
  return (
    <span className="tb-part">
      {rows.map((row, i) => (
        <span key={i} className="tb-part">
          {i > 0 && (
            <Select
              label={`${label}: sign of term ${String(i + 1)}`}
              value={row.weight.trim().startsWith('-') || row.weight.trim().startsWith('−') ? '-1' : '1'}
              onChange={(weight) => {
                onChange(
                  rows.map((r, j) => (j === i ? { ...r, weight } : r)),
                  value,
                );
              }}
              options={[
                { value: '1', label: '+' },
                { value: '-1', label: '−' },
              ]}
            />
          )}
          <TermPick
            label={`${label}: term ${String(i + 1)}`}
            terms={terms}
            value={row.term}
            onChange={(term) => {
              onChange(
                rows.map((r, j) => (j === i ? { ...r, term } : r)),
                value,
              );
            }}
          />
        </span>
      ))}
      =
      <input
        className="field-input tb-value tn"
        inputMode="decimal"
        aria-label={`${label}: value`}
        value={value}
        onChange={(e) => {
          onChange(rows, e.target.value);
        }}
      />
      <IconButton
        icon="plus"
        size="sm"
        label={`${label}: add a term`}
        onClick={() => {
          onChange([...rows, { term: null, weight: '1' }], value);
        }}
      />
    </span>
  );
}

/** Builds one of the four tests from its question; Escape or Close leaves it, and focus returns to what opened it. */
export function TestBuilder({ terms, ask = 'joint', seLabel, direction, note, binary, onRun, onClose }: TestBuilderProps) {
  const [draft, setDraft] = useState<Draft>(() => blankDraft(ask));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const errorId = useId();
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    const opener = document.activeElement as HTMLElement | null;
    // Past a short card's end it would open under the step's fold, Run test with it.
    root.current?.scrollIntoView({ block: 'nearest' });
    root.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
    return () => {
      open.current = false;
      opener?.focus();
    };
  }, []);
  const request = requestOf(draft, direction);
  const set = (change: Partial<Draft>) => {
    setDraft({ ...draft, ...change });
    setError(null);
  };
  const run = async () => {
    if (busy) return;
    if (typeof request === 'string') {
      setError(request);
      return;
    }
    setBusy(true);
    try {
      await onRun(request);
      // Closed meanwhile, it leaves alone a builder opened since.
      if (open.current) onClose();
    } catch (failure) {
      if (open.current) setError(plainMessage(failure));
      else actions.fail(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      ref={root}
      className="tb"
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (isEscape(e)) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="tb-head">
        <b id={titleId}>New test</b>
        <IconButton icon="x" label="Close" onClick={onClose} />
      </div>
      <div className="tb-body">
      <div className="tb-asks" role="radiogroup" aria-label="What do you want to ask?">
        {ASKS.map((a) => (
          <button
            key={a.ask}
            type="button"
            role="radio"
            aria-checked={draft.ask === a.ask}
            tabIndex={draft.ask === a.ask ? 0 : -1}
            className={cx('tb-ask', draft.ask === a.ask && 'on')}
            onClick={() => {
              setDraft(blankDraft(a.ask));
              setError(null);
            }}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
              if (step === 0) return;
              e.preventDefault();
              const next = ASKS[(ASKS.findIndex((x) => x.ask === draft.ask) + step + ASKS.length) % ASKS.length];
              if (!next) return;
              setDraft(blankDraft(next.ask));
              setError(null);
              const buttons = root.current?.querySelectorAll<HTMLElement>('.tb-ask');
              buttons?.[ASKS.indexOf(next)]?.focus();
            }}
          >
            <span className="tb-ask-q">{a.question}</span>
            <span className="small muted">{a.short}</span>
          </button>
        ))}
      </div>
      {terms.length === 0 ? (
        <p className="small muted">Add a term to the equation to test it.</p>
      ) : (
        <div className="tb-fill">
          {draft.ask === 'value' && (
            <span className="tb-part">
              <TermPick
                label="Coefficient"
                terms={terms}
                value={draft.term}
                onChange={(term) => {
                  set({ term });
                }}
              />
              =
              <input
                className="field-input tb-value tn"
                inputMode="decimal"
                aria-label="Value"
                value={draft.value}
                onChange={(e) => {
                  set({ value: e.target.value });
                }}
              />
            </span>
          )}
          {draft.ask === 'combination' && (
            <Combination
              label="Combination"
              terms={terms}
              rows={draft.combination}
              value={draft.value}
              onChange={(combination, value) => {
                set({ combination, value });
              }}
            />
          )}
          {draft.ask === 'joint' && (
            <div className="tb-terms" role="group" aria-label="Terms">
              {terms.map((term) => {
                const on = draft.terms.includes(term);
                return (
                  <button
                    key={term}
                    type="button"
                    className="chip chip-button chip-choice"
                    data-checked={on || undefined}
                    aria-pressed={on}
                    onClick={() => {
                      set({
                        terms: on ? draft.terms.filter((t) => t !== term) : terms.filter((t) => t === term || draft.terms.includes(t)),
                      });
                    }}
                  >
                    {term}
                  </button>
                );
              })}
            </div>
          )}
          {draft.ask === 'restrictions' && (
            <div className="stack tb-restrictions">
              {draft.restrictions.map((r, i) => (
                <Combination
                  key={i}
                  label={`Restriction ${String(i + 1)}`}
                  terms={terms}
                  rows={r.combination}
                  value={r.value}
                  onChange={(combination, value) => {
                    set({
                      restrictions: draft.restrictions.map((x, j) => (j === i ? { combination, value } : x)),
                    });
                  }}
                />
              ))}
              <Button
                variant="quiet"
                icon="plus"
                onClick={() => {
                  set({
                    restrictions: [...draft.restrictions, ...blankDraft('restrictions').restrictions],
                  });
                }}
              >
                Restriction
              </Button>
            </div>
          )}
          <div className="tb-formula">
            {typeof request === 'string' ? <span className="small muted">H₀ appears once the test is filled in</span> : <Formula lines={formulaOf(request)} />}
            <span className="small muted">{seLabel === 'classical' ? seLabel : `${seLabel} · classical alongside`}</span>
          </div>
          {typeof request !== 'string' && (
            <Teach>
              <Sentence text={wordsOf(request, binary)} names={terms} />
            </Teach>
          )}
        </div>
      )}
      {note && <p className="small muted">{note}</p>}
      </div>
      <div className="tb-actions">
        <p className="field-error" id={errorId} aria-live="polite">
          {error}
        </p>
        <Button variant="primary" icon="play" off={terms.length === 0 ? 'Add a term to the equation to test it.' : null} aria-disabled={busy} aria-describedby={errorId} onClick={() => void run()}>
          {busy ? 'Testing…' : 'Run test'}
        </Button>
      </div>
    </div>
  );
}

export type TestItem = { request: TestRequest; view: TestView };

export type TestListProps = {
  /** Tests run on the run, each with its masked view, or why it has none; a withheld one shows nothing (rule 5). */
  tests: ListedTest[];
  run: Asked;
  /** The run's 0/1 regressors, as the engine found them (RunView.binary): a test of one reads as its two groups. */
  binary: ReadonlySet<string>;
  precision?: Precision;
};

/** Under this many units or clusters behind its 0/1 terms, a clustered test tends to reject too often (P2.2). */
const FEW_IDENTIFYING = 10;

/** se: the clustered SE type it is about, beside others. */
function FewUnits({ count, terms, groups, se }: { count: number; terms: number; groups: RowGroups; se?: string | undefined }) {
  const one = count === 1;
  return (
    <p className="tl-few">
      <Icon name="alert" small />
      <span>
        {se !== undefined && `${se}: `}
        Only {count} {one ? groups.slice(0, -1) : groups} {one ? 'identifies' : 'identify'} {terms === 1 ? 'this term' : 'these terms'}, so this clustered test tends to reject too often. <InfoLink entry="se" />
      </span>
    </p>
  );
}

function Unanswered({ test: { request, failed, retry } }: { test: UnansweredTest }) {
  const question = questionOf(request);
  const names = isRestrictionTest(request) ? termsOf(request) : [];
  return (
    <li className="tl-item">
      <b>
        <Sentence text={question} names={names} />
      </b>
      <span className="muted" aria-live="polite">
        {failed ?? 'Waiting for the engine…'}
        {failed !== null && (
          <>
            {' '}
            <Button
              variant="quiet"
              aria-label={`Retry: ${isolated(question, names)}`}
              onClick={(event) => {
                focusPart(event.currentTarget);
                retry();
              }}
            >
              Retry
            </Button>
          </>
        )}
      </span>
    </li>
  );
}

/** One run's answer to a test. se: its SE type's name in the test's table. */
export type TestSide = { se: string; run: Asked; view: Extract<TestView, { state: 'shown' }> };

/** Items whose key is the same together, in the order each key first comes. */
export function alike<T>(items: T[], keyOf: (item: T) => unknown): [T, ...T[]][] {
  const groups = new Map<string, [T, ...T[]]>();
  for (const item of items) {
    const key = JSON.stringify(keyOf(item));
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/** The numbers a test gives under its run's own SE type, or why it gives none: the same for two runs exactly when the SE type doesn't change them. */
export const ownNumbers = ({ view }: Pick<TestSide, 'view'>) => ('unavailable' in view ? view.unavailable : [view.statistic, view.df, view.p, view.oneSidedP]);

/**
 * One test, led by its question and reading, then its null, in words in Detailed, and its statistics as a table; one the
 * data can't give has its reason in place of both. sides: the runs it was run on, which differ in SE type alone (5.10):
 * what the engine gives the same for all of them shows once.
 */
export function TestResult({ request, sides, binary, precision }: { request: TestRequest; sides: [TestSide, ...TestSide[]]; binary: ReadonlySet<string>; precision?: Precision }) {
  const f = formats(precision);
  const [{ view: first }] = sides;
  const terms = first.terms ?? [];
  const seNames = sides.flatMap(({ run: { spec } }) => (spec.se === 'cluster' ? [spec.clusterBy] : []));
  const names = [...(isRestrictionTest(request) ? termsOf(request) : terms), ...(sides.length > 1 ? seNames : [])];
  const stat = statOf(request);
  const free = freeOfSe(request);
  const own = alike(sides, ownNumbers);
  const none = own.length === 1 && 'unavailable' in first;
  const textbooks = alike(sides.flatMap(({ view }) => ('unavailable' in view || !view.textbook ? [] : [view.textbook])), (textbook) => textbook).map(([textbook]) => textbook);
  // The Hausman test's own statistic is the robust one, whatever the model's SEs (P2.2).
  const once = own.length === 1 ? (free ?? (textbooks.length > 0 ? 'robust' : null)) : null;
  type Row = { se: string; statistic: number; df?: number[]; p: number; oneSidedP?: number } | { se: string; unavailable: string };
  const mine = own.map((same): Row => {
    const [{ view }] = same;
    const se = once ?? listed(same.map((side) => side.se));
    if ('unavailable' in view) return { se, unavailable: view.unavailable };
    return { se, statistic: view.statistic, ...(view.df && { df: view.df }), p: view.p, ...(view.oneSidedP !== undefined && { oneSidedP: view.oneSidedP }) };
  });
  const beside = sides.flatMap(({ view }): Row[] => ('unavailable' in view ? [] : [...(view.hc3 ? [{ se: 'HC3', ...view.hc3 }] : []), ...(view.classical ? [{ se: 'classical', ...view.classical }] : [])]));
  // One row per SE type, in the results table's order: the model's own, HC3, then classical (section 10).
  const rows = inSeOrder(oncePerSe([...mine, ...beside.filter(({ se }) => !sides.some((side) => side.se === se))]));
  const oneSided = rows.some((row) => 'oneSidedP' in row && row.oneSidedP !== undefined);
  const readings = alike(sides.flatMap(({ se, view }) => ('unavailable' in view ? [] : [{ se, reading: view.reading }])), ({ reading }) => reading);
  return (
    <li className="tl-item">
      <b>
        <Sentence text={questionOf(request, terms)} names={names} />
      </b>
      {none ? (
        <span>
          <Sentence text={first.unavailable} names={names} />
        </span>
      ) : (
        readings.map((same) => (
          <span key={same[0].reading}>
            <Sentence text={`${readings.length > 1 ? `${listed(same.map(({ se }) => se))}: ` : ''}${same[0].reading}`} names={names} />
          </span>
        ))
      )}
      <Formula lines={nullOf(request, terms)} />
      <Teach>
        <Sentence text={wordsOf(request, binary, terms)} names={names} />
      </Teach>
      {!none && (
        <Table className="tl-stats">
          <thead>
            <tr>
              <Th scope="col">{once === null ? 'SEs' : 'Test'}</Th>
              <Th scope="col" num>
                Statistic
              </Th>
              <Th scope="col" num>
                p
              </Th>
              {oneSided && (
                <Th scope="col" num>
                  One-sided p
                </Th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.se}>
                <Td>
                  <Sentence text={row.se} names={names} />
                </Td>
                {'unavailable' in row ? (
                  <Td colSpan={oneSided ? 3 : 2} className="muted">
                    {row.unavailable}
                  </Td>
                ) : (
                  <>
                    <Td num>
                      {stat}
                      {row.df && `(${row.df.map(formatCount).join(', ')})`} = {f.stat(row.statistic)}
                    </Td>
                    <Td num>
                      <span className="tl-label">p </span>
                      {f.p(row.p)}
                    </Td>
                    {oneSided && (
                      <Td num>
                        {row.oneSidedP !== undefined && (
                          <>
                            <span className="tl-label">one-sided p </span>
                            {f.p(row.oneSidedP)}
                          </>
                        )}
                      </Td>
                    )}
                  </>
                )}
              </tr>
            ))}
            {textbooks.map((textbook, i) => (
              <tr key={i}>
                <Td>textbook</Td>
                {'unavailable' in textbook ? (
                  <Td colSpan={2} className="muted">
                    {NO_TEXTBOOK}
                  </Td>
                ) : (
                  <>
                    <Td num>
                      χ²({formatCount(textbook.df)}) = {f.stat(textbook.statistic)}
                    </Td>
                    <Td num>
                      <span className="tl-label">p </span>
                      {f.p(textbook.p)}
                    </Td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {sides.map(
        ({ se, run, view }) =>
          !('unavailable' in view) &&
          view.identifyingUnits != null &&
          view.identifyingUnits < FEW_IDENTIFYING && <FewUnits key={se} count={view.identifyingUnits} terms={terms.length} groups={groupedBy(run)} se={sides.length > 1 ? se : undefined} />,
      )}
    </li>
  );
}

/** A run's tests in the order they were run. */
export function TestList({ tests, run, binary, precision }: TestListProps) {
  return (
    <ul className="tl">
      {tests.map((test) => {
        const { request, view } = test;
        const key = JSON.stringify(request);
        if (!view) return <Unanswered key={key} test={test} />;
        return view.state === 'shown' && <TestResult key={key} request={request} sides={[{ se: seName(run.spec.se), run, view }]} binary={binary} precision={precision} />;
      })}
    </ul>
  );
}
