// A 2SLS model's own cards (P2.3): the first stage's strength, the instruments' two questions under what the data can say
// of them, OLS against 2SLS, and the SEs. Everything here shows before the lock: none of it has the result's sign or size.
import type { CardState, RunView, SeType, VariableRef } from '@ceteris/contracts';
import { sameRef } from '@ceteris/project';
import { actions } from '../../../state';
import { attempt } from '../../../ui/failure';
import { ChoiceGroup } from '../../../ui/fields';
import { formatCount } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { Table, Td, Th } from '../../../ui/table';
import { Weak, formats, listed, oncePerSe, seName, type Precision } from '../shared';
import { instrumentAnswers, type InstrumentAnswer } from './answers';
import { reasonedLine, withoutNumbers } from './cards';
import { InstrumentDiagram } from './diagrams';
import { unsure, type Saved } from './Reasoning';
import { answered, NoView, Said, Waiting, WithoutView, written, type Evidence } from './TestCards';

type Named = { name: string; ref: VariableRef };
/** The run's instruments and the regressor they stand in for, under the run's names. */
export type IvModel = { endogenous: Named; instruments: Named[] };

/** One instrument's answers, and a save that keeps whatever the change leaves out. */
export type InstrumentSaved = { name: string; answer: InstrumentAnswer; save: (change: Partial<InstrumentAnswer>) => void };

/** 2SLS.4's stored answers for the model's instruments, and the card's one mark, which covers them all. */
export function savedInstruments(threadId: string, cards: CardState[], { endogenous, instruments }: IvModel): Pick<Saved, 'reasoned' | 'save'> & { each: InstrumentSaved[] } {
  const isOf = ({ ref }: Named) => (a: InstrumentAnswer) => sameRef(a.instrument, ref) && sameRef(a.endogenous, endogenous.ref);
  const read = (from: CardState[]) => instruments.map((i): InstrumentAnswer => instrumentAnswers(from).find(isOf(i)) ?? { instrument: i.ref, endogenous: endogenous.ref, reasoned: false });
  const write = (change: (answer: InstrumentAnswer, at: number) => InstrumentAnswer) => {
    attempt(
      actions.setCard(threadId, (now) => {
        const next = read(now).map(change);
        const others = instrumentAnswers(now).filter((a) => !instruments.some((i) => isOf(i)(a)));
        return { card: 'iv4', status: next.every((a) => a.reasoned) ? 'reasoned' : 'cant-test', answers: { instruments: [...others, ...next] } };
      }),
    );
  };
  const answers = read(cards);
  return {
    reasoned: answers.every((a) => a.reasoned),
    save: ({ reasoned }) => {
      if (reasoned !== undefined) write((a) => ({ ...a, reasoned }));
    },
    each: answers.map((answer, i) => ({
      name: instruments[i]?.name ?? '',
      answer,
      save: (change) => {
        write((a, j) => (i === j ? { ...a, ...change } : a));
      },
    })),
  };
}

