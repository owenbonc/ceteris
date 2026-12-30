// The reasoning cards (5.6): MLR.2's sample selection and MLR.4's omitted variables, measurement error, proxy variables
// and bad controls. Answers are saved with actions.setCard and stay with the estimand; a card is reasoned through only
// when the user marks it (rule 7).
import { ESTIMATORS, type CardState, type Estimand, type RunView, type VariableRef } from '@ceteris/contracts';
import { sameRef } from '@ceteris/project';
import { useLayoutEffect, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import { actions, onKeepTyped } from '../../../state';
import { Button, IconButton, Tip } from '../../../ui/buttons';
import { Notice } from '../../../ui/card';
import { Teach } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { ChoiceGroup, Select, TextField } from '../../../ui/fields';
import { formatCount } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { isEnter, isEscape } from '../../../ui/keys';
import { isolated } from '../../../ui/name';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { Table, Td, Th } from '../../../ui/table';
import type { useInstrumentsLink } from '../model/instruments';
import { answersAbout, columnIn, coveredOf, debatableOf, settled, unmatchedIn, withAnswers } from './answers';
import { reasonedStatus, type ReasoningId } from './cards';
import type { ControlRow } from './controls';
import { BadControlDiagram, MeasurementDiagram, OmittedDiagram, ProxyDiagram, SelectionDiagram, short, type Sign } from './diagrams';

type Answers = Record<string, unknown>;
/** answers: a list is changed in a function of the saved answers, since those on screen may miss one still being saved. */
type Change = { answers?: Answers | ((saved: Answers) => Answers); reasoned?: boolean; note?: string };
export type Saved = { id: string; answers: Answers; reasoned: boolean; note: string; unmatched: string | null; save: (change: Change) => void };

/** The data's columns for a picker: each as loaded, which its answer keeps, under its name in the run's frame. */
export type Columns = { value: string; label: string }[];
const chosenIn = (columns: Columns, answer: unknown) => columns.find((c) => c.value === columnIn(answer)) ?? null;

/** A reasoning card's saved state, and a save that keeps whatever the change leaves out. */
export function savedCard(threadId: string, cards: CardState[], id: ReasoningId): Saved {
  const read = (from: CardState[]) => {
    const stored = from.find((c) => c.card === id);
    return { answers: stored?.answers ?? {}, reasoned: reasonedStatus(from, id) === 'reasoned', note: stored?.note ?? '' };
  };
  return {
    id,
    ...read(cards),
    unmatched: unmatchedIn(cards, id),
    save(change) {
      attempt(
        actions.setCard(threadId, (now) => {
          const { answers, reasoned, note } = read(now);
          const given = { ...answers, ...(typeof change.answers === 'function' ? change.answers(answers) : change.answers) };
          const nextNote = (change.note ?? note).trim();
          return {
            card: id,
            status: (change.reasoned ?? reasoned) ? 'reasoned' : 'cant-test',
            answers: change.reasoned ? settled(id, given) : given,
            ...(nextNote && { note: nextNote }),
          };
        }),
      );
    },
  };
}

/**
 * A Bad controls card's saved state. Its mark covers the controls of the model it was given in, so one added since, never
 * asked about, opens the card again (rule 7), with every answer kept. added: those, by the name of their row.
 */
export function savedBadControls(threadId: string, cards: CardState[], id: 'mlr4-bad' | 'fe4-bad', controls: ControlRow[]): Saved & { added: string[] } {
  const saved = savedCard(threadId, cards, id);
  const beyond = (covered: VariableRef[]) => controls.filter(({ about }) => !covered.some((ref) => sameRef(ref, about)));
  const added = saved.reasoned ? beyond(coveredOf(saved.answers)).map(({ key }) => key) : [];
  return {
    ...saved,
    added,
    reasoned: saved.reasoned && added.length === 0,
    save(change) {
      const { reasoned } = change;
      const covers = (now: Answers) => (reasoned ? [...coveredOf(now), ...beyond(coveredOf(now)).map(({ about }) => about)] : []);
      // The mark is pressed on its own, so no answer comes with it.
      saved.save(reasoned === undefined ? change : { ...change, answers: (now) => ({ covers: covers(now) }) });
    },
  };
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
/** A question label starts with a capital, whatever the name it opens with. */
export const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const pick = <T extends string>(value: unknown, options: readonly T[]): T | null => (options.find((o) => o === value) ?? null);
const SIGNS = ['+', '-', '?'] as const;
// A picker's "none" choice: column names are never empty (contracts' name schema).
const NONE = '';

export function Question<T extends string>({ label, value, options, onChange }: { label: string; value: T | null; options: { value: T; label: ReactNode }[]; onChange: (value: T) => void }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <ChoiceGroup label={label} value={value} options={options} onChange={onChange} />
    </div>
  );
}

export const unsure = (
  <>
    <Icon name="help" small />
    Unsure
  </>
);

/** The card's answers that can't be matched to a variable, until they are given again and the card is marked (5.6). */
export const Unmatched = ({ saved }: { saved: Saved }) =>
  saved.unmatched && <Notice>Saved under a name alone, so it can’t be matched to your data: {saved.unmatched}. Answer it again, then mark this card as reasoned through.</Notice>;

function useKeepTyped(keep: () => void): void {
  const latest = useRef(keep);
  latest.current = keep;
  // A layout effect, so a step left just before a close has asked by then.
  useLayoutEffect(
    () =>
      onKeepTyped(() => {
        latest.current();
      }),
    [],
  );
}

/**
 * A line of text that leaving it saves, trimmed, and Escape puts back as it was before the words just typed. kept: what
 * is saved, as drawn, which may miss what this line itself saved last.
 */
export function useLine(id: string, kept: string, save: (text: string) => void): Pick<ComponentProps<'input'>, 'value' | 'onFocus' | 'onChange' | 'onKeyDown' | 'onBlur'> {
  const [text, setText] = useDraft(usePlaceKey(), id, kept);
  const before = useRef(text);
  // What was last saved since the field took the focus, which kept, as drawn, may miss.
  const sent = useRef<string | null>(null);
  const keep = () => {
    const now = text.trim();
    if (sent.current === null ? text === before.current && now === kept : now === sent.current) return;
    sent.current = now;
    save(now);
  };
  useKeepTyped(keep);
  return {
    value: text,
    onFocus: () => {
      before.current = text;
      sent.current = null;
    },
    onChange: (event) => {
      setText(event.target.value);
    },
    onKeyDown: (event) => {
      if (!isEscape(event) || text === before.current) return;
      // The key is spent here, so it doesn't also close the card.
      event.stopPropagation();
      setText(before.current);
    },
    onBlur: keep,
  };
}

/** The verdict a card's answers lead to, and the note the report carries beside it. */
export function Verdict({ saved, children }: { saved: Saved; children: ReactNode }) {
  const note = useLine(`note:${saved.id}`, saved.note, (text) => {
    saved.save({ note: text });
  });
  return (
    <section className="check-verdict">
      {children && <p className="read">{children}</p>}
      <TextField label="Note for the report" {...note} />
    </section>
  );
}

/** The footer's primary until pressed: the symbol changes only when it is pressed, and pressing again takes the mark back. */
export function MarkReasoned({ saved }: { saved: Pick<Saved, 'reasoned' | 'save'> }) {
  return (
    <Button
      variant={saved.reasoned ? 'secondary' : 'primary'}
      icon="pen"
      aria-pressed={saved.reasoned}
      onClick={() => {
        saved.save({ reasoned: !saved.reasoned });
      }}
    >
      {saved.reasoned ? 'Reasoned through' : 'Mark as reasoned through'}
    </Button>
  );
}

export function Selection({
  saved,
  view,
  loaded,
  cleaned,
  columns,
  unit,
  outcome,
  fixInModel,
}: {
  saved: Saved;
  view: RunView | null;
  /** Rows in the file as loaded, and after the run's Clean pipeline (null until the engine answers). */
  loaded: number;
  cleaned: number | null;
  columns: Columns;
  /** The declared panel's unit, which is the group rows come in (P2.2). */
  unit: string | null;
  outcome: string;
  fixInModel: () => void;
}) {
  const cut = pick(saved.answers.cut, ['none', 'x', 'y', 'unsure'] as const);
  const missing = pick(saved.answers.missing, ['no', 'yes', 'unsure'] as const);
  const grouping = chosenIn(columns, saved.answers.groups);
  const groups = unit ?? grouping?.label ?? null;
  const [fewest, , most] = view?.panel?.rowsPerUnit ?? [0, 0, 0];
  const leaving = pick(saved.answers.leaving, ['no', 'yes', 'unsure'] as const);
  const lost = Object.entries(view?.rowsLost ?? {}).filter(([, n]) => n > 0);
  // A panel estimator clusters by its unit or a column above it, and either answers the unit's grouping (P2.2).
  const clustered = view?.seType === 'cluster' && groups !== null && (view.clusterBy === groups || ESTIMATORS[view.estimator].byUnit) && view.clusterBy;
  return (
    <>
      <SelectionDiagram />
      <div className="check-tables">
        <div className="duo">
          <section className="check-sec">
            <h3 className="check-lab">Rows</h3>
            <Table>
              <thead>
                <tr>
                  <Th>Step</Th>
                  <Th num>Rows</Th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <Td>Original data</Td>
                  <Td num>{formatCount(loaded)}</Td>
                </tr>
                <tr>
                  <Td>After Clean</Td>
                  <Td num>{cleaned === null ? '' : formatCount(cleaned)}</Td>
                </tr>
                {lost.map(([variable, n]) => (
                  <tr key={variable}>
                    <Td>Lost to missing {variable}</Td>
                    <Td num>{formatCount(n)}</Td>
                  </tr>
                ))}
                {view && (
                  <tr>
                    <Td>In this model</Td>
                    <Td num>{formatCount(view.n)}</Td>
                  </tr>
                )}
                {fewest < most && (
                  <>
                    <tr>
                      <Td>Rows per unit: fewest</Td>
                      <Td num>{formatCount(fewest)}</Td>
                    </tr>
                    <tr>
                      <Td>Rows per unit: most</Td>
                      <Td num>{formatCount(most)}</Td>
                    </tr>
                  </>
                )}
              </tbody>
            </Table>
          </section>
          <div className="stack">
            <Question
              label="Was the sample cut on anything?"
              value={cut}
              options={[
                { value: 'none', label: 'Not cut' },
                { value: 'x', label: 'On a regressor' },
                { value: 'y', label: 'On the outcome' },
                { value: 'unsure', label: unsure },
              ]}
              onChange={(next) => {
                saved.save({ answers: { cut: next } });
              }}
            />
            <Question
              label="Could rows be missing for a reason?"
              value={missing}
              options={[
                { value: 'no', label: 'No' },
                { value: 'yes', label: 'Yes' },
                { value: 'unsure', label: unsure },
              ]}
              onChange={(next) => {
                saved.save({ answers: { missing: next } });
              }}
            />
            {fewest < most && (
              <Question
                label={`Are units missing periods for a reason related to ${outcome}?`}
                value={leaving}
                options={[
                  { value: 'no', label: 'No' },
                  { value: 'yes', label: 'Yes' },
                  { value: 'unsure', label: unsure },
                ]}
                onChange={(next) => {
                  saved.save({ answers: { leaving: next } });
                }}
              />
            )}
            <div className="field">
              <span className="field-label">Do observations come in groups?</span>
              {unit === null ? <Select
                label="Do observations come in groups? The grouping column"
                value={grouping?.value ?? NONE}
                options={[{ value: NONE, label: 'No grouping column' }, ...columns]}
                onChange={(next) => {
                  saved.save({ answers: { groups: next === NONE ? null : { column: next } } });
                }}
              /> : <p>Yes, by {unit}, the panel’s unit</p>}
            </div>
          </div>
        </div>
        <Unmatched saved={saved} />
        {groups !== null && (
          <Notice tone="info" actions={clustered ? undefined : <Button onClick={fixInModel}>Fix in Model</Button>}>
            {clustered
              ? `This model already uses cluster-robust SEs by ${clustered}.`
              : `Observations come in groups by ${groups}: cluster-robust SEs by ${groups} suit this model. Pick them in Model's SE type.`}{' '}
          </Notice>
        )}
        <Verdict saved={saved}>
          {cut === 'y' ? (
            <>
              <b>Selection on the outcome:</b> the estimate is likely biased.
            </>
          ) : cut === 'x' ? (
            <>
              <b>Cut on a regressor:</b> fine if the variables it was cut on are in the model.
            </>
          ) : cut === 'none' ? (
            <>
              {missing === 'no' && (fewest === most || leaving === 'no') ? (
                <>
                  <b>Not cut and no rows missing for a reason, as you answered:</b> no selection on the outcome to worry about.
                </>
              ) : missing === 'yes' ? (
                <>
                  <b>Not cut, as you answered,</b> but rows missing for a reason act like a cut on whatever drives them.
                </>
              ) : (
                <b>Not cut, as you answered.</b>
              )}{' '}
              The data can’t test this, so it is your reasoning, not evidence from the data.
            </>
          ) : null}
          {cut !== 'none' && missing === 'yes' && ' Rows missing for a reason act like a cut on whatever drives them.'}
          {fewest < most && leaving === 'yes' && (
            <>
              {' '}
              <b>Units that leave for a reason related to {outcome} select the sample on it:</b> the estimate is likely biased.
            </>
          )}
        </Verdict>
      </div>
    </>
  );
}

type Candidate = { name: string; effect: Sign; moves: Sign };
const candidatesOf = (answers: Answers): Candidate[] =>
  Array.isArray(answers.candidates)
    ? answers.candidates.flatMap((c: unknown) => {
        if (typeof c !== 'object' || c === null) return [];
        const { name, effect, moves } = c as Record<string, unknown>;
        return typeof name === 'string' ? [{ name, effect: pick(effect, SIGNS) ?? '?', moves: pick(moves, SIGNS) ?? '?' }] : [];
      })
    : [];

/** The sign table: an omitted variable that raises y and moves with x biases x's estimate up, and so on. */
export function biasOf(effect: Sign, moves: Sign): 'upward' | 'downward' | null {
  if (effect === '?' || moves === '?') return null;
  return effect === moves ? 'upward' : 'downward';
}

function Fraction({ top, bottom }: { top: string; bottom: string }) {
  return (
    <span className="frac" role="math" aria-label={`${top} divided by ${bottom}`}>
      <span>{top}</span>
      <span>{bottom}</span>
    </span>
  );
}

/** over: the unit within which the variable must change over time to matter, on a panel model (P2.2). instrument: the way to an instrument for it; off until Model takes one. */
export function Omitted({ saved, focus, outcome, over, instrument }: { saved: Saved; focus: string; outcome: string; over?: string; instrument?: ReturnType<typeof useInstrumentsLink> }) {
  const candidates = candidatesOf(saved.answers);
  const chosen = candidates.find((c) => c.name === text(saved.answers.selected)) ?? candidates[0] ?? null;
  const [naming, setNaming] = useState(false);
  const [name, setName, clearName] = useDraft(usePlaceKey(), 'candidate', '');
  const questions = useRef<HTMLDivElement>(null);
  const add = (shown: boolean) => {
    const trimmed = name.trim();
    if (trimmed)
      saved.save({
        answers: (now) => {
          const named = candidatesOf(now);
          return {
            ...(!named.some((c) => c.name === trimmed) && { candidates: [...named, { name: trimmed, effect: '?', moves: '?' }] }),
            ...(shown && { selected: trimmed }),
          };
        },
      });
    clearName();
    setNaming(false);
  };
  useKeepTyped(() => {
    if (naming && name.trim() !== '') add(true);
  });
  // Leaving the naming field closes it, which would move what is under the press away before the release.
  const holdField = (event: MouseEvent) => {
    if (naming) event.preventDefault();
  };
  const guess = (change: Partial<Candidate>) => {
    if (chosen) saved.save({ answers: (now) => ({ candidates: candidatesOf(now).map((c) => (c.name === chosen.name ? { ...c, ...change } : c)) }) });
  };
  const bias = chosen && biasOf(chosen.effect, chosen.moves);
  const who = chosen?.name ?? 'the omitted variable';
  return (
    <>
      <div className="row-wrap">
        <span className="field-label">Candidates</span>
        {candidates.map((c) => (
          <button
            key={c.name}
            type="button"
            className="chip chip-choice"
            aria-pressed={c === chosen}
            data-checked={c === chosen ? '' : undefined}
            onMouseDown={holdField}
            onClick={() => {
              saved.save({ answers: { selected: c.name } });
            }}
          >
            {c.name}
          </button>
        ))}
        {naming ? (
          <TextField
            label="Name a candidate"
            className="inline-field"
            value={name}
            autoFocus
            onChange={(event) => {
              setName(event.target.value);
            }}
            onKeyDown={(event) => {
              if (isEnter(event)) add(true);
              if (isEscape(event)) {
                event.stopPropagation();
                setNaming(false);
              }
            }}
            onBlur={(event) => {
              // The window lost the focus, not the field: the name is unfinished.
              if (document.activeElement === event.currentTarget) return;
              // Going on to the questions, the user answers them about the candidate on screen.
              add(!questions.current?.contains(event.relatedTarget));
            }}
          />
        ) : (
          <IconButton
            icon="plus"
            size="sm"
            label="Name a variable left out of the model"
            onClick={() => {
              setNaming(true);
            }}
          />
        )}
      </div>
      {candidates.length === 0 && (
        <p className="small muted">
          {over === undefined
            ? `Name a variable that affects ${outcome} and moves with ${focus} but isn't in the model, such as ability in a wage equation.`
            : `Name a variable that changes over time within ${over}, affects ${outcome} and moves with ${focus} but isn't in the model, such as health in a wage equation.`}
        </p>
      )}
      {chosen && (
        <>
          <OmittedDiagram candidate={chosen.name} focus={focus} outcome={outcome} effect={chosen.effect} moves={chosen.moves} />
          {/* The key: a press begun on one candidate's question never ends on another's. */}
          <div
            key={chosen.name}
            ref={questions}
            className="duo"
            onMouseDown={holdField}
          >
            <Question
              label={sentence(`${chosen.name}'s effect on ${outcome}`)}
              value={chosen.effect}
              options={[
                { value: '+', label: 'Raises it' },
                { value: '-', label: 'Lowers it' },
                { value: '?', label: unsure },
              ]}
              onChange={(effect) => {
                guess({ effect });
              }}
            />
            <Question
              label={sentence(`${chosen.name} and ${focus} move`)}
              value={chosen.moves}
              options={[
                { value: '+', label: 'Together' },
                { value: '-', label: 'Opposite' },
                { value: '?', label: unsure },
              ]}
              onChange={(moves) => {
                guess({ moves });
              }}
            />
          </div>
        </>
      )}
      <section className="check-sec">
        <h3 className="check-lab">Bias on {focus}</h3>
        <p className="formula">
          <span>bias on {focus} =</span>
          <span>
            effect of {who} on {outcome} × <Fraction top={`Cov(${focus}, ${who})`} bottom={`Var(${focus})`} />
          </span>
        </p>
        <Table className="sign">
          <thead>
            <tr>
              <Th aria-label={`Effect on ${outcome}`} />
              <Th>moves with {focus}</Th>
              <Th>moves against {focus}</Th>
            </tr>
          </thead>
          <tbody>
            {(['+', '-'] as const).map((effect) => (
              <tr key={effect}>
                <Th scope="row">{effect === '+' ? `raises ${outcome}` : `lowers ${outcome}`}</Th>
                {(['+', '-'] as const).map((moves) => {
                  const lit = chosen?.effect === effect && chosen.moves === moves;
                  return (
                    <Td key={moves} className={lit ? 'sign-on' : undefined}>
                      {biasOf(effect, moves)} bias
                    </Td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </Table>
        <Teach title="In words">The omitted variable's effect on y, times how it moves with your variable of interest.</Teach>
      </section>
      <p className="warn">
        <Icon name="alert" small />
        <span>With other regressors: approximate; the sign can flip.</span>
      </p>
      {instrument && (
        <p className="small check-instrument">
          If you can’t measure it or hold it fixed, a variable that moves {focus} for unrelated reasons can stand in: {' '}
          <Button aria-disabled={instrument.off} aria-describedby={instrument.off ? 'check-instrument-off' : undefined} onClick={instrument.off ? undefined : () => { instrument.open(focus); }}>
            Use an instrument
          </Button>
          <InfoLink entry="instruments" />
          {instrument.off && (
            <span id="check-instrument-off" className="muted">
              Choose Pooled OLS as the estimator on Model first.
            </span>
          )}
        </p>
      )}
      <Verdict saved={saved}>
        {bias === 'upward' ? (
          <>
            <b>Likely upward bias:</b> the estimate on {focus} is too high.
          </>
        ) : bias === 'downward' ? (
          <>
            <b>Likely downward bias:</b> the estimate on {focus} is too low.
          </>
        ) : null}
      </Verdict>
    </>
  );
}

const RECORDED = ['administrative', 'self-reported', 'rounded', 'estimated'] as const;
const recordedOptions = RECORDED.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));

export function Measurement({ saved, estimand, focus, outcome }: { saved: Saved; estimand: Estimand; focus: string; outcome: string }) {
  const how = (variable: VariableRef | null) => variable && pick(answersAbout(saved.answers.recorded, variable).how, RECORDED);
  const set = (variable: VariableRef | null, value: string) => {
    if (variable) saved.save({ answers: (now) => ({ recorded: withAnswers(now.recorded, variable, { how: value }) }) });
  };
  const x = how(estimand.focus);
  return (
    <>
      <MeasurementDiagram focus={focus} outcome={outcome} />
      <div className="duo">
        <Question
          label={`How was ${focus} recorded?`}
          value={x}
          options={recordedOptions}
          onChange={(value) => {
            set(estimand.focus, value);
          }}
        />
        <Question
          label={`How was ${outcome} recorded?`}
          value={how(estimand.outcome)}
          options={recordedOptions}
          onChange={(value) => {
            set(estimand.outcome, value);
          }}
        />
      </div>
      <section className="check-sec">
        <h3 className="check-lab">Classical error in {focus}</h3>
        <div className="frow">
          <span className="field-label">Simple regression</span>
          <p className="formula">
            <span>estimate ≈</span>
            <span>
              true effect × <Fraction top={`Var(true ${focus})`} bottom={`Var(true ${focus}) + Var(error)`} />
            </span>
          </p>
          <span className="field-label">With controls</span>
          <p className="formula">
            <span>estimate ≈</span>
            <span>
              true effect × <Fraction top={`Var(true ${focus} net of controls)`} bottom={`Var(true ${focus} net of controls) + Var(error)`} />
            </span>
          </p>
        </div>
        <p className="small">Same ratio on {focus} net of the others: it shrinks more, and the other estimates are biased too.</p>
        <Teach title="In words">The estimate keeps only the share of the variation in recorded {focus} that is real.</Teach>
      </section>
      <p className="small">
        Error in {outcome} mostly costs precision, unless the error moves with a regressor (for example, grant recipients over-reporting productivity).
      </p>
      <p className="warn">
        <Icon name="alert" small />
        <span>Noise alone doesn't prove it's too small: outside the classical case the bias can go either way.</span>
      </p>
      <Verdict saved={saved}>
        {x === 'administrative' ? (
          <>
            <b>Recorded administratively:</b> little classical error in {focus} to expect.
          </>
        ) : x !== null ? (
          <>
            <b>Possibly pulled toward zero:</b> classical error in a {x} {focus} shrinks its estimate.
          </>
        ) : null}
      </Verdict>
    </>
  );
}

const CONDITION = [
  { value: 'holds', label: 'Holds' },
  { value: 'fails', label: "Doesn't hold" },
  { value: 'unsure', label: unsure },
] as const;

export function Proxy({ saved, focus, outcome, columns }: { saved: Saved; focus: string; outcome: string; columns: Columns }) {
  const standsFor = useLine('stands-for', text(saved.answers.for) ?? '', (name) => {
    saved.save({ answers: { for: name || null } });
  });
  const chosen = chosenIn(columns, saved.answers.proxy);
  const proxy = chosen?.label ?? null;
  const c1 = pick(saved.answers.c1, ['holds', 'fails', 'unsure'] as const);
  const c2 = pick(saved.answers.c2, ['holds', 'fails', 'unsure'] as const);
  const missing = text(saved.answers.for) ?? 'the missing variable';
  return (
    <>
      <div className="duo">
        <TextField label="Standing in for" placeholder="ability" {...standsFor} />
        <div className="field">
          <span className="field-label">Proxy</span>
          <Select
            label="Proxy column"
            value={chosen?.value ?? NONE}
            options={[{ value: NONE, label: 'No column chosen' }, ...columns.filter((c) => c.label !== focus && c.label !== outcome)]}
            onChange={(next) => {
              saved.save({ answers: { proxy: next === NONE ? null : { column: next } } });
            }}
          />
        </div>
      </div>
      <ProxyDiagram missing={missing} proxy={proxy} focus={focus} outcome={outcome} />
      <div className="duo">
        <Question label="1 · The proxy stays out of the ideal error" value={c1} options={[...CONDITION]} onChange={(next) => { saved.save({ answers: { c1: next } }); }} />
        <Question
          label={`2 · Given the proxy, the other regressors don't predict ${missing}`}
          value={c2}
          options={[...CONDITION]}
          onChange={(next) => {
            saved.save({ answers: { c2: next } });
          }}
        />
      </div>
      <Verdict saved={saved}>
        {proxy === null ? (
          <>
            <b>No proxy in this model.</b> The omitted-variable reasoning stands.
          </>
        ) : c1 === 'holds' && c2 === 'holds' ? (
          <>
            <b>Both conditions hold:</b> with {proxy} in the model, the bias from {missing} goes.
          </>
        ) : c1 === 'fails' || c2 === 'fails' ? (
          <>
            <b>A condition fails:</b> {proxy} shrinks the bias at best.
          </>
        ) : null}
      </Verdict>
    </>
  );
}

const BAD = ['no', 'maybe', 'yes', 'unsure'] as const;
const badOptions = [
  { value: 'no', label: 'No' },
  { value: 'maybe', label: 'Maybe' },
  { value: 'yes', label: 'Yes' },
  { value: 'unsure', label: 'Unsure' },
];

/** added: the controls the card's mark never covered. */
export function BadControls({ saved, focus, outcome, controls, added }: { saved: Saved; focus: string; outcome: string; controls: ControlRow[]; added: string[] }) {
  const answer = (row: ControlRow, question: 'channel' | 'caused') => pick(answersAbout(saved.answers.controls, row.about)[question], BAD);
  const set = (row: ControlRow, question: 'channel' | 'caused', value: string) => {
    saved.save({ answers: (now) => ({ controls: withAnswers(now.controls, row.about, { [question]: value }) }) });
  };
  const said = (row: ControlRow, options: readonly string[]) =>
    (['channel', 'caused'] as const).some((question) => {
      const given = answer(row, question);
      return given !== null && options.includes(given);
    });
  const name = (row: ControlRow) => isolated(row.terms.join(', '), row.terms);
  const doubtful = controls.filter((row) => said(row, ['maybe', 'yes']));
  const debatable = debatableOf(saved.answers);
  const marked = (ref: VariableRef) => debatable.some((d) => sameRef(d, ref));
  // A control the user is unsure of can be marked debatable, which adds the estimate without it to Robustness (5.8).
  const markable = controls.flatMap((row) => (row.ref !== null && (said(row, ['maybe', 'unsure']) || marked(row.ref)) ? [{ row, ref: row.ref }] : []));
  return (
    <>
      {added.length > 0 && <Notice>New since you marked this: {isolated(added.join(', '), added)}. Your other answers are kept.</Notice>}
      <BadControlDiagram focus={focus} outcome={outcome} control={doubtful[0]?.key ?? 'occupation'} />
      {controls.length === 0 ? (
        <p className="small muted">The model has no controls yet.</p>
      ) : (
        <div className="scroll" role="group" aria-label="Bad controls">
          <Table className="bad">
            <thead>
              <tr>
                <Th>Control</Th>
                <Th>A channel?</Th>
                <Th>Caused by {short(outcome)}?</Th>
              </tr>
            </thead>
            <tbody>
              {controls.map((row) => (
                <tr key={row.key}>
                  <Td>
                    <Tip label={name(row)}>
                      <span className="bad-name">{name(row)}</span>
                    </Tip>
                  </Td>
                  {(['channel', 'caused'] as const).map((question) => (
                    <Td key={question}>
                      <Select
                        label={question === 'channel' ? `Is ${name(row)} a channel of ${focus}?` : `Is ${name(row)} caused by ${outcome}?`}
                        value={answer(row, question)}
                        placeholder="Choose"
                        options={badOptions}
                        onChange={(value) => {
                          set(row, question, value);
                        }}
                      />
                    </Td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {markable.length > 0 && (
        <div className="row-wrap">
          {markable.map(({ row, ref }) => (
            <Button
              key={row.key}
              icon="pin"
              aria-pressed={marked(ref)}
              onClick={() => {
                saved.save({
                  answers: (now) => {
                    const others = debatableOf(now).filter((d) => !sameRef(d, ref));
                    return { debatable: marked(ref) ? others : [...others, ref] };
                  },
                });
              }}
            >
              Mark {name(row)} as debatable
            </Button>
          ))}
        </div>
      )}
      <Verdict saved={saved}>
        {doubtful.length > 0 ? (
          <>
            <b>
              {doubtful.length === 1 ? 'One control' : `${formatCount(doubtful.length)} controls`} to think about:
            </b>{' '}
            {doubtful.map(name).join('; ')}.
          </>
        ) : controls.length > 0 && controls.every((row) => answer(row, 'channel') === 'no' && answer(row, 'caused') === 'no') ? (
          <>
            <b>
              No control is a channel of {focus} or caused by {outcome}, as you answered:
            </b>{' '}
            the data can’t test this, so it is your reasoning, not evidence from the data.
          </>
        ) : null}
      </Verdict>
    </>
  );
}
