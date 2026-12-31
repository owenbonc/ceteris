// The Estimand page (5.4): the estimand defined in one place, what is asked on the left and how it is read on the
// right. Pickers store VariableRefs, never names. Model opens once the page is complete, No others on the terms built
// from the variable of interest included; the outcome, the variable of interest, the reading and the expected sign are
// fixed at the first estimate.
import type { Dataset, Estimand, Project, Thread, VariableRef } from '@ceteris/contracts';
import { confirmed, estimated, pageNeeds, sameRef, type PagePart } from '@ceteris/project';
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { actions, useSession } from '../../state';
import { Button, IconButton, Tip, cx } from '../../ui/buttons';
import { DecisionBar, StepBody } from '../../ui/card';
import { Margin, Teach } from '../../ui/explain';
import { attempt } from '../../ui/failure';
import { ChoiceGroup, Select, TextField } from '../../ui/fields';
import { clock, formatCount } from '../../ui/format';
import { InfoLink } from '../../ui/help';
import { Icon, type IconName } from '../../ui/icons';
import { isEnter } from '../../ui/keys';
import { Menu, MenuItem, MenuSeparator } from '../../ui/menu';
import { Cut, Name, isolated } from '../../ui/name';
import { useDraft, usePlaceKey } from '../../ui/place';
import { TermBuilder, VariableDetails, useVariableDetails } from '../../workflows/regression/model/terms';
import { isNumber, variableHint, variablesOf, type Variable } from '../../workflows/regression/model/terms/recipes';
import { datasetLabel } from '../tree';
import { markingNote } from './estimand';
import { OtherTerms, useBuiltTerms } from './OtherTerms';
import './estimand.css';

const SIGNS: { value: NonNullable<Estimand['expected']>['sign']; label: string; icon: IconName }[] = [
  { value: '+', label: 'Positive', icon: 'plus' },
  { value: '-', label: 'Negative', icon: 'minus' },
  { value: '0', label: 'None', icon: 'dashc' },
  { value: '?', label: 'Unsure', icon: 'help' },
];
const READINGS: { value: NonNullable<Estimand['reading']>; label: string }[] = [
  { value: 'causal', label: 'Causal effect' },
  { value: 'association', label: 'Descriptive association' },
];
const PARTS: Record<Exclude<PagePart, 'others'>, string> = { dataset: 'dataset', outcome: 'outcome', focus: 'variable of interest', reading: 'reading', expected: 'expected sign' };
const UNITS = ['person', 'household', 'firm', 'country', 'country-year'];

export function EstimandPage({ threadId }: { threadId: string }) {
  const session = useSession();
  const thread = session?.project.threads.find((t) => t.id === threadId);
  // During a step transition the old route renders for a frame against the new state.
  if (!session || !thread) return null;
  return <Page project={session.project} log={session.log} thread={thread} />;
}

