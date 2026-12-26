// What the user does with a suggestion (P3.3): accepting one is the by-hand operation and one log entry, doing the thing
// by hand drops the one that waited, and until then nothing reads it (rule 8).
import { ask, logEntry, project as projectSchema, suggestion, type Ask, type AskRequest, type AskTerm, type CleanBlock, type ColumnMeta, type Dataset, type LogEntry, type ModelSpec, type Project, type Suggestion, type TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, Story, wage1 } from './fixtures.test-util';
import {
  acceptBlocks,
  acceptBuiltFrom,
  acceptCandidate,
  acceptDescription,
  acceptField,
  acceptTerm,
  acceptType,
  addBuiltFrom,
  addRun,
  askOnAnotherDataset,
  builtFrom,
  changeClean,
  changedSince,
  changeRecipe,
  changeTerms,
  claimRun,
  cleanWith,
  confirmCard,
  confirmed,
  countLine,
  datasetColumns,
  datasetOf,
  describeColumn,
  draftOf,
  editEstimand,
  estimandMarking,
  estimated,
  findRunNow,
  followKinds,
  keepSuggestion,
  modelLabel,
  openSteps,
  outOfDate,
  pageComplete,
  panelNow,
  pickDataset,
  pickQuestion,
  projectSummary,
  promote,
  reach,
  recipeFixed,
  recordRun,
  renameColumn,
  replacedInEquation,
  runName,
  sameModel,
  sampleChanges,
  setCard,
  setColumnRecipe,
  setColumnType,
  setReleased,
  setSource,
  specNow,
  specToEstimate,
  startingModel,
  threadOf,
  usedBy,
  variableName,
  type Change,
  type ModelDraft,
} from './index';

const A = hash('a');
const kinds: Record<string, ColumnMeta['kind']> = { female: 'binary', region: 'categorical', city: 'text' };
const data: Dataset = {
  ...wage1,
  meta: { ...wage1.meta, columns: ['wage', 'lwage', 'educ', 'educsq', 'exper', 'tenure', 'postcode', 'female', 'region', 'city', 'kids'].map((name): ColumnMeta => ({ name, kind: kinds[name] ?? 'numeric' }) as ColumnMeta) },
};

const because = { askId: 'a1', reason: 'The name says so.', confidence: 'high' as const };
const suggests = (id: string, target: object, value: unknown, more: object = {}): Suggestion => suggestion.parse({ id, ...because, target, value, ...more });
const onColumn = (kind: 'description' | 'type' | 'builtFrom', column: string, value: unknown) => suggests(`${kind}:${column}`, { kind, dataset: A, column }, value);
const onField = (field: 'outcome' | 'focus' | 'unit' | 'reading' | 'builtFromFocus', value: unknown, id: string = field) =>
  suggests(id, { kind: 'estimandField', threadId: 't1', field }, value);
const inThread = (kind: 'question' | 'term', id: string, value: unknown) => suggests(id, { kind, threadId: 't1' }, value);

const mark = (id: string, column: string, value: string | number): CleanBlock => ({ id, enabled: true, kind: 'markMissing', params: { columns: [column], values: [value] } });
const drop: CleanBlock = { id: 'drop', enabled: true, kind: 'dropDuplicates', params: {} };

const description = onColumn('description', 'educ', 'Years of schooling');
const type = onColumn('type', 'postcode', 'categorical');
const built = onColumn('builtFrom', 'educsq', { kind: 'power', inputs: ['educ'], params: { power: 2 } });
const kidsVerdict = suggests('kids-verdict', { kind: 'finding', dataset: A, finding: 'code:kids:99' }, 'notRecorded');
const kidsBlock = suggests('kids-block', { kind: 'block', dataset: A, finding: 'code:kids:99' }, mark('m1', 'kids', 99));
const cityVerdict = suggests('city-verdict', { kind: 'finding', dataset: A, finding: 'code:city:None' }, 'realValue');
const rowsVerdict = suggests('rows-verdict', { kind: 'finding', dataset: A, finding: 'duplicates' }, 'sameRecord');
const rowsBlock = suggests('rows-block', { kind: 'block', dataset: A, finding: 'duplicates' }, drop);
const outcome = onField('outcome', { column: 'lwage' });
const focus = onField('focus', { column: 'educ' });
const unit = onField('unit', 'person');
const reading = onField('reading', 'causal');
const other = onField('builtFromFocus', { column: 'educsq' }, 'other');
const question = inThread('question', 'question', { text: 'Does education raise wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' } });
const question2 = inThread('question', 'question2', { text: 'Does the return to education differ for women?', outcome: { column: 'lwage' }, focus: { interaction: ['educ', 'female'] } });
const exper = inThread('term', 'exper', { form: 'column', column: 'exper' });
const logTenure = inThread('term', 'log-tenure', { form: 'log', column: 'tenure' });
const squareExper = inThread('term', 'square-exper', { form: 'square', column: 'exper' });
const regions = inThread('term', 'regions', { form: 'dummies', column: 'region' });
const ability = suggests('ability', { kind: 'candidate', threadId: 't1', card: 'mlr4-omitted' }, { name: 'ability', effectOnOutcome: '+', movesWithFocus: '+', column: null, proxy: 'exper' });
const channel = suggests('channel', { kind: 'point', threadId: 't1', card: 'mlr4-bad', control: 'exper' }, 'channel');
const point = suggests('point', { kind: 'point', threadId: 't1', card: 'mlr2', question: 'cut' }, 'Only people in work have a wage.');
const concern = suggests('concern', { kind: 'concern', threadId: 't1', about: { card: 'mlr2' } }, 'The sample is of people in work.');

const ALL = [
  description, type, built, kidsVerdict, kidsBlock, cityVerdict, rowsVerdict, rowsBlock, outcome, focus, unit, reading, other, question, question2,
  exper, logTenure, squareExper, regions, ability, channel, point, concern,
];

const waiting = (project: Project, suggestions = ALL): Project => ({ ...project, suggestions });
const ids = (project: Project) => project.suggestions.map((s) => s.id);
const gone = (before: Project, after: Project) => ids(before).filter((id) => !ids(after).includes(id));
const outcomeOf = (id: string, became: string, { suggestions }: Pick<Project, 'suggestions'> = { suggestions: ALL }) => {
  const one = suggestions.find((s) => s.id === id);
  return { type: 'suggestion', at: at(30), suggestionId: id, askId: 'a1', kind: one?.target.kind, became };
};
const isSuggestion = (entry: LogEntry) => entry.type === 'suggestion';

/** A blank estimand on the data, with every kind of suggestion waiting. */
const blank = () => waiting(new Story().dataset(data).blank('t1', 2).project);
/** The same, its page filled. */
const chosen = () => waiting(new Story().dataset(data).estimand('t1', 2).project);

/** Accepting is byHand, on the project without what was accepted, and one entry for each. */
function sameAsByHand(project: Project, taken: string[], accepted: Change, byHand: (project: Project) => Change): Change {
  const hand = byHand({ ...project, suggestions: project.suggestions.filter((s) => !taken.includes(s.id)) });
  expect(accepted.project).toEqual(hand.project);
  expect(accepted.entries).toEqual([...hand.entries, ...taken.map((id) => outcomeOf(id, 'accepted'))]);
  expect(projectSchema.parse(accepted.project)).toEqual(accepted.project);
  for (const entry of accepted.entries) expect(logEntry.parse(entry)).toEqual(entry);
  return accepted;
}

