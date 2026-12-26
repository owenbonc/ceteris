// Whether what an answer was about has changed since it was asked (P3.3, Asking again), judged by what was sent.
import { ASK_LIMITS, type Ask, type AskRequest, type AskTerm, type Dataset, type Estimand, type Project, type Suggestion, type VariableRef } from '@ceteris/contracts';
import { draftOf, type ModelDraft } from './panel';
import { datasetOf, runOf, sameValue, threadOf } from './project';
import { isField, isKind } from './replaced';
import { isProductOf } from './term-forms';
import { columnName, columnRecipes, refOf, specNow, termNames, variableName } from './variables';

/** The model on screen: the draft being built on Model, or the run Check shows. */
export type ModelInView = { draft: ModelDraft } | { runId: string };

const cut = (text: string, most: number) => Array.from(text).slice(0, most).join('');

/** What a variable that was not sent, or is named otherwise now, stands as: no id a request uses. */
const UNSENT: AskTerm = 'unsent';

/** The project's variables as the ask would name them now, a column by the id it was sent under while it has that name. */
function namedNow({ meta, clean, terms: recipes }: Dataset, sent: AskRequest['columns']) {
  const ids = new Map(
    meta.columns.flatMap((c, i) => {
      const name = columnName(c.name, clean);
      // A name that may itself be data is sent as the column's place in the file (rule 1).
      const as = sent.find((s) => s.name === cut(name, ASK_LIMITS.name) || (name === c.name && s.name === `column ${String(i + 1)}`));
      return as ? [[c.name, as.id] as const] : [];
    }),
  );
  const refTo = (name: string) => refOf(name, meta.columns, clean, recipes);
  const category = (input: string, value: unknown) => {
    const ref = refTo(input);
    const id = ref && 'column' in ref ? ids.get(ref.column) : undefined;
    const label = cut(String(value), ASK_LIMITS.name);
    return sent.find((s) => s.id === id)?.labels?.includes(label) ? label : null;
  };

  function term(ref: VariableRef | null): AskTerm {
    if (ref === null) return UNSENT;
    if ('column' in ref) return ids.get(ref.column) ?? UNSENT;
    const recipe = recipes.find((r) => r.id === ref.term);
    if (!recipe) return UNSENT;
    const parts = recipe.inputs.map((input) => term(refTo(input)));
    const [a = UNSENT, b = UNSENT] = parts;
    switch (recipe.kind) {
      case 'power':
        return { kind: recipe.params.power === 2 ? 'square' : 'cube', of: [a] };
      case 'log':
      case 'rescale':
        return { kind: recipe.kind, of: [a] };
      case 'interaction':
        return { kind: recipe.kind, of: [a, b] };
      case 'dummies': {
        const values = recipe.params.dummies.find((d) => d.id === ref.dummy)?.values ?? [];
        return { kind: 'dummy', where: recipe.inputs.map((input, i) => ({ of: parts[i] ?? UNSENT, is: category(input, values[i]) })) };
      }
    }
  }
  /** As sent: null for a term that names more columns than an ask carries of one. */
  const one = (ref: VariableRef | null): AskTerm | null => {
    const named = ref && term(ref);
    return named && size(named) <= ASK_LIMITS.inputs ? named : null;
  };
  /** An equation's terms, a whole set of dummies as one. */
  const list = (names: string[]): AskTerm[] =>
    names.flatMap((name) => {
      const ref = refTo(name);
      const recipe = ref && 'term' in ref ? recipes.find((r) => r.id === ref.term) : undefined;
      if (recipe?.kind !== 'dummies' || !termNames(recipe).every((dummy) => names.includes(dummy))) return ref ? (one(ref) ?? []) : [UNSENT];
      return [{ kind: recipe.kind, of: recipe.inputs.map((input) => term(refTo(input))) }];
    });
  return { ids, one, list };
}
type NamedNow = ReturnType<typeof namedNow>;

const size = (term: AskTerm): number => (typeof term === 'string' ? 1 : (term.kind === 'dummy' ? term.where.map(({ of }) => of) : term.of).reduce((sum, part) => sum + size(part), 0));
const sameSet = (a: AskTerm[], b: AskTerm[]) => a.every((x) => b.some((y) => sameValue(x, y))) && b.every((y) => a.some((x) => sameValue(x, y)));

/** The loaded columns a suggestion names: once one is called something else, what it says was about another name. */
function columnsNamed(one: Suggestion, { meta }: Dataset): string[] {
  const variable = (value: { column: string } | { interaction: [string, string] }) => ('column' in value ? [value.column] : value.interaction);
  if (isKind(one, 'description') || isKind(one, 'type')) return [one.target.column];
  if (isKind(one, 'builtFrom')) return [one.target.column, ...one.value.inputs];
  if (isKind(one, 'finding') || isKind(one, 'block')) {
    // A column's name may hold a colon, so the longest that fits is the key's.
    const fits = meta.columns.map((c) => c.name).filter((name) => one.target.finding.startsWith(`code:${name}:`));
    return fits.sort((a, b) => b.length - a.length).slice(0, 1);
  }
  if (isField(one, 'outcome') || isField(one, 'focus') || isField(one, 'builtFromFocus')) return variable(one.value);
  if (isKind(one, 'question')) return [one.value.outcome.column, ...variable(one.value.focus)];
  if (isKind(one, 'term')) return [one.value.column];
  if (isKind(one, 'candidate')) return [one.value.column, one.value.proxy].filter((name) => name !== null);
  return [];
}