function Page({ project, log, thread }: { project: Project; log: Parameters<typeof markingNote>[1]; thread: Thread }) {
  const place = usePlaceKey();
  const fixed = estimated(project, thread.id);
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  // Once fixed, both variables stay named, whatever their columns' types are now (5.4).
  const variables = dataset ? variablesOf(dataset).filter((v) => fixed || isNumber(v)) : [];
  const names = dataset ? variablesOf(dataset).map((v) => v.name) : [];
  const { estimand } = thread;
  const [building, setBuilding] = useState<'outcome' | 'focus' | null>(null);
  const details = useVariableDetails();

  const save = (change: Parameters<typeof actions.editEstimand>[1]) => actions.editEstimand(thread.id, change);

  const [question, setQuestion, clearQuestion] = useDraft(place, 'question', estimand.text);
  const [unit, setUnit, clearUnit] = useDraft(place, 'unit', estimand.unit ?? '');
  const [why, setWhy, clearWhy] = useDraft(place, 'why', estimand.expected?.why ?? '');
  /** The typed text that differs from now, the estimand as the queue reaches it. */
  const drafts = (now: Estimand): Partial<Estimand> => {
    const text = question.trim();
    return {
      ...(text !== now.text && { text }),
      ...(unit.trim() !== (now.unit ?? '') && { unit: unit.trim() || null }),
      ...(!fixed && now.expected && why.trim() !== (now.expected.why ?? '') && { expected: withWhy(now.expected, why) }),
    };
  };
  // Not told by comparing with the estimand on screen, which lags behind an edit still being saved.
  const typed = useRef(Object.keys(drafts(estimand)).length > 0);
  const typing = (set: (value: string) => void) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    typed.current = true;
    set(event.target.value);
  };
  const saveTyped = async () => {
    typed.current = false;
    await save(drafts).catch((error: unknown) => {
      typed.current = true;
      throw error;
    });
  };
  const commit = () => {
    if (typed.current) attempt(saveTyped());
  };

  // With one dataset in the project, the estimand uses it (5.4).
  const only = project.datasets.length === 1 ? project.datasets[0]?.meta.hash : undefined;
  useEffect(() => {
    if (thread.dataset === null && only) attempt(actions.pickDataset(thread.id, only));
  }, [thread.dataset, thread.id, only]);

  const note = fixed ? null : markingNote(project, log, thread);
  const firstRun = project.runs.find((r) => r.threadId === thread.id);
  const others = project.datasets.filter((d) => d.meta.hash !== thread.dataset);
  const focusName = variables.find((v) => estimand.focus && sameRef(v.ref, estimand.focus))?.name;
  const built = useBuiltTerms(dataset, focusName);
  const needs = pageNeeds(project, thread);
  const done = needs.length === 0;
  const needed = needs.map((part) => (part === 'others' ? `No others, once every term built from ${isolated(focusName ?? '', names)} is listed` : PARTS[part])).join(', ');
  const outcomeVariable = variables.find((v) => estimand.outcome && sameRef(v.ref, estimand.outcome));
  const outcomeName = outcomeVariable?.name;
  const selects = outcomeVariable?.recipe?.kind === 'log' && outcomeVariable.recipe.params.dropNonPositive ? outcomeVariable.recipe.inputs[0] : null;

  const pickDataset = async (hash: string) => {
    const next = project.datasets.find((d) => d.meta.hash === hash);
    await actions.pickDataset(thread.id, hash);
    // A variable the new dataset lacks is cleared, so the page asks for it again.
    const keep = (ref: VariableRef | null) => (ref && next && variablesOf(next).some((v) => isNumber(v) && sameRef(v.ref, ref)) ? ref : null);
    await save((now) => ({ outcome: keep(now.outcome), focus: keep(now.focus) }));
  };

  // The slot stays when empty, so the outcome and the variable of interest keep the same width.
  const detailsButton = (ref: VariableRef | null, name: string | undefined) => (
    <span className="est-details">{ref && name && <IconButton icon="info" size="sm" label={`Details of ${name}`} {...details.trigger(ref)} />}</span>
  );

  return (
    <>
      <div className="est-layout">
        <StepBody className="est-body">
          <div className="est-wrap">
            <Teach>
              An estimand is the quantity you set out to estimate: the coefficient on your variable of interest, for a given outcome, unit of observation and reading.
            </Teach>
            <section className="card est-card" aria-label="Estimand">
              {note && (
                <p className="est-note" role="note">
                  <Icon name={note.icon} small />
                  <span>
                    {note.exploratory && <b>Exploratory. </b>}
                    {note.text} <InfoLink entry="lockrule" />
                  </span>
                </p>
              )}
              <p className="est-note est-fixed muted">
                <Icon name="lock" small />
                <span>
                  {fixed && firstRun
                    ? `Outcome, variable of interest, reading and sign were fixed at the first estimate, ${clock(firstRun.createdAt)}`
                    : 'Outcome, variable of interest, reading and sign are fixed at the first estimate'}{' '}
                  <InfoLink entry="question" />
                </span>
              </p>
              <div className="est-col">
                <TextField
                  label="Question"
                  className="est-question"
                  value={question}
                  placeholder="What is the effect of education on wages?"
                  onChange={typing(setQuestion)}
                  onBlur={commit}
                  onKeyDown={(event) => {
                    if (isEnter(event)) commit();
                  }}
                />
                <div className="est-row est-dataset">
                  <div className="field">
                    <span className="field-label" id={`${thread.id}-dataset`}>
                      Dataset
                    </span>
                    {fixed || project.datasets.length === 1 || !dataset ? (
                      dataset ? (
                        <Fixed lock={fixed} labelledBy={`${thread.id}-dataset`}>
                          <span className="nm">{datasetLabel(dataset.meta)}</span>
                          <span className="muted small">
                            {formatCount(dataset.meta.rows)} rows{project.datasets.length === 1 ? ' · the only dataset in this project' : ''}
                          </span>
                        </Fixed>
                      ) : (
                        <Select label="Dataset" value={null} placeholder="Choose a dataset" options={datasetOptions(project)} onChange={(hash) => { attempt(pickDataset(hash)); }} />
                      )
                    ) : (
                      <Select label="Dataset" value={dataset.meta.hash} options={datasetOptions(project)} onChange={(hash) => { attempt(pickDataset(hash)); }} />
                    )}
                  </div>
                  {done && dataset && others.length > 0 && <AskElsewhere thread={thread} others={others} />}
                </div>
                <div className="est-row">
                  <div className="field">
                    <span className="field-label" id={`${thread.id}-outcome`}>
                      Outcome (y)
                    </span>
                    <div className="est-pick-row">
                      {fixed ? (
                        <FixedVariable names={names} variables={variables} value={estimand.outcome} labelledBy={`${thread.id}-outcome`} />
                      ) : (
                        <VariablePicker
                          label="Outcome"
                          names={names}
                          variables={variables.filter((v) => !estimand.focus || !sameRef(v.ref, estimand.focus))}
                          value={estimand.outcome}
                          onChange={(outcome) => { attempt(save({ outcome })); }}
                          onBuild={dataset ? () => { setBuilding('outcome'); } : undefined}
                        />
                      )}
                      {detailsButton(estimand.outcome, outcomeName)}
                    </div>
                    {selects && (
                      <p className="build-warn small" role="note">
                        <Icon name="alert" small />
                        <span>
                          <Name among={names}>{outcomeName ?? ''}</Name> leaves out the rows where <Name among={names}>{selects}</Name> is zero or less: as the outcome, that selects the sample on y.
                        </span>
                        <InfoLink entry="logs" />
                      </p>
                    )}
                  </div>
                  <div className="field">
                    <span className="field-label" id={`${thread.id}-focus`}>
                      Variable of interest
                    </span>
                    <div className="est-pick-row">
                      {fixed ? (
                        <FixedVariable names={names} variables={variables} value={estimand.focus} labelledBy={`${thread.id}-focus`} />
                      ) : (
                        <VariablePicker
                          label="Variable of interest"
                          names={names}
                          variables={variables.filter((v) => !estimand.outcome || !sameRef(v.ref, estimand.outcome))}
                          value={estimand.focus}
                          onChange={(focus) => { attempt(save({ focus })); }}
                          onBuild={dataset ? () => { setBuilding('focus'); } : undefined}
                        />
                      )}
                      {detailsButton(estimand.focus, focusName)}
                    </div>
                  </div>
                </div>
                <TextField
                  label="Unit of observation"
                  value={unit}
                  placeholder="person, firm, country…"
                  list={`${thread.id}-units`}
                  onChange={typing(setUnit)}
                  onBlur={commit}
                  onKeyDown={(event) => {
                    if (isEnter(event)) commit();
                  }}
                />
                <datalist id={`${thread.id}-units`}>
                  {UNITS.map((u) => (
                    <option key={u} value={u} />
                  ))}
                </datalist>
              </div>
              <div className="est-col">
                <div className="field">
                  <span className="field-label est-label">
                    <span id={`${thread.id}-reading`}>Reading</span> <InfoLink entry="question" />
                  </span>
                  {fixed && estimand.reading ? (
                    <Fixed lock labelledBy={`${thread.id}-reading`}>
                      {READINGS.find((r) => r.value === estimand.reading)?.label}
                    </Fixed>
                  ) : (
                    <ChoiceGroup label="Reading" value={estimand.reading} options={READINGS} onChange={(reading) => { attempt(save({ reading })); }} />
                  )}
                </div>
                <div className="field">
                  <span className="field-label est-label">
                    {focusName ? (
                      <span className="est-sign">
                        Expected sign of <Name>{focusName}</Name>
                      </span>
                    ) : (
                      'Expected sign'
                    )}{' '}
                    <InfoLink entry="question" />
                  </span>
                  {fixed && estimand.expected ? (
                    <Fixed lock>
                      <Icon name={SIGNS.find((s) => s.value === estimand.expected?.sign)?.icon ?? 'help'} small />
                      {SIGNS.find((s) => s.value === estimand.expected?.sign)?.label}
                    </Fixed>
                  ) : (
                    <ChoiceGroup
                      label={`Expected sign${focusName ? ` of ${focusName}` : ''}`}
                      value={estimand.expected?.sign ?? null}
                      options={SIGNS.map((s) => ({
                        value: s.value,
                        label: (
                          <>
                            <Icon name={s.icon} small />
                            {s.label}
                          </>
                        ),
                      }))}
                      onChange={(sign) => { attempt(save({ expected: withWhy({ sign, at: new Date().toISOString() }, why) })); }}
                    />
                  )}
                </div>
                <label className="field">
                  <span className="field-label">
                    Why <span className="est-optional">(optional)</span>
                  </span>
                  {fixed ? (
                    <Fixed lock>{estimand.expected?.why ?? <span className="muted">No reason given</span>}</Fixed>
                  ) : (
                    <textarea
                      className="field-input est-why"
                      value={why}
                      placeholder="In a line: why you expect it"
                      onChange={typing(setWhy)}
                      onBlur={commit}
                    />
                  )}
                </label>
              </div>
              {dataset && estimand.focus && focusName !== undefined && (
                <OtherTerms dataset={dataset} thread={thread} focus={focusName} focusRef={estimand.focus} names={names} built={built} asks={!confirmed(thread)} />
              )}
            </section>
          </div>
        </StepBody>
        <Margin>
          <Teach title="An estimand">
            {focusName && outcomeName ? (
              <>
                is the quantity you set out to estimate: here, the coefficient on <Name among={names}>{focusName}</Name> in a model of <Name among={names}>{outcomeName}</Name>
                {estimand.unit ? `, per ${estimand.unit}` : ''}
                {estimand.reading ? `, read as ${estimand.reading === 'causal' ? 'causal' : 'a descriptive association'}` : ''}.
              </>
            ) : (
              'is the quantity you set out to estimate: the coefficient on your variable of interest, for a given outcome, unit and reading.'
            )}
          </Teach>
          <Teach title="Ask first">
            Say what you are asking before you build anything. The outcome, the variable of interest, the reading and the sign you expect are fixed at your first estimate, so the test you run later is a test of what you set out to ask.
          </Teach>
          <Teach title="A built term as the variable of interest">
            A question about a difference between groups, such as whether the return to education is higher for women, is about an interaction. Build educ × female here, so the expected sign belongs to that coefficient from the start.
          </Teach>
          <Teach title="The reading">A causal reading needs the exogeneity reasoning in Check. An association needs less, and the report says so.</Teach>
          {note?.exploratory && (
            <Teach title="Planned or exploratory">
              An estimand is planned when its question, outcome and variable of interest were set before the result of any other estimand on its dataset was seen. One set, or changed, after you saw a result may have been prompted by it: checking twelve subgroups at 5 percent finds at least one "significant" by chance about half the time. To test a lead as planned, add data you have not looked at and use Ask on another dataset.
            </Teach>
          )}
        </Margin>
      </div>
      <DecisionBar
        back={
          fixed && (
            <Button icon="plus" onClick={() => { attempt(actions.newEstimand(estimand.text, thread.dataset)); }}>
              Change in a new estimand
            </Button>
          )
        }
      >
        <Button
          variant="primary"
          trailingIcon="arrowr"
          off={done ? null : `Still needed: ${needed}`}
          onClick={() => {
            attempt(
              (async () => {
                await saveTyped();
                // Text typed while that was being saved stays in its field.
                if (!typed.current) {
                  clearQuestion();
                  clearUnit();
                  clearWhy();
                }
                await actions.reach({ screen: 'estimand', threadId: thread.id, step: 'model' });
              })(),
            );
          }}
        >
          Next: Model
        </Button>
      </DecisionBar>
      {building && dataset && (
        <TermBuilder
          dataset={dataset.meta.hash}
          use={{ as: building, other: building === 'outcome' ? estimand.focus : estimand.outcome }}
          onClose={() => { setBuilding(null); }}
          onDone={(ref) => {
            // A save can end after this builder was closed and the other opened.
            setBuilding((now) => (now === building ? null : now));
            attempt(save({ [building]: ref }));
          }}
        />
      )}
      {details.shown && dataset && <VariableDetails dataset={dataset.meta.hash} variable={details.shown.variable} anchor={details.shown.anchor} onClose={details.close} />}
    </>
  );
}