/** Refused as by hand: nothing changes, so the suggestion stays. */
function refuses(project: Project, act: (project: Project) => Change, message: string): void {
  const before = JSON.parse(JSON.stringify(project)) as Project;
  expect(() => act(project)).toThrow(message);
  expect(project).toEqual(before);
}

const on = (suggestionId: string) => ({ suggestionId, now: at(30) });
const edit = (change: Parameters<typeof editEstimand>[1]['estimand'] | object) => (project: Project) =>
  editEstimand(project, { threadId: 't1', estimand: { ...threadOf(project, 't1').estimand, ...change }, now: at(30) });
const columnOf = (project: Project, name: string) => datasetOf(project, A).meta.columns.find((c) => c.name === name);

describe('accepting on Data', () => {
  const offered = ['numeric', 'log', 'binary', 'categorical', 'text', 'date'] satisfies ColumnMeta['kind'][];

  it('a description is written as the user writes one', () => {
    const { project } = sameAsByHand(blank(), ['description:educ'], acceptDescription(blank(), on('description:educ')), (p) =>
      describeColumn(p, { dataset: A, column: 'educ', description: 'Years of schooling', now: at(30) }),
    );
    expect(columnOf(project, 'educ')?.description).toBe('Years of schooling');
  });

  it('a type is set as the user sets one, only among those Data offers the column', () => {
    const { project } = sameAsByHand(blank(), ['type:postcode'], acceptType(blank(), { ...on('type:postcode'), offered }), (p) =>
      setColumnType(p, { dataset: A, column: 'postcode', type: { kind: 'categorical' }, now: at(30) }),
    );
    expect(columnOf(project, 'postcode')?.kind).toBe('categorical');
    refuses(blank(), (p) => acceptType(p, { ...on('type:postcode'), offered: ['text', 'date'] }), 'categorical');
  });

  it('a built-from is named as the user names one, so rule 5 hides the column with what it is built from', () => {
    const { project } = sameAsByHand(blank(), ['builtFrom:educsq'], acceptBuiltFrom(blank(), { ...on('builtFrom:educsq'), offered }), (p) =>
      setColumnRecipe(p, { dataset: A, column: 'educsq', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } }, now: at(30) }),
    );
    const dataset = datasetOf(project, A);
    expect(builtFrom('educ', [], datasetColumns(dataset, []))).toEqual(new Set(['educ', 'educsq']));
    expect(builtFrom('educ', [], datasetColumns(datasetOf(blank(), A), []))).toEqual(new Set(['educ']));
  });

  it('a log types its column Log, so Data must offer that type', () => {
    const project = waiting(blank(), [onColumn('builtFrom', 'lwage', { kind: 'log', inputs: ['wage'], params: {} })]);
    const { project: next } = acceptBuiltFrom(project, { ...on('builtFrom:lwage'), offered });
    expect(columnOf(next, 'lwage')).toEqual({ name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } });
    refuses(project, (p) => acceptBuiltFrom(p, { ...on('builtFrom:lwage'), offered: ['categorical', 'text', 'date'] }), 'log');
  });

  it('a built-from keeps for good the recipe named since, as by hand (rule 5)', () => {
    const filled = setColumnRecipe(blank(), { dataset: A, column: 'educsq', recipe: { kind: 'other', inputs: ['tenure'], params: {} }, now: at(29) }).project;
    const project = waiting(filled);
    const { recipeHistory } = datasetOf(acceptBuiltFrom(project, { ...on('builtFrom:educsq'), offered }).project, A);
    expect(recipeHistory).toEqual([{ column: 'educsq', recipe: { kind: 'other', inputs: ['tenure'], params: {} } }]);
  });

  it('refuses a column the dataset lacks, as by hand', () => {
    const lost = { ...blank(), suggestions: [onColumn('description', 'salary', 'Pay'), onColumn('type', 'salary', 'text'), onColumn('builtFrom', 'salary', { kind: 'other', inputs: ['wage'], params: {} })] };
    refuses(lost, (p) => acceptDescription(p, on('description:salary')), 'no column salary');
    refuses(lost, (p) => acceptType(p, { ...on('type:salary'), offered: ['text'] }), 'no column salary');
    refuses(lost, (p) => acceptBuiltFrom(p, { ...on('builtFrom:salary'), offered }), 'no column salary');
  });
});

describe('accepting on Clean', () => {
  const accept = (project: Project, suggestionIds: string[]) => acceptBlocks(project, { dataset: A, suggestionIds, pipelineHash: hash('e'), now: at(30) });
  const byHand = (...blocks: CleanBlock[]) => (project: Project) => changeClean(project, { dataset: A, clean: [...datasetOf(project, A).clean, ...blocks], pipelineHash: hash('e'), now: at(30) });

  it('a readied block joins the end of the pipeline as the finding’s own button adds it, its verdict accepted with it', () => {
    const { project, entries } = sameAsByHand(blank(), ['kids-verdict', 'kids-block'], accept(blank(), ['kids-block']), byHand(mark('m1', 'kids', 99)));
    expect(datasetOf(project, A).clean).toEqual([mark('m1', 'kids', 99)]);
    expect(entries.filter((e) => e.type === 'sampleChange')).toEqual([{ type: 'sampleChange', at: at(30), dataset: A, pipelineHash: hash('e'), change: 'added', block: mark('m1', 'kids', 99) }]);
  });

  it('Accept all adds each in one change', () => {
    sameAsByHand(blank(), ['kids-verdict', 'kids-block', 'rows-verdict', 'rows-block'], accept(blank(), ['kids-block', 'rows-block']), byHand(mark('m1', 'kids', 99), drop));
  });

  it('gives the pipeline the engine is asked for, and an empty change once the blocks are gone', () => {
    const project = blank();
    expect(cleanWith(project, { dataset: A, suggestionIds: ['rows-block', 'kids-block'] })).toEqual([drop, mark('m1', 'kids', 99)]);
    const once = accept(project, ['kids-block']);
    expect(accept(once.project, ['kids-block'])).toEqual({ project: once.project, entries: [] });
  });

  it('names the column as the pipeline’s end names it now, as the finding’s button does after a Rename', () => {
    const renamed = renameColumn(blank(), { dataset: A, column: 'kids', to: 'children', blockId: 'r1', pipelineHash: hash('d'), now: at(29) }).project;
    expect(ids(renamed)).toContain('kids-block');
    expect(datasetOf(accept(renamed, ['kids-block']).project, A).clean.at(-1)).toEqual(mark('m1', 'children', 99));
  });

  it('is a sample change after a first look, as by hand (rule 3)', () => {
    const listed = (act: (project: Project) => Change) => {
      const story = new Story().dataset(data).estimand('t1', 2).run('t1', 'A', ['educ'], 3).lock('t1', 'A', 4);
      story.project = waiting(story.project);
      story.apply(act(story.project));
      return { sample: sampleChanges(story.log, 't1'), label: modelLabel(story.log, 't1') };
    };
    const accepted = listed((p) => accept(p, ['kids-block']));
    expect(accepted.sample.map((e) => e.block)).toEqual([mark('m1', 'kids', 99)]);
    expect(accepted).toEqual(listed(byHand(mark('m1', 'kids', 99))));
  });
});