/**
 * Whether the suggestion's answer is out of date: its dataset is another now, a column it names has been renamed, or what
 * its job was asked about differs from what was sent. On Data and Clean that is the columns alone, and a type's own type;
 * on the Estimand page the question and the fields the user had filled, so that taking up one suggestion never ages the
 * others of its ask; for a suggested question the fields; on Model and Check the whole estimand, the estimator and the
 * terms as a set, and for a review the SE type. model: the one on screen, null where a suggestion is about none.
 */
export function outOfDate(project: Project, { suggestion, ask, model }: { suggestion: Suggestion; ask: Ask; model: ModelInView | null }): boolean {
  const { sent, dataset: hash } = ask;
  const data = datasetOf(project, hash);
  const now = namedNow(data, sent.columns);
  if (columnsNamed(suggestion, data).some((column) => !now.ids.has(column))) return true;
  if (isKind(suggestion, 'type')) {
    const { column } = suggestion.target;
    return sent.columns.find((c) => c.id === now.ids.get(column))?.type !== data.meta.columns.find((c) => c.name === column)?.kind;
  }
  if (!('threadId' in suggestion.target) || sent.job === 'columns' || sent.job === 'findings') return false;

  const { threadId } = suggestion.target;
  const { dataset, estimand } = threadOf(project, threadId);
  if (dataset !== hash) return true;
  const fields = fieldsNow(estimand, now);
  const changed = (['outcome', 'focus', 'unit', 'reading'] as const).filter((field) => !sameValue(fields[field], sent.estimand[field]));
  if (sent.job === 'questions') return isKind(suggestion, 'question') ? changed.length > 0 : !answeredQuestions(ask).includes(asked(estimand));
  if (asked(estimand) !== sent.estimand.question.trim()) return true;
  if (sent.job === 'estimand') {
    return changed.some((field) => sent.estimand[field] !== null) || (isField(suggestion, 'builtFromFocus') && sent.estimand.focus === null && !isAnswersFocus(ask, estimand.focus, data, now));
  }
  if (changed.length > 0) return true;
  if (!model) throw new Error('Whether this is out of date depends on the model on screen.');
  return modelChanged(sent, 'draft' in model ? model.draft : draftOf(specNow(project, data, runOf(project, threadId, model.runId))), data, now);
}

const asked = ({ text }: Estimand) => cut(text, ASK_LIMITS.question).trim();

const fieldsNow = ({ outcome, focus, unit, reading }: Estimand, now: NamedNow) => ({
  outcome: now.one(outcome),
  focus: now.one(focus),
  unit: cut(unit?.trim() ?? '', ASK_LIMITS.name) || null,
  reading,
});

/** The questions the ask suggested, one of which the user picked. */
const answeredQuestions = ({ ended }: Ask): string[] =>
  ended?.how === 'answered' && ended.answer.job === 'questions' ? ended.answer.questions.map(({ question }) => cut(question.trim(), ASK_LIMITS.question).trim()) : [];

/** Whether the variable of interest is still the one the answer named beside the terms built from it, or is yet to be picked. */
function isAnswersFocus({ ended }: Ask, focus: VariableRef | null, { meta, clean, terms }: Dataset, { ids }: NamedNow): boolean {
  if (focus === null || ended?.how !== 'answered' || ended.answer.job !== 'estimand' || !ended.answer.focus) return true;
  const [a, b] = ended.answer.focus.columns.map((id) => meta.columns.find((c) => ids.get(c.name) === id)?.name);
  if (a === undefined) return false;
  if (b === undefined) return 'column' in focus && focus.column === a;
  const name = variableName(focus, clean, terms);
  const recipe = 'term' in focus ? terms.find((r) => r.id === focus.term) : name === null ? undefined : columnRecipes(meta.columns, clean)[name];
  return recipe !== undefined && isProductOf(recipe, [columnName(a, clean), columnName(b, clean)]);
}

type DesignRequest = Extract<AskRequest, { model: unknown }>;

function modelChanged(sent: DesignRequest, { regressors, estimator, se }: ModelDraft, data: Dataset, now: NamedNow): boolean {
  if (!sameSet(now.list(regressors), sent.model.terms)) return true;
  // A cross-section has no estimator to choose (P2.2).
  const none = data.panel ? null : 'ols';
  const [is, was] = [estimator ?? none, sent.model.estimator];
  if ((typeof is === 'string' || is === null ? is : is.kind) !== (was?.kind ?? none)) return true;
  if (typeof is === 'object' && is && was?.kind === '2sls') {
    if (!sameSet(now.list([is.endogenous]), [was.endogenous]) || !sameSet(now.list(is.instruments), was.instruments)) return true;
  }
  if (sent.job !== 'review') return false;
  const by = se.se === 'cluster' ? now.list([se.clusterBy]) : [];
  return se.se !== sent.se.type || !sameSet(by, 'by' in sent.se ? [sent.se.by] : []);
}