const withWhy = (expected: NonNullable<Estimand['expected']>, why: string): NonNullable<Estimand['expected']> => {
  const text = why.trim();
  return text ? { sign: expected.sign, why: text, at: expected.at } : { sign: expected.sign, at: expected.at };
};

const datasetOptions = (project: Project) => project.datasets.map((d) => ({ value: d.meta.hash, label: datasetLabel(d.meta), hint: `${formatCount(d.meta.rows)} rows` }));

/** A value fixed since the first estimate, or the only one there is: shown, not picked. */
function Fixed({ lock, labelledBy, children }: { lock: boolean; labelledBy?: string; children: ReactNode }) {
  return (
    <div className={cx('est-fixed-value', lock && 'est-locked')} role={labelledBy ? 'group' : undefined} aria-labelledby={labelledBy}>
      {children}
      {lock && <Icon name="lock" small className="est-lock" />}
    </div>
  );
}

function FixedVariable({ names, variables, value, labelledBy }: { names: string[]; variables: Variable[]; value: VariableRef | null; labelledBy: string }) {
  const found = value && variables.find((v) => sameRef(v.ref, value));
  return (
    <Fixed lock labelledBy={labelledBy}>
      {found ? <Chosen variable={found} names={names} /> : 'Not in this dataset'}
    </Fixed>
  );
}