describe('accepting on the Estimand page', () => {
  const accept = (project: Project, id: string) => acceptField(project, { ...on(id), recipe: null });

  it('each field is filled as the user fills it', () => {
    sameAsByHand(blank(), ['outcome'], accept(blank(), 'outcome'), edit({ outcome: { column: 'lwage' } }));
    sameAsByHand(blank(), ['focus'], accept(blank(), 'focus'), edit({ focus: { column: 'educ' } }));
    sameAsByHand(blank(), ['unit'], accept(blank(), 'unit'), edit({ unit: 'person' }));
    sameAsByHand(blank(), ['reading'], accept(blank(), 'reading'), edit({ reading: 'causal' }));
  });

  it('a new variable of interest hides again what was released for the old one, as by hand (5.4)', () => {
    const released = setReleased(chosen(), { threadId: 't1', column: 'wage', released: true, now: at(20) }).project;
    const project = waiting({ ...released, threads: released.threads.map((t) => ({ ...t, estimand: { ...t.estimand, focus: null } })) });
    const { entries } = sameAsByHand(project, ['focus'], accept(project, 'focus'), edit({ focus: { column: 'educ' } }));
    expect(entries).toContainEqual({ type: 'release', at: at(30), threadId: 't1', dataset: A, column: 'wage', released: false, cleared: 'focus' });
  });

  it('another term built from the variable of interest is recorded as Add a term records it', () => {
    const { project } = sameAsByHand(chosen(), ['other'], accept(chosen(), 'other'), (p) => addBuiltFrom(p, { dataset: A, column: 'educsq', input: 'educ', now: at(30) }));
    expect(builtFrom('educ', [], datasetColumns(datasetOf(project, A), []))).toContain('educsq');
    refuses(blank(), (p) => accept(p, 'other'), 'variable of interest');
  });

  const product: TermRecipe = { id: 'r1', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
  const crossed = () => waiting(blank(), [onField('focus', { interaction: ['educ', 'female'] }), other, outcome]);

  it('an interaction is built as Build a term builds it and becomes the variable of interest', () => {
    const accepted = acceptField(crossed(), { ...on('focus'), recipe: product });
    sameAsByHand(crossed(), ['focus'], accepted, (p) => edit({ focus: { term: 'r1' } })(changeTerms(p, { dataset: A, terms: [product] })));
    const added = acceptField(accepted.project, { ...on('other'), recipe: null }).project;
    expect(columnOf(added, 'educsq')?.recipe).toEqual({ kind: 'other', inputs: ['educ_female'], params: {} });
  });

  it('an interaction that exists already, built or loaded, in either order, is used instead of a copy (5.5)', () => {
    const turned: TermRecipe = { ...product, id: 'r0', name: 'femeduc', inputs: ['female', 'educ'] };
    const with0 = changeTerms(crossed(), { dataset: A, terms: [turned] });
    const used = acceptField(with0, { ...on('focus'), recipe: product }).project;
    expect(threadOf(used, 't1').estimand.focus).toEqual({ term: 'r0' });
    expect(datasetOf(used, A).terms).toEqual([turned]);
    const loaded = setColumnRecipe(crossed(), { dataset: A, column: 'tenure', recipe: { kind: 'interaction', inputs: ['female', 'educ'], params: {} }, now: at(20) }).project;
    expect(threadOf(acceptField(loaded, { ...on('focus'), recipe: null }).project, 't1').estimand.focus).toEqual({ column: 'tenure' });
  });

  it('refuses a recipe that isn’t the interaction suggested, and one that has yet to be built', () => {
    refuses(crossed(), (p) => acceptField(p, { ...on('focus'), recipe: null }), 'built');
    refuses(crossed(), (p) => acceptField(p, { ...on('focus'), recipe: { ...product, inputs: ['educ', 'exper'] } }), 'educ × female');
    const taken = changeTerms(crossed(), { dataset: A, terms: [{ id: 'r9', name: 'educ_female', kind: 'log', inputs: ['wage'], params: { dropNonPositive: false } }] });
    refuses(taken, (p) => acceptField(p, { ...on('focus'), recipe: product }), 'already called educ_female');
  });

  it('refuses what the page’s own pickers don’t offer: a column that isn’t a number or isn’t there, and one variable as both', () => {
    const field = (name: 'outcome' | 'focus', column: string) => waiting(blank(), [onField(name, { column })]);
    refuses(field('outcome', 'region'), (p) => accept(p, 'outcome'), 'region');
    refuses(field('focus', 'salary'), (p) => accept(p, 'focus'), 'no column salary');
    const own = edit({ focus: { column: 'lwage' } })(blank()).project;
    refuses(own, (p) => accept(p, 'outcome'), 'both');
    const ownOutcome = edit({ outcome: { column: 'educ' } })(blank()).project;
    refuses(ownOutcome, (p) => accept(p, 'focus'), 'both');
  });

  it('refuses the fields the first estimate fixed (5.4)', () => {
    const story = new Story().dataset(data).estimand('t1', 2).run('t1', 'A', ['educ'], 3);
    refuses(waiting(story.project, [reading]), (p) => accept(p, 'reading'), 'fixed');
  });

  it('picking a question writes it and shows its two variables in gray, from the same ask', () => {
    let n = 0;
    const project = waiting(blank(), [question, question2, description]);
    const { project: next, entries } = pickQuestion(project, { ...on('question2'), newId: () => `n${String(++n)}` });
    expect(threadOf(next, 't1').estimand).toEqual({ ...threadOf(project, 't1').estimand, text: 'Does the return to education differ for women?' });
    expect(next.suggestions).toEqual([
      description,
      { ...because, id: 'n1', target: { kind: 'estimandField', threadId: 't1', field: 'outcome' }, value: { column: 'lwage' } },
      { ...because, id: 'n2', target: { kind: 'estimandField', threadId: 't1', field: 'focus' }, value: { interaction: ['educ', 'female'] } },
    ]);
    const byHand = edit({ text: 'Does the return to education differ for women?' })(waiting(project, [question, description]));
    expect(entries).toEqual([...byHand.entries, outcomeOf('question2', 'accepted')]);
    expect(projectSchema.parse(next)).toEqual(next);
  });

  it('a picked question shows nothing over the user’s own, nor one variable as both', () => {
    let n = 0;
    const picked = (change: object) => pickQuestion(waiting(edit(change)(blank()).project, [question]), { ...on('question'), newId: () => `n${String(++n)}` }).project.suggestions.map((s) => ('field' in s.target ? s.target.field : ''));
    expect(picked({ outcome: { column: 'wage' } })).toEqual(['focus']);
    expect(picked({ focus: { column: 'lwage' } })).toEqual([]);
    expect(picked({ focus: { column: 'exper' } })).toEqual(['outcome']);
  });

  it('a picked question’s variables take the place of those that waited there', () => {
    const next = pickQuestion(waiting(blank(), [question, onField('outcome', { column: 'wage' }), unit]), { ...on('question'), newId: () => 'n' }).project;
    expect(next.suggestions.map((s) => s.value)).toEqual(['person', { column: 'lwage' }, { column: 'educ' }]);
  });
});

describe('accepting on Model', () => {
  const accept = (project: Project, id: string, more: Partial<Parameters<typeof acceptTerm>[1]> = {}) => acceptTerm(project, { ...on(id), recipe: null, terms: [], equation: ['lwage', 'educ'], ...more });
  const square: TermRecipe = { id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
  const dummies: TermRecipe = {
    id: 'r2',
    name: 'region',
    kind: 'dummies',
    inputs: ['region'],
    params: { base: ['west'], dummies: [{ id: 'd1', name: 'region_north', values: ['north'] }, { id: 'd2', name: 'region_south', values: ['south'] }] },
  };

  it('a column changes nothing of the project but the suggestion, and names what joins the equation', () => {
    const { terms, ...accepted } = accept(chosen(), 'exper', { terms: ['exper'] });
    sameAsByHand(chosen(), ['exper'], accepted, (project) => ({ project, entries: [] }));
    expect(terms).toEqual(['exper']);
  });

  it('a square or a set of dummies is built as Build a term builds it', () => {
    const { terms, ...built } = accept(chosen(), 'square-exper', { recipe: square, terms: ['exper_sq'] });
    sameAsByHand(chosen(), ['square-exper'], built, (p) => ({ project: changeTerms(p, { dataset: A, terms: [square] }), entries: [] }));
    expect(terms).toEqual(['exper_sq']);
    const { terms: names, ...set } = accept(chosen(), 'regions', { recipe: dummies, terms: ['region_north', 'region_south'], equation: ['lwage', 'educ', 'region_north'] });
    sameAsByHand(chosen(), ['regions'], set, (p) => ({ project: changeTerms(p, { dataset: A, terms: [dummies] }), entries: [] }));
    expect(names).toEqual(['region_south']);
  });

  it('a variable that is the term already is used, never copied (5.5)', () => {
    const with1 = waiting(changeTerms(chosen(), { dataset: A, terms: [square] }));
    const { project, terms } = accept(with1, 'square-exper', { terms: ['exper_sq'] });
    expect(datasetOf(project, A).terms).toEqual([square]);
    expect(terms).toEqual(['exper_sq']);
    refuses(with1, (p) => accept(p, 'square-exper', { recipe: { ...square, id: 'r7', name: 'exper2' }, terms: ['exper2'] }), 'exper_sq');
    const loaded = waiting(setColumnRecipe(chosen(), { dataset: A, column: 'kids', recipe: { kind: 'log', inputs: ['tenure'], params: {} }, now: at(20) }).project);
    expect(accept(loaded, 'log-tenure', { terms: ['kids'] }).terms).toEqual(['kids']);
  });

  it('finds the column under the name Clean gives it now', () => {
    const renamed = waiting(renameColumn(chosen(), { dataset: A, column: 'exper', to: 'experience', blockId: 'r', pipelineHash: hash('d'), now: at(20) }).project);
    expect(accept(renamed, 'exper', { terms: ['experience'] }).terms).toEqual(['experience']);
    refuses(renamed, (p) => accept(p, 'exper', { terms: ['exper'] }), 'suggested');
  });

  it('refuses a term already in the model, a name in use, and any variable but the one suggested', () => {
    refuses(chosen(), (p) => accept(p, 'exper', { terms: ['exper'], equation: ['lwage', 'educ', 'exper'] }), 'already');
    refuses(chosen(), (p) => accept(p, 'square-exper', { recipe: { ...square, name: 'wage' }, terms: ['wage'] }), 'already called wage');
    refuses(chosen(), (p) => accept(p, 'exper', { terms: ['tenure'] }), 'suggested');
    refuses(chosen(), (p) => accept(p, 'exper', { terms: ['exper', 'tenure'] }), 'suggested');
    refuses(chosen(), (p) => accept(p, 'exper', { terms: [] }), 'suggested');
    refuses(chosen(), (p) => accept(p, 'square-exper', { recipe: { ...square, params: { power: 3 } }, terms: ['exper_sq'] }), 'suggested');
    refuses(chosen(), (p) => accept(p, 'log-tenure', { recipe: { ...square, inputs: ['tenure'] }, terms: ['exper_sq'] }), 'suggested');
    refuses(chosen(), (p) => accept(p, 'exper', { recipe: square, terms: ['exper'] }), 'suggested');
    const city = waiting(chosen(), [inThread('term', 'city', { form: 'column', column: 'city' })]);
    refuses(city, (p) => accept(p, 'city', { terms: ['city'] }), 'numbers');
  });

  it('a model grown from it is a model change like any other (rule 2)', () => {
    const labelled = (act: (story: Story) => void) => {
      const story = new Story().dataset(data).estimand('t1', 2).run('t1', 'A', ['educ'], 3).lock('t1', 'A', 4);
      story.project = waiting(story.project);
      act(story);
      story.unlock('t1', 31).run('t1', 'B', ['educ', 'exper'], 32).lock('t1', 'B', 33);
      return { label: modelLabel(story.log, 't1'), log: story.log.filter((e) => !isSuggestion(e)), runs: story.project.runs };
    };
    const accepted = labelled((story) => story.apply(accept(story.project, 'exper', { terms: ['exper'] })));
    expect(accepted.label).toEqual({ kind: 'chosen-after', looked: 1, of: 2 });
    expect(accepted).toEqual(labelled(() => undefined));
  });
});

describe('accepting on a card', () => {
  const card = (answers: Record<string, unknown>, status: 'reasoned' | 'cant-test' = 'cant-test') => ({ card: 'mlr4-omitted', status, answers });
  const candidates = [{ name: 'motivation', effect: '+', moves: '?' }];

  it('a candidate becomes the card’s own row with Claude’s two signs, the row in view, its status the user’s (rule 7)', () => {
    const fresh = acceptCandidate(chosen(), on('ability'));
    const row = { name: 'ability', effect: '+', moves: '+', proxy: 'exper' };
    sameAsByHand(chosen(), ['ability'], fresh, (p) => setCard(p, { threadId: 't1', card: card({ candidates: [row], selected: 'ability' }), now: at(30) }));
    const held = setCard(chosen(), { threadId: 't1', card: { ...card({ candidates, selected: 'motivation', seen: 1 }, 'reasoned'), note: 'Mine' }, now: at(20) }).project;
    sameAsByHand(held, ['ability'], acceptCandidate(held, on('ability')), (p) =>
      setCard(p, { threadId: 't1', card: { ...card({ candidates: [...candidates, row], selected: 'ability', seen: 1 }, 'reasoned'), note: 'Mine' }, now: at(30) }),
    );
  });

  it('refuses a candidate the card names already', () => {
    const held = waiting(setCard(chosen(), { threadId: 't1', card: card({ candidates: [{ name: 'Ability', effect: '?', moves: '?' }] }), now: at(20) }).project);
    refuses(held, (p) => acceptCandidate(p, on('ability')), 'already');
  });

  it('keeping a point or a concern pins it and changes nothing else (rule 7)', () => {
    for (const one of [channel, point, concern]) {
      const project = chosen();
      const kept = keepSuggestion(project, one.id);
      expect(kept).toEqual({ ...project, suggestions: project.suggestions.map((s) => (s === one ? { ...s, kept: true } : s)) });
      expect(projectSchema.parse(kept)).toEqual(kept);
      expect(keepSuggestion(kept, one.id)).toEqual(kept);
    }
    expect(keepSuggestion(chosen(), 'gone')).toEqual(chosen());
    expect(() => keepSuggestion(chosen(), 'description:educ')).toThrow('kept');
  });
});

describe('any accept', () => {
  it('changes nothing once the suggestion is gone, and refuses one of another kind', () => {
    const project = waiting(chosen(), []);
    const nothing = { project, entries: [] };
    expect(acceptDescription(project, on('description:educ'))).toEqual(nothing);
    expect(acceptType(project, { ...on('type:postcode'), offered: [] })).toEqual(nothing);
    expect(acceptBuiltFrom(project, { ...on('builtFrom:educsq'), offered: [] })).toEqual(nothing);
    expect(acceptField(project, { ...on('unit'), recipe: null })).toEqual(nothing);
    expect(pickQuestion(project, { ...on('question'), newId: () => 'n' })).toEqual(nothing);
    expect(acceptTerm(project, { ...on('exper'), recipe: null, terms: ['exper'], equation: [] })).toEqual({ ...nothing, terms: [] });
    expect(acceptCandidate(project, on('ability'))).toEqual(nothing);
    refuses(chosen(), (p) => acceptDescription(p, on('concern')), 'concern');
    refuses(chosen(), (p) => acceptBlocks(p, { dataset: A, suggestionIds: ['kids-verdict'], pipelineHash: hash('e'), now: at(30) }), 'finding');
  });
});

describe('the user’s own in its place', () => {
  /** The change drops these, each logged as replaced, and no other. */
  const replaces = (project: Project, change: Change, expected: string[]) => {
    expect(gone(project, change.project).sort()).toEqual([...expected].sort());
    expect(change.entries.filter(isSuggestion).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual(
      expected.map((id) => outcomeOf(id, 'replaced', project)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
  };
  const at30 = { dataset: A, now: at(30) };

  it('a description, a type and a built-from set by hand', () => {
    const project = chosen();
    replaces(project, describeColumn(project, { ...at30, column: 'educ', description: 'Schooling' }), ['description:educ']);
    replaces(project, setColumnType(project, { ...at30, column: 'postcode', type: { kind: 'text' } }), ['type:postcode']);
    replaces(project, setColumnRecipe(project, { ...at30, column: 'educsq', recipe: { kind: 'other', inputs: ['tenure'], params: {} } }), ['builtFrom:educsq']);
    replaces(project, setColumnType(project, { ...at30, column: 'educsq', type: { kind: 'log', of: 'tenure' } }), ['builtFrom:educsq']);
    const both = waiting(project, [type, onColumn('builtFrom', 'postcode', { kind: 'other', inputs: ['wage'], params: {} })]);
    const log = { kind: 'log' as const, inputs: ['wage'] as [string], params: {} };
    replaces(both, setColumnRecipe(both, { ...at30, column: 'postcode', recipe: log }), ['type:postcode', 'builtFrom:postcode']);
  });

  it('a column named as built from the variable of interest, on Data or with Add a term', () => {
    const project = chosen();
    replaces(project, addBuiltFrom(project, { ...at30, column: 'educsq', input: 'educ' }), ['builtFrom:educsq', 'other']);
    replaces(project, setColumnRecipe(project, { ...at30, column: 'educsq', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } } }), ['builtFrom:educsq', 'other']);
    // One that keeps another form gains only the record (5.4).
    const formed = waiting(setColumnRecipe(project, { ...at30, column: 'educsq', recipe: { kind: 'power', inputs: ['tenure'], params: { power: 2 } } }).project, [other]);
    replaces(formed, addBuiltFrom(formed, { ...at30, column: 'educsq', input: 'educ' }), ['other']);
  });

  it('No others, for the terms suggested as built from the variable of interest', () => {
    const project = chosen();
    replaces(project, setCard(project, { threadId: 't1', card: confirmCard(threadOf(project, 't1')), now: at(30) }), ['other']);
  });

  it('a block that does what a finding’s would, however the user made it', () => {
    const project = chosen();
    const clean = (blocks: CleanBlock[], from = project) => changeClean(from, { dataset: A, clean: blocks, pipelineHash: hash('e'), now: at(30) });
    replaces(project, clean([{ id: 'own', enabled: true, kind: 'markMissing', params: { columns: ['kids', 'city'], values: [99, 'None'] } }]), ['kids-verdict', 'kids-block', 'city-verdict']);
    replaces(project, clean([{ ...drop, id: 'own' }]), ['rows-verdict', 'rows-block']);
    const rename: CleanBlock = { id: 'r', enabled: true, kind: 'rename', params: { from: 'kids', to: 'children' } };
    replaces(project, clean([rename, mark('own', 'children', 99)]), ['kids-verdict', 'kids-block']);
    const off = clean([{ ...mark('own', 'kids', 99), enabled: false }]);
    replaces(project, off, []);
    replaces(off.project, clean([mark('own', 'kids', 99)], off.project), ['kids-verdict', 'kids-block']);
    replaces(project, clean([mark('own', 'kids', 98), mark('own2', 'tenure', 99)]), []);
    const dropMissing: CleanBlock = { id: 'f', enabled: true, kind: 'dropMissing', params: { columns: ['kids'] } };
    replaces(project, clean([dropMissing]), []);
    const handled = waiting(clean([mark('own', 'kids', 99)]).project);
    replaces(handled, clean([mark('own', 'kids', 99), dropMissing], handled), []);
  });

  it('each field of the page, and the question', () => {
    const project = blank();
    const byHand = (change: object, expected: string[]) => { replaces(project, edit(change)(project), expected); };
    byHand({ outcome: { column: 'wage' } }, ['outcome']);
    byHand({ outcome: { column: 'lwage' } }, ['outcome']);
    byHand({ focus: { column: 'exper' } }, ['focus']);
    byHand({ unit: 'worker' }, ['unit']);
    byHand({ reading: 'association' }, ['reading']);
    byHand({ text: 'Do wages rise with age?' }, ['question', 'question2']);
    byHand({ expected: { sign: '+', at: at(3) } }, []);
    byHand({ unit: 'worker', reading: 'causal' }, ['unit', 'reading']);
  });

  it('a candidate of the same name', () => {
    const project = chosen();
    const named = (name: string) => setCard(project, { threadId: 't1', card: { card: 'mlr4-omitted', status: 'cant-test', answers: { candidates: [{ name, effect: '?', moves: '?' }] } }, now: at(30) });
    replaces(project, named(' Ability'), ['ability']);
    replaces(project, named('motivation'), []);
    replaces(project, setCard(project, { threadId: 't1', card: { card: 'fe4-omitted', status: 'cant-test', answers: { candidates: [{ name: 'ability' }] } }, now: at(30) }), []);
  });

  it('a term in the equation the user makes, at the latest when it is estimated', () => {
    const project = changeTerms(chosen(), { dataset: A, terms: [{ id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } }] });
    replaces(project, replacedInEquation(project, { threadId: 't1', terms: ['educ', 'exper'], now: at(30) }), ['exper']);
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper_sq'], estimator: { kind: 'ols' }, se: 'HC1' };
    const { clean, terms } = datasetOf(project, A);
    const run = { id: 'A', threadId: 't1', createdAt: at(30), spec, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] };
    const recorded = recordRun(project, { run, clean, terms, n: 526, now: at(30) });
    replaces(project, recorded, ['square-exper']);
    expect(recorded.run).toBe(run);
    const claimed = waiting(recorded.project);
    replaces(claimed, claimRun(claimed, { runId: 'A', n: 526, now: at(30) }), ['square-exper']);
  });

  it('a set of dummies only when the whole of it is in the equation, built or as the file holds it', () => {
    const north = { id: 'd1', name: 'north', values: ['north'] };
    const set: TermRecipe = { id: 'r1', name: 'region', kind: 'dummies', inputs: ['region'], params: { base: ['west'], dummies: [north, { id: 'd2', name: 'south', values: ['south'] }] } };
    const project = changeTerms(chosen(), { dataset: A, terms: [set] });
    const put = (from: Project, terms: string[]) => replacedInEquation(from, { threadId: 't1', terms, now: at(30) });
    replaces(project, put(project, ['educ', 'north']), []);
    replaces(project, put(project, ['educ', 'north', 'south']), ['regions']);
    const isRegion = (column: string, value: string) => (p: Project) => setColumnRecipe(p, { ...at30, column, recipe: { kind: 'dummies', inputs: ['region'], params: { values: [value] } } }).project;
    const loaded = waiting(isRegion('kids', 'south')(isRegion('female', 'north')(chosen())));
    replaces(loaded, put(loaded, ['female']), []);
    replaces(loaded, put(loaded, ['female', 'kids']), ['regions']);
  });

  it('never by the app’s own changes: a type that follows Clean, or a standard robustness row', () => {
    const project = waiting(chosen(), [onColumn('type', 'city', 'categorical'), exper]);
    const kindsNow = (kind: 'text' | 'numeric') => [{ name: 'city', kind }];
    const followed = followKinds(project, { dataset: A, clean: [], before: kindsNow('text'), after: kindsNow('numeric') });
    expect(columnOf(followed, 'city')?.kind).toBe('numeric');
    expect(ids(followed)).toEqual(ids(project));
    const spec: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' };
    const run = { id: 'S', threadId: 't1', createdAt: at(30), spec, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] };
    replaces(project, addRun(project, { run, clean: [], terms: [], now: at(30), standard: true }), []);
  });

  it('nothing, for an action that fills no suggestion’s place', () => {
    const project = chosen();
    const nothing = (change: Change) => { replaces(project, change, []); };
    nothing(describeColumn(project, { ...at30, column: 'wage', description: 'Hourly wage' }));
    nothing(describeColumn(project, { ...at30, column: 'educ', description: ' ' }));
    nothing(setColumnType(project, { ...at30, column: 'exper', type: { kind: 'text' } }));
    nothing(setColumnRecipe(project, { ...at30, column: 'educsq', recipe: null }));
    nothing(renameColumn(project, { ...at30, column: 'educ', to: 'schooling', blockId: 'r', pipelineHash: hash('e') }));
    nothing(edit({ focus: null })(project));
    // Answering a card's question by hand leaves the points and concerns about it (rule 7).
    nothing(setCard(project, { threadId: 't1', card: { card: 'mlr2', status: 'reasoned', answers: { cut: 'none' } }, now: at(30) }));
    nothing(setReleased(project, { threadId: 't1', column: 'wage', released: true, now: at(30) }));
    nothing({ project: setSource(project, { dataset: A, source: 'CPS' }), entries: [] });
  });

  it('never another estimand’s or another dataset’s', () => {
    const story = new Story().dataset(data).dataset({ ...data, meta: { ...data.meta, hash: hash('d') } }, 2).blank('t1', 3).blank('t2', 4);
    const project = waiting(story.project);
    replaces(project, describeColumn(project, { dataset: hash('d'), column: 'educ', description: 'Schooling', now: at(30) }), []);
    replaces(project, editEstimand(project, { threadId: 't2', estimand: { ...threadOf(project, 't2').estimand, text: 'Mine', unit: 'firm' }, now: at(30) }), []);
  });
});

