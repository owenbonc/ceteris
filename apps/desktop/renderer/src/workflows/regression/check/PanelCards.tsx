// The cards of a fixed or random effects model that the MLR cards have no body for (P2.2): the Hausman card, the ones the
// SEs clustered by unit handle, and the questions asked of what changes over time.
import type { FixedEffectsTerms, FrameKey, ModelSpec, Panel, RunView } from '@ceteris/contracts';
import type { ReactNode } from 'react';
import { article } from '../../../shell/datasets/logic';
import { useRequest } from '../../../shell/datasets/requests';
import { InfoLink } from '../../../ui/help';
import { Name, type Words } from '../../../ui/name';
import { Table, Td, Th } from '../../../ui/table';
import { names } from '../model/Refusal';
import { FewClusters, NO_TEXTBOOK, decidingP, formats, pText, type Precision, type RowGroups } from '../shared';
import { hausmanVerdict, withoutNumbers, type PanelKind, type PanelReasoningId } from './cards';
import { Question, unsure, Verdict, type Saved } from './Reasoning';
import { answered, NoView, ResidualPlot, Said, Waiting, WithoutView, written, type Evidence } from './TestCards';

export type PanelModel = Panel & { kind: PanelKind };

const Sentence = ({ words }: { words: Words }) => words.map((word, i) => (typeof word === 'string' ? word : <Name key={i}>{word.name}</Name>));

/** The regressors the Hausman test left out, sorted by why: fixed effects can't hold them, or every unit shares them. unsaid: before the engine has given the reasons. */
export type LeftOut = { never: string[]; collinear: string[]; shared: string[]; unsaid: string[]; periods: boolean };

export function leftOut(regressors: string[], compared: string[], held: FixedEffectsTerms | null, periods: ReadonlySet<string>): LeftOut {
  const left = regressors.filter((term) => !compared.includes(term));
  const never = left.filter((term) => held?.neverChange.includes(term));
  const rest = left.filter((term) => !never.includes(term) && !periods.has(term));
  const inSets = new Set(held?.collinear.flatMap((set) => set.terms));
  return {
    never,
    collinear: rest.filter((term) => inSets.has(term)),
    shared: held ? rest.filter((term) => !inSets.has(term)) : [],
    unsaid: held ? [] : rest,
    periods: left.some((term) => periods.has(term)),
  };
}

/** Asked only while the test compares fewer terms than the model has. */
export function useLeftOut(spec: ModelSpec, key: FrameKey, panel: PanelModel | null, tests: Evidence['tests'], periods: ReadonlySet<string>): LeftOut | null {
  const compared = answered(tests.hausman)[0]?.terms;
  const some = panel !== null && compared !== undefined && spec.regressors.some((term) => !compared.includes(term));
  const { data } = useRequest('fixedEffectsTerms', some ? { key, spec: { ...spec, estimator: { kind: 'fe', unit: panel.unit } }, time: panel.time } : null);
  return some ? leftOut(spec.regressors, compared, data, periods) : null;
}

/** "Leaves out educ, which never changes within nr, and the period dummies, which are the same for every nr in a year." */
export function leftOutWords(left: LeftOut, { unit, time }: Panel): Words {
  const which = (terms: string[], one: Words, many: Words): Words[] => (terms.length === 0 ? [] : [[...names(terms), ...(terms.length === 1 ? one : many)]]);
  const inPeriod: Words = time === null ? [' in a period'] : [` in ${article(time)} `, { name: time }];
  const parts = [
    ...which(left.never, [', which never changes within ', { name: unit }], [', which never change within ', { name: unit }]),
    ...which(left.collinear, [', which the unit effects and the other regressors already hold'], [', which the unit effects and the other regressors already hold']),
    ...which(left.shared, [', which is the same for every ', { name: unit }, ...inPeriod], [', which are the same for every ', { name: unit }, ...inPeriod]),
    ...which(left.unsaid, [], []),
    ...(left.periods ? [['the period dummies, which are the same for every ', { name: unit }, ...inPeriod]] : []),
  ];
  return ['Leaves out ', ...parts.flatMap((part, i) => (i === 0 ? part : [i === parts.length - 1 ? ', and ' : ', ', ...part])), '.'];
}

/** The Hausman card's row in Check's list. silent: the variable of interest, when the test can't speak for it. */
export function hausmanFinding(kind: PanelKind, rejects: boolean, silent: string | null): string {
  if (silent !== null) return `Can’t speak for ${silent}; ${rejects ? 'rejects' : 'no evidence against'} for the rest`;
  if (rejects) return kind === 're' ? 'Rejects: the estimates differ' : 'Consistent with fixed effects';
  return kind === 're' ? 'No evidence against' : 'No evidence that they differ';
}

/** The verdict, bold, and what it means for the estimator chosen. */
function verdictWords(kind: PanelKind, rejects: boolean, unit: string): [string, Words] {
  if (!rejects)
    return kind === 're'
      ? ['No evidence against random effects: the two estimates don’t clearly differ.', []]
      : ['No evidence that they differ.', ['Random effects would be more precise; the choice is yours.']];
  return [
    'The robust test rejects: the fixed and random effects estimates differ.',
    kind === 're' ? ['Evidence that what is fixed about each ', { name: unit }, ' is related to a regressor, which random effects rules out.'] : ['That is consistent with your choice of fixed effects.'],
  ];
}