/** The variable a field holds, its name cut where the field is too narrow, once its hint has given way. */
const Chosen = ({ variable, names }: { variable: Variable; names: string[] }) => (
  <span className="est-chosen" title={variable.name}>
    <Cut name={variable.name} among={names} />
    <span className="muted small nm">{variableHint(variable)}</span>
  </span>
);

/** A column or built term as a VariableRef, from a menu that lists columns, then built terms, then Build a term. */
function VariablePicker({ label, names, variables, value, onChange, onBuild }: { label: string; names: string[]; variables: Variable[]; value: VariableRef | null; onChange: (ref: VariableRef) => void; onBuild?: () => void }) {
  const chosen = value && variables.find((v) => sameRef(v.ref, value));
  const columns = variables.filter((v) => v.kind !== 'built');
  const built = variables.filter((v) => v.kind === 'built');
  const item = (v: Variable) => (
    <MenuItem key={JSON.stringify(v.ref)} onClick={() => { onChange(v.ref); }}>
      <span>
        {v.name} <span className="muted small">{variableHint(v)}</span>
      </span>
    </MenuItem>
  );
  return (
    <Menu
      label={label}
      trigger={
        <button type="button" className="select est-pick" aria-label={chosen ? `${label}: ${chosen.name}` : `${label}: choose a variable`}>
          {chosen ? (
            <Chosen variable={chosen} names={names} />
          ) : (
            <span className="muted">Choose a variable</span>
          )}
          <Icon name="chevd" small />
        </button>
      }
    >
      <div className="est-menu-list">
        <div className="menu-head" role="presentation">
          Columns
        </div>
        {columns.map(item)}
        {built.length > 0 && (
          <>
            <div className="menu-head" role="presentation">
              Built terms
            </div>
            {built.map(item)}
          </>
        )}
      </div>
      {onBuild && (
        <>
          <MenuSeparator />
          <MenuItem icon="plus" hint="A log, power, interaction, dummies or a rescaled column" onClick={onBuild}>
            Build a term
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

/** Ask on another dataset (5.4): copies the estimand onto one of the project's other datasets, matching variables by name. */
function AskElsewhere({ thread, others }: { thread: Thread; others: Dataset[] }) {
  const ask = (hash: string) => { attempt(actions.askOnAnotherDataset(thread.id, hash)); };
  const [one] = others;
  if (others.length === 1 && one) {
    return (
      <Tip label={`Copies this estimand onto ${datasetLabel(one.meta)} as a new estimand. Variables are matched by name`}>
        <Button icon="copy" onClick={() => { ask(one.meta.hash); }}>
          Ask on another dataset
        </Button>
      </Tip>
    );
  }
  return (
    <Menu label="Ask on another dataset" trigger={<Button icon="copy" trailingIcon="chevd">Ask on another dataset</Button>}>
      {others.map((d) => (
        <MenuItem key={d.meta.hash} hint={`${formatCount(d.meta.rows)} rows`} onClick={() => { ask(d.meta.hash); }}>
          {datasetLabel(d.meta)}
        </MenuItem>
      ))}
    </Menu>
  );
}