/** One F per SE type, the model's own first, under a heading that names what is tested. */
function FTable({ head, what, rows, precision }: { head: string; what: string; rows: { se: string; statistic: string; p: number }[]; precision: Precision }) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>{head}</Th>
          <Th>SEs</Th>
          <Th num>Statistic</Th>
          <Th num>p</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={row.se}>
            <Td>{i === 0 ? what : ''}</Td>
            <Td>{row.se}</Td>
            <Td num>{row.statistic}</Td>
            <Td num>{formats(precision).p(row.p)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/** 2SLS.3's row in Check's list. */
export function relevanceFinding(first: RunView['firstStage'], precision: Precision): string {
  if (!first) return '';
  if (!('stat' in first.f)) return 'First-stage F can’t be given';
  return `${first.weak ? 'Weak: first' : 'First'}-stage F ${formats(precision).stat(first.f.stat)}`;
}

export function Relevance({ evidence, model: { endogenous, instruments }, precision }: { evidence: Evidence; model: IvModel; precision: Precision }) {
  const { view } = evidence;
  const first = view?.firstStage;
  if (!first) return <NoView evidence={evidence} />;
  const { f } = first;
  if (!('stat' in f)) return <Said items={[{ lead: 'The first-stage F can’t be given, so nothing here says whether the instruments are weak', why: f.unavailable }]} />;
  const stat = (x: number, df: number[]) => `F(${df.map(formatCount).join(', ')}) = ${formats(precision).stat(x)}`;
  return (
    <>
      <p className="read">
        {first.weak ? (
          <Weak />
        ) : (
          <>
            <b>Strong enough by the rule of thumb of 10.</b> The {instruments.length === 1 ? 'instrument moves' : 'instruments move'} {endogenous.name}.
          </>
        )}
      </p>
      <FTable
        head="First-stage F"
        what={instruments.map((i) => i.name).join(', ')}
        rows={oncePerSe([{ se: seName(view.seType), statistic: stat(f.stat, f.df), p: f.p }, ...('statistic' in f.classical ? [{ se: 'classical', statistic: stat(f.classical.statistic, f.classical.df), p: f.classical.p }] : [])])}
        precision={precision}
      />
      <p className="small muted">
        Weak isn’t the same as unrelated: the rank condition only rules out instruments unrelated to {endogenous.name}. The rule of 10 (Staiger and Stock 1997) was derived for the classical F.{' '}
        <InfoLink entry="weak" />
      </p>
    </>
  );
}

const ANSWERS = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'unsure', label: unsure },
] as const;

function Ask({ id, label, saved, about }: { id: string; label: string; saved: InstrumentSaved; about: 'only' | 'unrelated' }) {
  const kept = saved.answer[`${about}Why`] ?? '';
  const [why, setWhy] = useDraft(usePlaceKey(), id, kept);
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <ChoiceGroup label={label} value={saved.answer[about] ?? null} options={[...ANSWERS]} onChange={(next) => { saved.save({ [about]: next }); }} />
      <input
        className="field-input"
        placeholder="Why?"
        aria-label={`Why? ${label}`}
        value={why}
        onChange={(event) => {
          setWhy(event.target.value);
        }}
        onBlur={() => {
          if (why.trim() !== kept) saved.save({ [`${about}Why`]: why.trim() });
        }}
      />
    </div>
  );
}

/** What the data can say of the instruments together, which is never that they are valid (rule 7). */
function Overidentification({ evidence: { view, tests }, model: { instruments }, se, precision }: { evidence: Evidence; model: IvModel; se: SeType; precision: Precision }) {
  if (instruments.length === 1)
    return (
      <p className="read">
        <b>One instrument: nothing in the data can test it.</b> It rests on your reasoning. <InfoLink entry="exclusion" />
      </p>
    );
  if (!view) return <WithoutView kinds={['overid']} tests={tests} rest={[]} />;
  if (!tests.overid) return <Waiting />;
  const [test] = answered(tests.overid);
  if (!test) return <Said items={withoutNumbers(['overid'], tests)} />;
  const f = formats(precision);
  return (
    <>
      <p className="read">
        {test.conclusion.significant ? (
          <b>At least one instrument, or the model, is wrong.</b>
        ) : (
          <>
            <b>The instruments agree with each other.</b> That can’t show that any of them is valid.
          </>
        )}{' '}
        <InfoLink entry="exclusion" />
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Overidentification test</Th>
            <Th num>Statistic</Th>
            <Th num>p</Th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <Td>{se === 'classical' ? 'Sargan’s test (classical)' : `Wooldridge’s robust score test (${seName(se)})`}</Td>
            <Td num>{written(test.test, test, f.stat)}</Td>
            <Td num>{f.p(test.p)}</Td>
          </tr>
        </tbody>
      </Table>
    </>
  );
}