export function Hausman({ evidence: { view, tests, focus }, panel, left, precision }: { evidence: Evidence; panel: PanelModel; left: LeftOut | null; precision: Precision }) {
  if (!view) return <WithoutView kinds={['hausman']} tests={tests} rest={[]} />;
  if (!tests.hausman) return <Waiting />;
  const { kind, unit } = panel;
  const byReasoning = (
    <p className="small muted">
      Choose the estimator by reasoning ({kind === 're' ? 'RE.4' : 'FE.4'}), not by this test: picking whichever a test prefers distorts the final result. <InfoLink entry="estimator" />
    </p>
  );
  const [test] = answered(tests.hausman);
  if (!test?.textbook)
    return (
      <>
        {hausmanVerdict(tests.hausman) === 'nothing-to-compare' && tests.hausman.state === 'failed' ? (
          <Said items={[{ lead: 'Nothing to compare', why: tests.hausman.message }]} />
        ) : (
          <Said items={withoutNumbers(['hausman'], tests)} />
        )}
        {byReasoning}
      </>
    );
  const f = formats(precision);
  const { textbook } = test;
  const rejects = test.conclusion.significant;
  const [verdict, then] = verdictWords(kind, rejects, unit);
  const compared = test.terms ?? [];
  const silent = !compared.includes(focus);
  return (
    <>
      {silent && (
        <p className="read">
          <b>
            This test can’t speak for <Name>{focus}</Name>
          </b>
          , your variable of interest
          {left?.never.includes(focus) ? (
            <>
              : it never changes within <Name>{unit}</Name>, so fixed effects has no estimate of it to compare.
            </>
          ) : (
            ', which its comparison leaves out.'
          )}
        </p>
      )}
      <p className="read">
        {silent ? (
          <b>For the other regressors, {rejects ? 'the robust test rejects: the two estimates differ.' : 'no evidence that the two estimates differ.'}</b>
        ) : (
          <>
            <b>{verdict}</b> <Sentence words={then} />
          </>
        )}
      </p>
      <div className="hausman-room">
        <Table className="hausman">
          <thead>
            <tr>
              <Th>Test</Th>
              <Th>Assumes</Th>
              <Th num>Statistic</Th>
              <Th num>p</Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <Td>
                <b>Robust</b>
                <span className="hausman-sets small muted">sets the status</span>
              </Td>
              <Td>
                nothing about how errors move within <Name>{view.clusterBy ?? unit}</Name>
              </Td>
              <Td num>{written(test.test, test, f.stat)}</Td>
              <Td num>{f.p(test.p)}</Td>
            </tr>
            <tr>
              <Td>Textbook Hausman</Td>
              {'unavailable' in textbook ? (
                <Td colSpan={3} className="muted">
                  {NO_TEXTBOOK}
                </Td>
              ) : (
                <>
                  <Td>no heteroskedasticity, no serial correlation</Td>
                  <Td num>{`χ²(${String(textbook.df)}) = ${f.stat(textbook.statistic)}`}</Td>
                  <Td num>{f.p(textbook.p)}</Td>
                </>
              )}
            </tr>
          </tbody>
        </Table>
      </div>
      <p className="small">
        <Sentence words={['Compares ', ...names(compared), '. ', ...(left ? leftOutWords(left, panel) : [])]} />
      </p>
      {byReasoning}
    </>
  );
}

const ASSUMED: Record<'fe5' | 're5' | 'fe6', { what: string; lets: Words }> = {
  fe5: { what: 'the same error variance in every row', lets: ['the error variance differ between rows'] },
  re5: { what: 'the same error variance in every row and one variance for the unit effect', lets: ['either variance differ'] },
  fe6: { what: 'errors that don’t move together over time', lets: ['the errors of one unit move together over time'] },
};

/** FE.5, RE.5 and FE.6, which no test here checks: clustered SEs allow for a failure, classical ones assume there is none. */
export function HandledBySes({ card, evidence, unit, groups }: { card: keyof typeof ASSUMED; evidence: Evidence; unit: string; groups: RowGroups }) {
  const { view } = evidence;
  if (!view) return <NoView evidence={evidence} />;
  const { what, lets } = ASSUMED[card];
  return view.seType === 'cluster' ? (
    <p className="read">
      <b>
        Handled by the SEs clustered by <Name>{view.clusterBy ?? unit}</Name>.
      </b>{' '}
      They let <Sentence words={lets} />, so the t and F tests don’t rest on this. Nothing here has tested it. <InfoLink entry="se" />
      <FewClusters run={view} groups={groups} />
    </p>
  ) : (
    <p className="read">
      <b>Not checked: classical SEs assume it.</b> They take {what}. SEs clustered by <Name>{unit}</Name> allow for a failure. <InfoLink entry="se" />
    </p>
  );
}

