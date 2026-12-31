// The five builds of 5.5 as one form: the builder shows it under its tabs, and the details card shows one kind of it to
// change a built variable's recipe. It makes a recipe, never a column of numbers, and the engine checks it first.
import type { Cell, Dataset, Project, TermRecipe, VariableRef } from '@ceteris/contracts';
import { builtFrom, datasetColumns, panelNow, refOf, sameRef, sameValue, termNames } from '@ceteris/project';
import { useEffect, useId, useState } from 'react';
import { plainMessage, whileOpen } from '../../../../state';
import { Button, IconButton } from '../../../../ui/buttons';
import { Chip, Notice, Skeleton } from '../../../../ui/card';
import { Teach } from '../../../../ui/explain';
import { ChoiceGroup, Select, TextField } from '../../../../ui/fields';
import { InfoLink } from '../../../../ui/help';
import { Icon } from '../../../../ui/icons';
import { Menu, MenuItem } from '../../../../ui/menu';
import { formatCount } from '../../../../ui/format';
import { periodSet } from '../panel';
import { categoriesOf, frameOf, groupCounts, refusedRows } from './frame';
import {
  MANY_DUMMIES,
  blankDraft,
  draftOf,
  dummiesRecipe,
  dummyNames,
  existingVariable,
  groupKey,
  groupText,
  groupsOf,
  inputsFor,
  interactionKind,
  nameProblem,
  plainName,
  rescaleNote,
  rescaleShort,
  singleRecipe,
  suggestName,
  takenNames,
  variablesOf,
  type Draft,
  type Kind,
  type Variable,
} from './recipes';

type Single = Exclude<Draft, { kind: 'dummies' }>;
type Dummies = Extract<Draft, { kind: 'dummies' }>;

/** Rows per group of a dummies draft, once the engine has counted them; empty groups make no dummy. */
type Groups = { state: 'idle' } | { state: 'loading' } | { state: 'many'; count: number } | { state: 'ready'; groups: { values: Cell[]; rows: number }[] } | { state: 'failed'; message: string };

/** What the variable is built as on the Estimand page; other: the variable its other picker holds, which can't be both. */
export type EstimandUse = { as: 'outcome' | 'focus'; other: VariableRef | null };
export const USES = { outcome: 'outcome', focus: 'variable of interest' } as const;
/** Why an existing variable can't be used as asked, or null. */
const heldByOther = (use: EstimandUse | undefined, name: string, ref: VariableRef) =>
  use?.other && sameRef(use.other, ref) ? `${name} is already the ${USES[use.as === 'outcome' ? 'focus' : 'outcome']}.` : null;

const newId = () => crypto.randomUUID();

/** The names of the variables the estimands on this dataset use as their outcome, or as their variable of interest. */
function estimandNames(project: Project, dataset: Dataset, field: 'outcome' | 'focus'): Set<string> {
  const refs = project.threads.filter((t) => t.dataset === dataset.meta.hash).flatMap((t) => t.estimand[field] ?? []);
  return new Set(variablesOf(dataset).filter((v) => refs.some((ref) => sameRef(ref, v.ref))).map((v) => v.name));
}

/** The variables of interest of the estimands on this dataset and every term built from them, however indirectly (rule 5). */
function focusTerms(project: Project, dataset: Dataset): Set<string> {
  const built = datasetColumns(dataset, dataset.clean);
  return new Set([...estimandNames(project, dataset, 'focus')].flatMap((focus) => [...builtFrom(focus, dataset.terms, built)]));
}

const rowCount = (rows: number) => `${formatCount(rows)} row${rows === 1 ? '' : 's'}`;
const pickOptions = (variables: Variable[]) => variables.map((v) => ({ value: v.name, label: v.name, ...(v.description ? { hint: v.description } : {}) }));