export function Exclusion({ evidence, model, each, se, precision }: { evidence: Evidence; model: IvModel; each: InstrumentSaved[]; se: SeType; precision: Precision }) {
  const { endogenous, instruments } = model;
  const wrong = each.filter(({ answer }) => answer.only === 'no' || answer.unrelated === 'no').map((i) => i.name);
  const right = each.every(({ answer }) => answer.only === 'yes' && answer.unrelated === 'yes');
  return (
    <>
      <Overidentification evidence={evidence} model={model} se={se} precision={precision} />
      <InstrumentDiagram instruments={instruments.map((i) => i.name)} endogenous={endogenous.name} outcome={evidence.outcome} />
      <div className="iv-asks">
        {each.map((saved) => (
          <section key={saved.name} className="iv-ask" aria-label={saved.name}>
            <h3 className="check-lab">{saved.name}</h3>
            <Ask id={`only:${saved.name}:${endogenous.name}`} about="only" saved={saved} label={`Does ${saved.name} affect ${evidence.outcome} only through ${endogenous.name}?`} />
            <Ask id={`unrelated:${saved.name}:${endogenous.name}`} about="unrelated" saved={saved} label={`Is ${saved.name} unrelated to what the model leaves out, such as ability?`} />
          </section>
        ))}
      </div>
      {wrong.length > 0 ? (
        <p className="read">
          <b>
            {listed(wrong)} can’t be {wrong.length === 1 ? 'a valid instrument' : 'valid instruments'}, as you answered:
          </b>{' '}
          2SLS is biased.
        </p>
      ) : (
        right && (
          <p className="read">
            <b>Valid, as you answered.</b> The data can’t show it, so it is your reasoning.
          </p>
        )
      )}
    </>
  );
}

/** 2SLS.4's row in Check's list. */
export const exclusionFinding = (rejects: boolean, reasoned: boolean[]) =>
  rejects ? 'Rejects: the instruments don’t agree' : reasonedLine(reasoned);

/** 2SLS.5, which no test here checks. */
export function ErrorSpread({ evidence }: { evidence: Evidence }) {
  const { view } = evidence;
  if (!view) return <NoView evidence={evidence} />;
  return (
    <p className="read">
      {view.seType === 'classical' ? (
        <>
          <b>Not checked: classical SEs assume it.</b> They take the same error variance in every row. HC1 allows for a failure.
        </>
      ) : (
        <>
          <b>{spreadFinding(view)}.</b> They let the error variance differ between rows, so the t and F tests don’t rest on this. Nothing here has tested it.
        </>
      )}{' '}
      <InfoLink entry="se" />
    </p>
  );
}

export const spreadFinding = ({ seType, clusterBy }: RunView) =>
  seType === 'classical' ? 'Classical SEs assume it' : seType === 'cluster' ? `Handled by the SEs clustered by ${clusterBy ?? ''}` : 'Handled by robust SEs';

export const endogeneityFinding = (rejects: boolean) => (rejects ? 'Consistent with using instruments' : 'No evidence they differ');

export function Endogeneity({ evidence: { view, tests }, model: { endogenous }, precision }: { evidence: Evidence; model: IvModel; precision: Precision }) {
  if (!view) return <WithoutView kinds={['endogeneity']} tests={tests} rest={[]} />;
  if (!tests.endogeneity) return <Waiting />;
  const [test] = answered(tests.endogeneity);
  if (!test) return <Said items={withoutNumbers(['endogeneity'], tests)} />;
  const { stat } = formats(precision);
  return (
    <>
      <p className="read">
        {test.conclusion.significant ? (
          <>
            <b>OLS and 2SLS differ.</b> That is consistent with using instruments.
          </>
        ) : (
          <>
            <b>No evidence that OLS and 2SLS differ.</b> OLS would be more precise. The choice is yours.
          </>
        )}
      </p>
      <FTable
        head="Do they differ?"
        what={`Endogeneity of ${endogenous.name}`}
        rows={oncePerSe([
          { se: seName(view.seType), statistic: written(test.test, test, stat), p: test.p },
          ...(test.classical ? [{ se: 'classical', statistic: written(test.test, test.classical, stat), p: test.classical.p }] : []),
        ])}
        precision={precision}
      />
      <p className="small muted">
        Means something only if the instruments are valid (2SLS.4) and strong (2SLS.3). <InfoLink entry="endogeneity" />
      </p>
    </>
  );
}