export const handledFinding = ({ seType, clusterBy }: Pick<RunView, 'seType' | 'clusterBy'>) => (seType === 'cluster' ? `Handled by the SEs clustered by ${clusterBy ?? ''}` : 'Classical SEs assume it');

const YES_NO = [
  { value: 'no', label: 'No' },
  { value: 'yes', label: 'Yes' },
  { value: 'unsure', label: unsure },
] as const;
type Said3 = (typeof YES_NO)[number]['value'];
const answerOf = (saved: Saved, key: string): Said3 | null => YES_NO.find((o) => o.value === saved.answers[key])?.value ?? null;

function Ask({ saved, id, label }: { saved: Saved; id: string; label: string }) {
  return <Question label={label} value={answerOf(saved, id)} options={[...YES_NO]} onChange={(next) => { saved.save({ answers: { [id]: next } }); }} />;
}

/** FE.1 and 2SLS.1, whose shape no test here checks: the residual plot, then whether the effect could bend or differ. */
export function UntestedShape({ saved, evidence, precision, transformed }: { saved: Saved; evidence: Evidence; precision: Precision; transformed: boolean }) {
  const { view, diagnose, focus } = evidence;
  const bends = answerOf(saved, 'bends');
  const differs = answerOf(saved, 'differs');
  const missing = [bends === 'yes' && 'a square or a log', differs === 'yes' && 'an interaction'].filter((what) => what !== false);
  return (
    <>
      {precision === 'display' && (view ? <ResidualPlot diagnose={diagnose} view={view} label={`Scatter of the ${transformed ? 'transformed ' : ''}model's residuals against its fitted values, with a dashed line at zero.`} /> : <NoView evidence={evidence} />)}
      <div className="duo">
        <Ask saved={saved} id="bends" label={`Could the effect of ${focus} bend?`} />
        <Ask saved={saved} id="differs" label="Could it differ between groups?" />
      </div>
      <Verdict saved={saved}>
        {missing.length > 0 ? (
          <>
            <b>{missing.join(' and ').replace(/^./, (c) => c.toUpperCase())} may belong in the model.</b> Build it on Model.
          </>
        ) : bends === 'no' && differs === 'no' ? (
          <>
            <b>A straight line for every group, as you answered.</b> No test here checks it, so it is your reasoning.
          </>
        ) : null}
      </Verdict>
    </>
  );
}

/** FE.4's feedback and lagged-outcome questions, and RE.4's about the unit effect. */
export function StrictExogeneity({ saved, id, focus, outcome, unit }: { saved: Saved; id: Extract<PanelReasoningId, 'fe4-feedback' | 'fe4-lagged' | 're4-unit'>; focus: string; outcome: string; unit: string }) {
  const { label, about, said } = (
    {
      'fe4-feedback': {
        label: `Could a shock to ${outcome} change ${focus}, or another regressor, in a later period?`,
        about: `For example, when a low ${outcome} in one period leads to a change in ${focus} in the next.`,
        said: {
          yes: [`Feedback from ${outcome}:`, ' the estimate is biased, and more units don’t fix it.'],
          no: ['No feedback, as you answered.', ' The data can’t show it, so it is your reasoning.'],
        },
      },
      'fe4-lagged': {
        label: `Is an earlier ${outcome} among the regressors?`,
        about: `A lagged ${outcome} carries the error of the period it comes from.`,
        said: {
          yes: ['A lagged outcome biases this estimator,', ' most when each unit has few periods.'],
          no: ['No lagged outcome, as you answered.', ''],
        },
      },
      're4-unit': {
        label: `Is what is fixed about each ${unit}, such as ability, management or geography, related to the regressors?`,
        about: 'Random effects assumes it isn’t. Fixed effects doesn’t need the assumption.',
        said: {
          yes: ['Random effects is biased then.', ' Fixed effects holds what is fixed about each unit constant.'],
          no: ['Unrelated, as you answered.', ' The Hausman card can show evidence against it, never for it.'],
        },
      },
    } satisfies Record<typeof id, { label: string; about: string; said: Record<'yes' | 'no', [string, string]> }>
  )[id];
  const answer = answerOf(saved, 'answer');
  const found: ReactNode = (answer === 'yes' || answer === 'no') && (
    <>
      <b>{said[answer][0]}</b>
      {said[answer][1]}
    </>
  );
  return (
    <>
      <Ask saved={saved} id="answer" label={label} />
      <p className="small muted">{about}</p>
      <Verdict saved={saved}>{found}</Verdict>
    </>
  );
}

/** The Hausman card's row, with its p in the list's expanded view; nothing until the test answers. */
export function hausmanRow(evidence: Evidence, kind: PanelKind, precision: Precision): string {
  const [test] = answered(evidence.tests.hausman);
  if (!test) return '';
  const said = hausmanFinding(kind, test.conclusion.significant, test.terms?.includes(evidence.focus) ? null : evidence.focus);
  return precision === 'full' ? `${said} · p ${pText(formats('full').p(decidingP(test)))}` : said;
}