describe('nothing reads a suggestion until it is accepted (rule 8)', () => {
  const recipe: TermRecipe = { id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
  const { project: without, log } = (() => {
    const story = new Story().dataset(data).dataset({ ...data, meta: { ...data.meta, hash: hash('d') } }, 2).blank('t1', 3).estimand('t2', 4);
    story.project = changeTerms(story.project, { dataset: A, terms: [recipe] });
    story.run('t2', 'A', ['educ', 'exper'], 5).run('t2', 'B', ['educ', 'exper', 'exper_sq'], 6).lock('t2', 'B', 7).promote('t2', 'A', 8);
    story.project = reach(story.project, { threadId: 't1', step: 'model' });
    return story;
  })();
  const everywhere = [...ALL, ...ALL.flatMap((s) => ('threadId' in s.target ? [suggestion.parse({ ...s, id: `${s.id}-t2`, target: { ...s.target, threadId: 't2' } })] : []))];
  const own = (project: Project) => datasetOf(project, A);
  const run = (project: Project, id: string) => project.runs.find((r) => r.id === id) ?? expect.fail(id);
  const threads = (project: Project) => ['t1', 't2'].map((id) => threadOf(project, id));
  const draft: ModelDraft = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: 'ols', se: { se: 'HC1' } };
  const without5 = ({ suggestions: _waiting, ...rest }: Project) => rest;

  const readers: Record<string, (project: Project) => unknown> = {
    'the page’s completeness (5.4)': (p) => threads(p).map((t) => [pageComplete(t), confirmed(t), openSteps(t)]),
    'what is estimated and its fixed fields': (p) => [estimated(p, 't1'), recipeFixed(p, A, 'r1'), usedBy(p, A, 'r1')],
    'the equation': (p) => [specNow(p, own(p), run(p, 'B')), draftOf(specNow(p, own(p), run(p, 'B'))), startingModel(p, log, own(p), run(p, 'B')), specToEstimate(own(p), draft, 0), panelNow(own(p))],
    'run identity and what changed since (5.5, 5.10)': (p) => [
      findRunNow(p, own(p), 't2', run(p, 'A').spec),
      changedSince(p, own(p), run(p, 'A'), run(p, 'A').spec),
      sameModel(p, run(p, 'A'), run(p, 'B')),
      runName(p, run(p, 'B')),
    ],
    'what rule 5 hides': (p) => [datasetColumns(own(p), own(p).clean), builtFrom('educ', own(p).terms, datasetColumns(own(p), own(p).clean)), variableName({ column: 'educ' }, own(p).clean, own(p).terms)],
    'the label and the marking (5.4, 5.10)': () => [modelLabel(log, 't2'), estimandMarking(log, 't1'), countLine(log), sampleChanges(log, 't2')],
    'the sidebar’s summary': projectSummary,
    // The report, the scripts and the replication package read the project, its log and its runs' results, nothing else.
    'every other part of the project, which the exports are written from': without5,
    'a copy on another dataset': (p) => without5(askOnAnotherDataset(p, { from: 't2', threadId: 't3', dataset: hash('d'), rename: {}, now: at(30), newId: () => 'x' }).project),
    'a change of dataset': (p) => without5(pickDataset(p, { threadId: 't1', dataset: hash('d'), now: at(30) }).project),
    'a changed recipe': (p) => without5(changeRecipe(p, { dataset: A, from: 'r1', recipe: { ...recipe, id: 'r2', name: 'exper_cu', params: { power: 3 } } })),
    'a robustness row': (p) => promote(p, { threadId: 't2', runId: 'A', lockedRunId: 'B', now: at(30) }).entries,
  };
  for (const [name, read] of Object.entries(readers)) {
    it(name, () => {
      const project = projectSchema.parse(waiting(without, everywhere));
      expect(new Set(project.suggestions.map((s) => s.target.kind)).size).toBe(11);
      expect(read(project)).toEqual(read(without));
    });
  }

  it('an entry of what became of one changes neither the label nor a marking (P3.9)', () => {
    const more = log.flatMap((entry): LogEntry[] => [{ type: 'suggestion', at: at(1), suggestionId: 's', askId: 'a1', kind: 'term', became: 'accepted' }, entry]);
    expect([modelLabel(more, 't2'), estimandMarking(more, 't1'), estimandMarking(more, 't2'), countLine(more), sampleChanges(more, 't2')]).toEqual([
      modelLabel(log, 't2'), estimandMarking(log, 't1'), estimandMarking(log, 't2'), countLine(log), sampleChanges(log, 't2'),
    ]);
  });
});