export function BuildForm({
  project,
  dataset,
  kind,
  editing,
  submitLabel,
  submitIcon = 'plus',
  use,
  onSubmit,
  onExisting,
  onLevels,
}: {
  project: Project;
  dataset: Dataset;
  kind: Kind;
  /**
   * The recipe being changed: the form starts from it and saves a new recipe under a new id and a name of its own (5.5).
   * goes: the old recipe is removed once the new one is saved, so its names are free.
   */
  editing?: { recipe: TermRecipe; goes: boolean };
  submitLabel: string;
  submitIcon?: 'plus' | 'check';
  /** Built for the estimand: a dummy set asks which of its dummies that is. */
  use?: EstimandUse;
  /** Saves the checked recipe, with the dummy chosen for the estimand; a failure shows under the form. */
  onSubmit: (recipe: TermRecipe, dummy?: string) => Promise<void>;
  /** Uses the variable the recipe already is, built earlier or loaded with that recipe, instead of a copy (5.5). */
  onExisting?: (variable: VariableRef) => void;
  /** Keep the variable in levels: the log is refused and nothing is built. */
  onLevels: () => void;
}) {
  const [drafts, setDrafts] = useState<Partial<Record<Kind, Draft>>>(() => (editing ? { [editing.recipe.kind]: draftOf(editing.recipe) } : {}));
  const time = panelNow(dataset)?.time ?? null;
  // On a panel with a time column, Dummies opens on the period dummies (P2.2).
  const blank = blankDraft(kind);
  const draft = drafts[kind] ?? (blank.kind === 'dummies' && time !== null && !use ? { ...blank, inputs: [time] } : blank);
  const update = (next: Draft) => {
    setDrafts((all) => ({ ...all, [next.kind]: next }));
  };
  const variables = variablesOf(dataset);
  const taken = takenNames(dataset, editing?.goes ? termNames(editing.recipe) : []);
  const unchanged = editing !== undefined && sameValue(draft, draftOf(editing.recipe));
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function submit(recipe: TermRecipe, dummy?: string) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const terms = [...dataset.terms.filter((r) => !(editing?.goes && r.id === editing.recipe.id)), recipe];
      await whileOpen(frameOf(dataset, terms));
      await whileOpen(onSubmit(recipe, dummy));
    } catch (error) {
      setFailure(plainMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const body =
    draft.kind === 'dummies' ? (
      <DummiesForm
        dataset={dataset}
        draft={draft}
        time={time}
        editing={editing !== undefined}
        variables={variables}
        taken={taken}
        note={editing?.recipe.note}
        busy={busy}
        unchanged={unchanged}
        submitLabel={submitLabel}
        submitIcon={submitIcon}
        use={use}
        onChange={update}
        onSubmit={(recipe, dummy) => void submit(recipe, dummy)}
        onExisting={onExisting}
        onLevels={onLevels}
      />
    ) : (
      <SingleForm
        project={project}
        dataset={dataset}
        draft={draft}
        variables={variables}
        taken={taken}
        typed={typed}
        note={editing?.recipe.note}
        busy={busy}
        unchanged={unchanged}
        submitLabel={submitLabel}
        submitIcon={submitIcon}
        use={use}
        onChange={update}
        onName={setTyped}
        onSubmit={(recipe) => void submit(recipe)}
        onExisting={onExisting}
        onLevels={onLevels}
      />
    );
  return (
    <div className="build-form">
      {body}
      {failure && <Notice>{failure}</Notice>}
    </div>
  );
}

/** busy: the variable is being made; unchanged: an edit that changes nothing, which has nothing to submit. */
type SubmitState = { busy: boolean; unchanged: boolean };
const MAKING = 'Making the variable…';
const UNCHANGED = 'Nothing has changed yet.';

function SingleForm({
  project,
  dataset,
  draft,
  variables,
  taken,
  typed,
  note,
  busy,
  unchanged,
  submitLabel,
  submitIcon,
  use,
  onChange,
  onName,
  onSubmit,
  onExisting,
  onLevels,
}: SubmitState & {
  project: Project;
  dataset: Dataset;
  draft: Single;
  variables: Variable[];
  taken: ReadonlySet<string>;
  typed: string | null;
  note: string | undefined;
  submitLabel: string;
  submitIcon: 'plus' | 'check';
  use: EstimandUse | undefined;
  onChange: (draft: Draft) => void;
  onName: (name: string) => void;
  onSubmit: (recipe: TermRecipe) => void;
  onExisting: ((variable: VariableRef) => void) | undefined;
  onLevels: () => void;
}) {
  const options = pickOptions(inputsFor(draft.kind, variables));
  const name = typed ?? suggestName(draft, taken);
  const problem = nameProblem(name, taken);
  const refused = useRefusedRows(dataset, draft.kind === 'log' ? draft.input : null);
  const logRefused = draft.kind === 'log' && typeof refused === 'number';
  const recipe = singleRecipe(draft, newId(), name, note);
  const existing = onExisting && recipe && existingVariable(recipe, dataset);
  const hidden = focusTerms(project, dataset);
  const isOutcome = draft.kind === 'log' && draft.input !== null && estimandNames(project, dataset, 'outcome').has(draft.input);
  const asOutcome = use?.as === 'outcome';

  const fields = (() => {
    switch (draft.kind) {
      case 'log':
        return (
          <div className="build-row">
            <span>log of</span>
            <Select label="Variable to log" value={draft.input} placeholder="Choose a variable" options={options} onChange={(input) => { onChange({ ...draft, input, dropNonPositive: false }); }} />
          </div>
        );
      case 'power':
        return (
          <div className="build-row">
            <ChoiceGroup
              label="Power"
              value={String(draft.power) as '2' | '3'}
              options={[
                { value: '2', label: 'Square' },
                { value: '3', label: 'Cube' },
              ]}
              onChange={(power) => { onChange({ ...draft, power: power === '2' ? 2 : 3 }); }}
            />
            <span>of</span>
            <Select label="Variable to raise to the power" value={draft.input} placeholder="Choose a variable" options={options} onChange={(input) => { onChange({ ...draft, input }); }} />
          </div>
        );
      case 'interaction': {
        const [a, b] = draft.inputs.map((n) => variables.find((v) => v.name === n));
        return (
          <div className="build-row">
            <Select label="First variable" value={draft.inputs[0]} placeholder="Choose a variable" options={options} onChange={(first) => { onChange({ ...draft, inputs: [first, draft.inputs[1]] }); }} />
            <span aria-hidden="true">×</span>
            <Select label="Second variable" value={draft.inputs[1]} placeholder="Choose a variable" options={options.filter((o) => o.value !== draft.inputs[0])} onChange={(second) => { onChange({ ...draft, inputs: [draft.inputs[0], second] }); }} />
            {a && b && <span className="small muted">{interactionKind(a, b)}</span>}
          </div>
        );
      }
      case 'rescale': {
        const factor = Number(draft.factor);
        return (
          <div className="build-row">
            <Select label="Variable to rescale" value={draft.input} placeholder="Choose a variable" options={options} onChange={(input) => { onChange({ ...draft, input }); }} />
            <span aria-hidden="true">×</span>
            <input
              className="field-input build-factor tn"
              inputMode="decimal"
              aria-label="Multiply by"
              placeholder="100"
              value={draft.factor}
              onChange={(event) => { onChange({ ...draft, factor: event.target.value }); }}
            />
            {draft.input && recipe && <span className="small muted">{rescaleShort(factor)}</span>}
          </div>
        );
      }
    }
  })();

  // Its result waits for the lock when it is built from a variable of interest, however indirectly (rule 5).
  const builtFromFocus = recipe?.inputs.find((input) => hidden.has(input));
  return (
    <>
      {fields}
      {draft.kind === 'log' && refused === 'checking' && <Skeleton width="60%" />}
      {!existing && draft.kind === 'log' && logRefused && !draft.dropNonPositive && draft.input && (
        <LogRefused input={draft.input} rows={refused} outcome={asOutcome ? 'As the outcome' : isOutcome ? `${draft.input} is an outcome` : null} onLeaveOut={() => { onChange({ ...draft, dropNonPositive: true }); }} onLevels={onLevels} />
      )}
      {draft.kind === 'log' && logRefused && draft.dropNonPositive && draft.input && (
        <p className="small">
          Leaves out the {rowCount(refused)} where {draft.input} is zero or less.
          {(asOutcome || isOutcome) && <b> As the outcome, that selects the sample on y.</b>}
        </p>
      )}
      {draft.kind === 'rescale' && draft.input && recipe && <Teach title="How the coefficient changes">{rescaleNote(draft.input, Number(draft.factor))}</Teach>}
      {builtFromFocus && (
        <p className="build-note small">
          <Icon name="lock" small />
          Built from {builtFromFocus}: its result waits for the lock
          <InfoLink entry="lockrule" />
        </p>
      )}
      {existing && (
        <div className="build-submit">
          <p className="build-note small" role="status">
            <Icon name="check" small />
            Already exists as <b>{existing.name}</b>
          </p>
          <Button variant="primary" icon={submitIcon} off={heldByOther(use, existing.name, existing.ref)} onClick={() => { onExisting(existing.ref); }}>
            {submitLabel}
          </Button>
        </div>
      )}
      {/* Drawn once the recipe can be made (Show it when it's needed). */}
      {!existing && recipe && !(logRefused && !draft.dropNonPositive) && (
        <div className="build-submit">
          <TextField
            label="Name"
            className="build-name"
            value={name}
            spellCheck={false}
            autoComplete="off"
            description={typed === null && name ? 'Suggested from the recipe' : undefined}
            error={problem}
            onChange={(event) => { onName(event.target.value.trim()); }}
          />
          <Button variant="primary" icon={submitIcon} off={busy ? MAKING : unchanged ? UNCHANGED : (problem ?? (refused === 'checking' ? 'Checking for values of zero or less' : null))} onClick={() => { onSubmit(recipe); }}>
            {submitLabel}
          </Button>
        </div>
      )}
    </>
  );
}

/** The rows a log of the input would refuse: checking while the engine looks, then a count or null. */
function useRefusedRows(dataset: Dataset, input: string | null): number | null | 'checking' {
  const [found, setFound] = useState<{ input: string; rows: number | null } | null>(null);
  useEffect(() => {
    if (!input) return;
    let live = true;
    refusedRows(dataset, input).then(
      (rows) => { if (live) setFound({ input, rows }); },
      () => { if (live) setFound({ input, rows: null }); },
    );
    return () => { live = false; };
  }, [dataset, input]);
  if (!input) return null;
  return found?.input === input ? found.rows : 'checking';
}

/** A log of zero or negative values is refused with the two ways on (5.5); there is no log of x plus a constant. outcome: how the log bears on an outcome, when it does. */
function LogRefused({ input, rows, outcome, onLeaveOut, onLevels }: { input: string; rows: number; outcome: string | null; onLeaveOut: () => void; onLevels: () => void }) {
  return (
    <div className="log-refused">
      <p className="build-warn" role="alert">
        <Icon name="alert" small />
        <b>
          {rowCount(rows)} {rows === 1 ? 'has' : 'have'} {input} of zero or less: no log.
        </b>
        <InfoLink entry="logs" />
      </p>
      <Teach title="Why no log here">
        The log of zero or a negative number isn't defined. Adding a constant first (log of {input} plus 1) gives results that depend on that constant and on the units, so Ceteris doesn't offer it.
      </Teach>
      <div className="log-options">
        <button type="button" className="log-option" onClick={onLeaveOut}>
          <Icon name="x" />
          <span>
            <b>Leave {rows === 1 ? 'that' : `those ${formatCount(rows)}`} row{rows === 1 ? '' : 's'} out</b>
            <span className="small muted">{outcome ? `${outcome}: leaving rows out selects the sample on y` : `Only rows where ${input} is above zero`}</span>
          </span>
          <Icon name="chev" small />
        </button>
        <button type="button" className="log-option" onClick={onLevels}>
          <Icon name="check" />
          <span>
            <b>Keep {input} in levels</b>
            <span className="small muted">As it is, perhaps with its square</span>
          </span>
          <Icon name="chev" small />
        </button>
      </div>
    </div>
  );
}

function DummiesForm({
  dataset,
  draft,
  time,
  editing,
  variables,
  taken,
  note,
  busy,
  unchanged,
  submitLabel,
  submitIcon,
  use,
  onChange,
  onSubmit,
  onExisting,
  onLevels,
}: SubmitState & {
  dataset: Dataset;
  draft: Dummies;
  /** The declared panel's time column, whose dummies are the period dummies. */
  time: string | null;
  editing: boolean;
  variables: Variable[];
  taken: ReadonlySet<string>;
  note: string | undefined;
  submitLabel: string;
  submitIcon: 'plus' | 'check';
  use: EstimandUse | undefined;
  onChange: (draft: Draft) => void;
  onSubmit: (recipe: TermRecipe, dummy?: string) => void;
  onExisting: ((variable: VariableRef) => void) | undefined;
  onLevels: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const groups = useGroups(dataset, draft.inputs, confirmed);
  const addable = inputsFor('dummies', variables, time).filter((v) => !draft.inputs.includes(v.name));
  const one = draft.inputs.length === 1 ? variables.find((v) => v.name === draft.inputs[0]) : undefined;
  // One binary column is already its own dummy: dummies come from a categorical column or from combinations.
  const needsMore = draft.inputs.length === 0 || (one?.kind === 'binary' && one.name !== time);
  const tableId = useId();

  const ready = groups.state === 'ready' ? groups.groups : [];
  // The period dummies are one set: a period that has a dummy already, the file's or one made before, keeps it.
  const isPeriods = time !== null && draft.inputs.length === 1 && draft.inputs[0] === time;
  const set = isPeriods ? periodSet(dataset, ready.flatMap((g) => g.values)) : null;
  const held = new Map(set?.dummies.filter((d) => d.inFile || !editing).map((d) => [groupKey([d.value]), d]));
  const base = draft.base && ready.some((g) => groupKey(g.values) === groupKey(draft.base ?? [])) ? draft.base : (ready[0]?.values ?? null);
  const names = dummyNames(draft.inputs, ready.map((g) => g.values), draft.names, taken);
  const nameOf = (values: Cell[]) => names[groupKey(values)] ?? '';
  const dummies = ready.filter((g) => base && groupKey(g.values) !== groupKey(base));
  const toMake = dummies.filter((g) => !held.has(groupKey(g.values)));
  const problems = new Map(
    toMake.map((g) => {
      const name = nameOf(g.values);
      const twice = toMake.filter((other) => nameOf(other.values) === name).length > 1;
      return [groupKey(g.values), nameProblem(name, taken) ?? (twice ? `Two dummies are called ${name}.` : null)];
    }),
  );
  // The set as the tray will name it (P2.2): a lone period dummy by its own name.
  const [lone] = isPeriods && dummies.length === 1 ? dummies : [];
  const setName = lone ? (held.get(groupKey(lone.values))?.name ?? nameOf(lone.values)) : set && set.dummies.length > 1 ? set.name : plainName(draft.inputs.join('_'));
  // The dummy chosen for the estimand, while it is still one of the set's dummies.
  const picked = dummies.find((g) => groupKey(g.values) === chosen);
  const heldPicked = picked && held.get(groupKey(picked.values));
  const pickedRef = heldPicked && refOf(heldPicked.name, dataset.meta.columns, dataset.clean, dataset.terms);
  const missing = dummies.length === 0 ? 'Every row is in the base group.' : use && !picked ? 'Pick one in the table' : heldPicked && pickedRef ? heldByOther(use, heldPicked.name, pickedRef) : null;
  const off = busy ? MAKING : unchanged ? UNCHANGED : ([...problems.values()].find((problem) => problem !== null) ?? missing);
  const recipe = (rows: { values: Cell[] }[], chosenBase: Cell[]) =>
    dummiesRecipe({ id: newId(), inputs: draft.inputs, groups: rows.map((g) => g.values), base: chosenBase, names, newId, note });

  return (
    <>
      <div className="build-row">
        <span>From</span>
        {draft.inputs.map((input) => (
          <Chip key={input} className="chip-on">
            {input}
            <IconButton
              icon="x"
              size="sm"
              label={`Remove ${input}`}
              onClick={() => {
                setConfirmed(false);
                onChange({ ...draft, inputs: draft.inputs.filter((i) => i !== input), base: null });
              }}
            />
          </Chip>
        ))}
        {addable.length > 0 && (
          <Menu label="Add a column" trigger={<IconButton icon="plus" label={draft.inputs.length === 0 ? 'Choose a column' : 'Add a column'} />}>
            {addable.map((v) => (
              <MenuItem
                key={v.name}
                hint={v.description}
                onClick={() => {
                  setConfirmed(false);
                  onChange({ ...draft, inputs: [...draft.inputs, v.name], base: null });
                }}
              >
                {v.name}
              </MenuItem>
            ))}
          </Menu>
        )}
        {isPeriods && <span className="small muted">period dummies</span>}
      </div>
      <Teach title="Dummies">
        One 0/1 variable per group, except the base group, which is left out so the dummies aren't collinear with the constant. Each coefficient compares its group with the base group.
      </Teach>
      {needsMore && draft.inputs.length > 0 && <p className="small muted">{draft.inputs[0]} is already a dummy. Add another column to make dummies from their combinations.</p>}
      {!needsMore && groups.state === 'loading' && (
        <div className="stack" aria-busy="true">
          <Skeleton width="80%" />
          <Skeleton width="60%" />
          <Skeleton width="70%" />
        </div>
      )}
      {!needsMore && groups.state === 'failed' && <Notice>{groups.message}</Notice>}
      {!needsMore && groups.state === 'many' && (
        <div className="stack">
          <p className="build-warn" role="alert">
            <Icon name="alert" small />
            <span>
              <b>
                {draft.inputs.join(' and ')} {draft.inputs.length === 1 ? 'has' : 'have'} {formatCount(groups.count)} {draft.inputs.length === 1 ? 'categories' : 'combinations'}.
              </b>{' '}
              Make {formatCount(groups.count - 1)} dummies?
            </span>
          </p>
          <div className="build-submit">
            <Button onClick={onLevels}>Leave it out</Button>
            <Button variant="primary" onClick={() => { setConfirmed(true); }}>
              Make {formatCount(groups.count - 1)} dummies
            </Button>
          </div>
        </div>
      )}
      {!needsMore && groups.state === 'ready' && base && (
        <>
          <div className="build-table-wrap">
            <table className="tbl build-table" aria-labelledby={tableId}>
              <caption id={tableId} className="small muted">
                Base group: {groupText(draft.inputs, base)}
              </caption>
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Name</th>
                  <th className="num">Rows</th>
                  {use && <th className="build-focus">{use.as === 'outcome' ? 'Outcome' : 'Variable of interest'}</th>}
                </tr>
              </thead>
              <tbody>
                {ready.map((g, row) => {
                  const key = groupKey(g.values);
                  const isBase = key === groupKey(base);
                  const problem = problems.get(key) ?? null;
                  const own = held.get(key);
                  return (
                    <tr key={key}>
                      <td>{groupText(draft.inputs, g.values)}</td>
                      <td>
                        {isBase ? (
                          <Chip>Base group</Chip>
                        ) : own ? (
                          <span className="build-held">
                            <span className="nm" title={own.name}>
                              {own.name}
                            </span>
                            <span className="small muted">{own.inFile ? 'in the file' : 'already made'}</span>
                          </span>
                        ) : (
                          <div className="build-dummy">
                            <input
                              className="field-input build-dummy-name"
                              value={nameOf(g.values)}
                              spellCheck={false}
                              autoComplete="off"
                              aria-label={`Name of the dummy for ${groupText(draft.inputs, g.values)}`}
                              aria-invalid={problem ? true : undefined}
                              aria-describedby={problem ? `${tableId}-${String(row)}` : undefined}
                              onChange={(event) => { onChange({ ...draft, base, names: { ...draft.names, [key]: event.target.value.trim() } }); }}
                            />
                            {!isPeriods && <IconButton icon="flag" size="sm" label={`Make ${groupText(draft.inputs, g.values)} the base group`} onClick={() => { onChange({ ...draft, base: g.values }); }} />}
                            {problem && (
                              <span className="field-error" id={`${tableId}-${String(row)}`} role="status">
                                {problem}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="num tn">{formatCount(g.rows)}</td>
                      {use && (
                        <td className="build-focus">
                          {!isBase && (
                            <label className="tick-box">
                              <input
                                type="radio"
                                name={tableId}
                                checked={chosen === key}
                                aria-label={`${own?.name ?? nameOf(g.values)} as the ${USES[use.as]}`}
                                onChange={() => { setChosen(key); }}
                              />
                            </label>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="build-submit">
            <span className="small muted">
              {formatCount(dummies.length)} {dummies.length === 1 ? 'dummy' : 'dummies'} · set {setName}
              {dummies.length > 0 && toMake.length === 0 && (set?.recipe ? ' · all made already' : ' · all in the file')}
            </span>
            <Button
              variant="primary"
              icon={submitIcon}
              off={off}
              onClick={() => {
                if (pickedRef) {
                  onExisting?.(pickedRef);
                  return;
                }
                if (isPeriods && toMake.length === 0) {
                  onExisting?.(set?.recipe ? { term: set.recipe } : { column: dataset.panel?.time ?? '' });
                  return;
                }
                const made = recipe([{ values: base }, ...toMake], base);
                const dummy = made.kind === 'dummies' && picked ? made.params.dummies.find((d) => groupKey(d.values) === groupKey(picked.values))?.id : undefined;
                onSubmit(made, dummy);
              }}
            >
              {use && !picked ? `Choose the ${USES[use.as]}` : submitLabel}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

/** The combinations of the inputs' categories with their rows, from the engine; above 50 dummies it waits to be asked. */
function useGroups(dataset: Dataset, inputs: string[], confirmed: boolean): Groups {
  const [found, setFound] = useState<{ key: string; groups: Groups } | null>(null);
  const key = JSON.stringify([inputs, confirmed]);
  useEffect(() => {
    if (inputs.length === 0) return;
    let live = true;
    const settle = (groups: Groups) => {
      if (live) setFound({ key, groups });
    };
    (async () => {
      const all = groupsOf(await categoriesOf(dataset, inputs));
      if (all.length > MANY_DUMMIES && !confirmed) {
        settle({ state: 'many', count: all.length });
        return;
      }
      const rows = await groupCounts(dataset, inputs, all);
      settle({ state: 'ready', groups: all.map((values, i) => ({ values, rows: rows[i] ?? 0 })).filter((g) => g.rows > 0) });
    })().catch((error: unknown) => { settle({ state: 'failed', message: plainMessage(error) }); });
    return () => { live = false; };
  }, [dataset, key]);
  if (inputs.length === 0) return { state: 'idle' };
  return found?.key === key ? found.groups : { state: 'loading' };
}