describe('out of date (P3.3, Asking again)', () => {
  const names = data.meta.columns.map((c) => c.name);
  const id = (column: string) => `c${String(names.indexOf(column) + 1)}`;
  const numbers = { missing: 'none' as const, distinct: 5 };
  const columns = data.meta.columns.map(({ name, kind }) => ({ id: id(name), name, type: kind }));
  const dataset = { rows: 526 };
  const text = 'What is the effect of education on wages?';
  const asked = { question: text, outcome: id('lwage'), focus: id('educ'), unit: null, reading: null };
  const model = { estimator: { kind: 'ols' as const }, terms: [id('educ'), id('exper')] };
  const meant = { dataset, columns };

  const asking = (sent: AskRequest, answer: object, more: object = {}): Ask =>
    ask.parse({
      id: 'a1', at: at(5), job: sent.job, automatic: false, model: 'claude-sonnet-5-6', dataset: A,
      ...(sent.job !== 'columns' && sent.job !== 'findings' && { threadId: 't1' }), ...more, sent,
      ended: { at: at(6), how: 'answered', answer: { job: sent.job, ...answer }, tokens: { in: 1, out: 1 } },
    });
  const reasoned = { reason: 'So.', confidence: 'high' };
  const summaries = { ...meant, columns: columns.map((c) => ({ ...c, ...numbers })), codes: [{ id: 'f1', column: id('kids'), code: '99', share: 5 }], duplicates: { rows: 12, identifier: false } };
  const asks = {
    columns: asking({ job: 'columns', ...summaries }, { descriptions: [], types: [], builtFrom: [] }),
    findings: asking({ job: 'findings', ...summaries }, { codes: [], duplicates: null }),
    estimand: asking(
      { job: 'estimand', ...meant, estimand: { ...asked, outcome: null, focus: null } },
      { outcome: null, focus: { columns: [id('educ')], ...reasoned }, unit: null, reading: null, builtFromFocus: [] },
    ),
    questions: asking(
      { job: 'questions', ...meant, estimand: { outcome: null, focus: null, unit: null, reading: null } },
      { questions: [{ question: ` ${text} `, outcome: id('lwage'), focus: [id('educ')], ...reasoned }] },
    ),
    terms: asking({ job: 'terms', ...meant, estimand: asked, model }, { terms: [] }),
    omitted: asking({ job: 'omitted', ...meant, estimand: asked, model }, { candidates: [] }, { card: 'mlr4-omitted' }),
    badControls: asking({ job: 'badControls', ...meant, estimand: asked, model, controls: [{ id: 't1', terms: [id('exper')] }] }, { controls: [] }, { card: 'mlr4-bad' }),
    points: asking({ job: 'points', ...meant, estimand: asked, model, card: { card: 'mlr2', name: 'Random sampling', questions: [{ id: 'q1', question: 'Was the sample cut?' }] } }, { points: [] }, { card: 'mlr2' }),
    review: asking({ job: 'review', ...meant, estimand: asked, model, se: { type: 'HC1' }, cards: [] }, { concerns: [] }),
  };
  const draft: ModelDraft = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: 'ols', se: { se: 'HC1' } };
  const rename = (project: Project, column: string, to: string) => renameColumn(project, { dataset: A, column, to, blockId: `r-${column}`, pipelineHash: hash('d'), now: at(20) }).project;
  const stale = (project: Project, one: Suggestion, from: Ask, now: Parameters<typeof outOfDate>[1]['model'] = null) => outOfDate(project, { suggestion: one, ask: from, model: now });

  it('on Data: the column renamed, one it is built from renamed, or for a type the type changed', () => {
    const project = blank();
    for (const one of [description, type, built]) expect(stale(project, one, asks.columns)).toBe(false);
    expect(stale(rename(project, 'educ', 'schooling'), description, asks.columns)).toBe(true);
    expect(stale(rename(project, 'educ', 'schooling'), built, asks.columns)).toBe(true);
    expect(stale(rename(project, 'educ', 'schooling'), type, asks.columns)).toBe(false);
    const retyped = waiting(setColumnType(project, { dataset: A, column: 'postcode', type: { kind: 'text' }, now: at(20) }).project);
    expect(stale(retyped, type, asks.columns)).toBe(true);
    expect(stale(retyped, onColumn('description', 'postcode', 'Where they live'), asks.columns)).toBe(false);
  });

  it('a column sent by its place, once the user names it', () => {
    const headerless = asking({ job: 'columns', ...summaries, columns: summaries.columns.map((c, i) => ({ ...c, name: `column ${String(i + 1)}` })) }, { descriptions: [], types: [], builtFrom: [] });
    expect(stale(blank(), description, headerless)).toBe(false);
    expect(stale(rename(blank(), 'educ', 'schooling'), description, headerless)).toBe(true);
  });

  it('on Clean: the finding’s column renamed', () => {
    const renamed = rename(blank(), 'kids', 'children');
    for (const one of [kidsVerdict, kidsBlock]) {
      expect(stale(blank(), one, asks.findings)).toBe(false);
      expect(stale(renamed, one, asks.findings)).toBe(true);
    }
    expect(stale(renamed, rowsBlock, asks.findings)).toBe(false);
  });

  it('on the Estimand page: the question retyped, never another suggestion of the same ask taken up', () => {
    const project = edit({ text })(blank()).project;
    for (const one of [outcome, focus, unit, reading, other]) expect(stale(project, one, asks.estimand)).toBe(false);
    const filled = edit({ outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person' })(project).project;
    for (const one of [reading, other]) expect(stale(filled, one, asks.estimand)).toBe(false);
    for (const one of [outcome, reading, other]) expect(stale(edit({ text: 'What is the effect of experience?' })(project).project, one, asks.estimand)).toBe(true);
    expect(stale(rename(project, 'lwage', 'logwage'), outcome, asks.estimand)).toBe(true);
    expect(stale(rename(project, 'lwage', 'logwage'), focus, asks.estimand)).toBe(false);
  });

  it('terms built from the variable of interest, once that is another than the ask was about', () => {
    const with1 = (column: string) => edit({ text, focus: { column } })(blank()).project;
    expect(stale(with1('educ'), other, asks.estimand)).toBe(false);
    expect(stale(with1('exper'), other, asks.estimand)).toBe(true);
    expect(stale(with1('exper'), reading, asks.estimand)).toBe(false);
    const given = asking({ job: 'estimand', ...meant, estimand: asked }, { outcome: null, focus: null, unit: null, reading: null, builtFromFocus: [] });
    const own = edit({ text, outcome: { column: 'lwage' }, focus: { column: 'educ' } })(blank()).project;
    expect(stale(own, reading, given)).toBe(false);
    expect(stale(edit({ focus: { column: 'exper' } })(own).project, reading, given)).toBe(true);
  });

  it('terms built from an interaction, while the variable of interest is that interaction, built or loaded', () => {
    const answer = { outcome: null, focus: { columns: [id('educ'), id('female')], ...reasoned }, unit: null, reading: null, builtFromFocus: [] };
    const from = asking({ job: 'estimand', ...meant, estimand: { ...asked, outcome: null, focus: null } }, answer);
    const product: TermRecipe = { id: 'r1', name: 'femeduc', kind: 'interaction', inputs: ['female', 'educ'], params: {} };
    const built = edit({ text, focus: { term: 'r1' } })(changeTerms(blank(), { dataset: A, terms: [product] })).project;
    expect(stale(built, other, from)).toBe(false);
    const crossed = setColumnRecipe(blank(), { dataset: A, column: 'tenure', recipe: { kind: 'interaction', inputs: ['educ', 'female'], params: {} }, now: at(20) }).project;
    expect(stale(edit({ text, focus: { column: 'tenure' } })(crossed).project, other, from)).toBe(false);
    expect(stale(edit({ text, focus: { column: 'educ' } })(blank()).project, other, from)).toBe(true);
  });

  it('a question the data could answer, once the page says more; its picked variables, once it is retyped', () => {
    expect(stale(blank(), question, asks.questions)).toBe(false);
    expect(stale(edit({ outcome: { column: 'wage' } })(blank()).project, question, asks.questions)).toBe(true);
    const picked = edit({ text })(blank()).project;
    expect(stale(edit({ outcome: { column: 'lwage' } })(picked).project, focus, asks.questions)).toBe(false);
    expect(stale(edit({ text: 'Mine' })(picked).project, focus, asks.questions)).toBe(true);
  });

  it('on Model: controls added or removed, the order aside, or another estimator', () => {
    const project = chosen();
    const now = (change: Partial<ModelDraft>) => stale(project, logTenure, asks.terms, { draft: { ...draft, ...change } });
    expect(now({})).toBe(false);
    expect(now({ regressors: ['exper', 'educ'] })).toBe(false);
    expect(now({ regressors: ['educ', 'exper', 'female'] })).toBe(true);
    expect(now({ regressors: ['educ'] })).toBe(true);
    expect(now({ estimator: { kind: '2sls', endogenous: 'educ', instruments: ['kids'] } })).toBe(true);
    expect(now({ estimator: null })).toBe(false);
    expect(now({ se: { se: 'HC3' } })).toBe(false);
  });

  it('on Model and Check: the question, the outcome or the variable of interest changed, or a variable renamed', () => {
    const project = chosen();
    const on = (p: Project, one = logTenure) => stale(p, one, asks.terms, { draft });
    expect(on(edit({ text: 'Another question' })(project).project)).toBe(true);
    expect(on(edit({ unit: 'worker' })(project).project)).toBe(true);
    expect(on(edit({ reading: 'causal' })(project).project)).toBe(true);
    const renamedDraft = { draft: { ...draft, regressors: ['educ', 'experience'] } };
    expect(stale(rename(project, 'exper', 'experience'), logTenure, asks.terms, renamedDraft)).toBe(true);
    expect(on(rename(project, 'tenure', 'years'))).toBe(true);
    expect(on(rename(project, 'city', 'town'))).toBe(false);
  });

  it('a 2SLS model asked about, once its instruments are others, their order aside', () => {
    const estimator = { kind: '2sls' as const, endogenous: id('educ'), instruments: [id('kids'), id('female')] };
    const from = asking({ job: 'terms', ...meant, estimand: asked, model: { ...model, estimator } }, { terms: [] });
    const now = (instruments: string[], endogenous = 'educ') => stale(chosen(), logTenure, from, { draft: { ...draft, estimator: { kind: '2sls', endogenous, instruments } } });
    expect(now(['female', 'kids'])).toBe(false);
    expect(now(['kids'])).toBe(true);
    expect(now(['female', 'kids'], 'exper')).toBe(true);
    expect(stale(chosen(), logTenure, from, { draft })).toBe(true);
  });

  it('terms built in Model are told apart by what they are built from', () => {
    const recipes: TermRecipe[] = [
      { id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } },
      { id: 'r2', name: 'exper_cu', kind: 'power', inputs: ['exper'], params: { power: 3 } },
      { id: 'r3', name: 'female_educ', kind: 'interaction', inputs: ['female', 'educ'], params: {} },
      { id: 'r4', name: 'region', kind: 'dummies', inputs: ['region'], params: { base: ['west'], dummies: [{ id: 'd1', name: 'north', values: ['north'] }, { id: 'd2', name: 'south', values: ['south'] }] } },
      { id: 'r5', name: 'log_sq', kind: 'log', inputs: ['exper_sq'], params: { dropNonPositive: false } },
    ];
    const project = waiting(changeTerms(chosen(), { dataset: A, terms: recipes }));
    const labelled = columns.map((c) => (c.name === 'region' ? { ...c, labels: ['west', 'north', 'south'] } : c));
    const sentWith = (terms: AskTerm[], regressors: string[], carried = labelled) => {
      const sent = asking({ job: 'terms', dataset, columns: carried, estimand: asked, model: { estimator: { kind: 'ols' }, terms } }, { terms: [] });
      return stale(project, logTenure, sent, { draft: { ...draft, regressors } });
    };
    const e = id('exper');
    const square: AskTerm = { kind: 'square', of: [e] };
    const north: AskTerm = { kind: 'dummy', where: [{ of: id('region'), is: 'north' }] };
    const set: AskTerm = { kind: 'dummies', of: [id('region')] };
    expect(sentWith([id('educ'), square], ['educ', 'exper_sq'])).toBe(false);
    expect(sentWith([id('educ'), square], ['educ', 'exper_cu'])).toBe(true);
    expect(sentWith([id('educ'), square], ['educ', 'exper'])).toBe(true);
    expect(sentWith([{ kind: 'interaction', of: [id('female'), id('educ')] }], ['female_educ'])).toBe(false);
    expect(sentWith([{ kind: 'interaction', of: [id('female'), e] }], ['female_educ'])).toBe(true);
    expect(sentWith([{ kind: 'log', of: [square] }], ['log_sq'])).toBe(false);
    expect(sentWith([set], ['north', 'south'])).toBe(false);
    expect(sentWith([set], ['north'])).toBe(true);
    expect(sentWith([north], ['north'])).toBe(false);
    expect(sentWith([north], ['south'])).toBe(true);
    expect(sentWith([{ kind: 'dummy', where: [{ of: id('region'), is: null }] }], ['south'], columns)).toBe(false);
  });

  it('on Check: the run on screen has other controls than the one asked about, however its columns are named now', () => {
    const story = new Story().dataset(data).estimand('t1', 2).run('t1', 'A', ['educ', 'exper'], 3).run('t1', 'B', ['educ'], 4);
    const project = waiting(story.project);
    for (const [one, from] of [[ability, asks.omitted], [channel, asks.badControls], [point, asks.points], [concern, asks.review]] as const) {
      expect(stale(project, one, from, { runId: 'A' })).toBe(false);
      expect(stale(project, one, from, { runId: 'B' })).toBe(true);
      expect(stale(rename(project, 'exper', 'experience'), one, from, { runId: 'A' })).toBe(true);
    }
  });

  it('a review, once the SE type is another', () => {
    const story = new Story().dataset(data).estimand('t1', 2).run('t1', 'A', ['educ', 'exper'], 3).run('t1', 'B', ['educ', 'exper'], 4, 526, 'classical');
    const project = waiting(story.project);
    expect(stale(project, concern, asks.review, { runId: 'B' })).toBe(true);
    expect(stale(project, point, asks.points, { runId: 'B' })).toBe(false);
    const clustered = asking({ job: 'review', ...meant, estimand: asked, model, se: { type: 'cluster', by: id('region') }, cards: [] }, { concerns: [] });
    const by = (clusterBy: string) => stale(project, concern, clustered, { draft: { ...draft, se: { se: 'cluster', clusterBy } } });
    expect(by('region')).toBe(false);
    expect(by('city')).toBe(true);
  });

  it('the estimand on another dataset than the one asked about', () => {
    const two = new Story().dataset(data).dataset({ ...data, meta: { ...data.meta, hash: hash('d') } }, 2).blank('t1', 3);
    const project = pickDataset(waiting(edit({ text })(two.project).project), { threadId: 't1', dataset: hash('d'), now: at(20) }).project;
    expect(stale(project, unit, asks.estimand)).toBe(true);
  });
});
