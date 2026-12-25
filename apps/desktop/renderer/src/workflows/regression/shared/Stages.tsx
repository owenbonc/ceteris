// 2SLS's two other regressions (P2.3): the first stage, which shows before the lock, and the reduced form, which a view
// carries only once its run is revealed (rule 5). Each is a card that opens and closes from its header.
import type { RunView } from '@ceteris/contracts';
import { useState } from 'react';
import { ExpandButton, Panel } from '../../../ui/card';
import { formatCount } from '../../../ui/format';
import { ExpandView } from '../../../ui/overlays';
import { Table, Td, Th } from '../../../ui/table';
import { oncePerSe, seName } from './hypothesis';
import { CoefTable, formats, type Precision } from './ResultsTable';
import './shared.css';

/** What a first-stage F under 10 means for the estimate and its SE (2SLS.3). */
export const Weak = () => (
  <>
    <b>Weak instruments by the rule of thumb of 10:</b> the estimate leans toward OLS’s and its standard error can’t be trusted.
  </>
);

type Stage = NonNullable<RunView['reducedForm']>;

type Props = {
  /** The run whose stage this is; its SE type heads the columns. */
  run: RunView;
  endogenous: string;
  instruments: string[];
  classical?: boolean;
  /** In a side card: each term's estimate and SE, the other columns in the expanded view. */
  brief?: boolean;
};

const dfOf = (df: number[]) => `(${df.map(formatCount).join(', ')})`;
/** df: for a card whose body has no F test to give them. */
const headed = (name: string, { f }: Stage, df = false) => `${name} · ${'stat' in f ? `F${df ? dfOf(f.df) : ''} = ${formats().stat(f.stat)}` : 'F can’t be given'}`;

function StageTable({ run, stage, instruments, classical, brief, precision }: Omit<Props, 'endogenous'> & { stage: Stage; precision?: Precision }) {
  const coefs = [...stage.coefs.filter((c) => instruments.includes(c.term)), ...stage.coefs.filter((c) => !instruments.includes(c.term))];
  return <CoefTable run={{ ...run, coefs: coefs.map((c) => ({ state: 'shown', ...c })) }} focus={null} classical={classical} brief={brief} precision={precision} />;
}

function StrengthTests({ run, first, endogenous, instruments, precision }: Omit<Props, 'classical' | 'brief'> & { first: NonNullable<RunView['firstStage']>; precision?: Precision }) {
  const f = formats(precision);
  const F = 'stat' in first.f ? first.f : null;
  const rows = F ? oncePerSe([{ se: seName(run.seType), statistic: F.stat, df: F.df, p: F.p }, ...('statistic' in F.classical ? [{ se: 'classical', ...F.classical }] : [])]) : [];
  const reasons = [...new Set([first.f, F?.classical].flatMap((x) => (x && 'unavailable' in x ? [x.unavailable] : [])))];
  return (
    <div className="stage-strength">
      <p>
        <b>{instruments.length === 1 ? `Does the instrument move ${endogenous}?` : `Do the instruments move ${endogenous}?`}</b>{' '}
        <span className="muted">
          {instruments.join(', ')}
          {instruments.length > 1 && ' together'}
        </span>
      </p>
      {F && (
        <Table className="tl-stats">
          <thead>
            <tr>
              <Th scope="col">SEs</Th>
              <Th scope="col" num>
                Statistic
              </Th>
              <Th scope="col" num>
                p
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.se}>
                <Td>{row.se}</Td>
                <Td num>
                  F{dfOf(row.df)} = {f.stat(row.statistic)}
                </Td>
                <Td num>{f.p(row.p)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {reasons.map((why) => (
        <p key={why} className="muted">
          {why}
        </p>
      ))}
      <dl className="res-pairs tn">
        <dt>Partial R-squared</dt>
        <dd>{f.r2(first.partialR2)}</dd>
      </dl>
    </div>
  );
}

export function FirstStageCard(props: Props) {
  const { run, classical = false, brief = false, ...names } = props;
  const [expanded, setExpanded] = useState(false);
  const first = run.firstStage;
  if (!first) return null;
  const body = (precision?: Precision) => (
    <>
      <div className="stage-table">
        <StageTable run={run} stage={first} instruments={names.instruments} classical={classical} brief={brief && !precision} precision={precision} />
      </div>
      <StrengthTests run={run} first={first} {...names} precision={precision} />
    </>
  );
  return (
    <>
      <Panel id="first-stage" className="stage" title={headed('First stage', first)} actions={<ExpandButton onExpand={() => { setExpanded(true); }} />}>
        {body()}
      </Panel>
      <ExpandView open={expanded} onOpenChange={setExpanded} title="First stage">
        {body('full')}
      </ExpandView>
    </>
  );
}

export function ReducedFormCard({ run, instruments, classical = false }: Omit<Props, 'endogenous' | 'brief'>) {
  const [expanded, setExpanded] = useState(false);
  const reduced = run.reducedForm;
  if (!reduced) return null;
  const body = (precision?: Precision) => (
    <div className="stage-table">
      <StageTable run={run} stage={reduced} instruments={instruments} classical={classical} precision={precision} />
      {'unavailable' in reduced.f && <p className="small muted">{reduced.f.unavailable}</p>}
    </div>
  );
  return (
    <>
      <Panel id="reduced-form" className="stage" title={headed('Reduced form', reduced, true)} actions={<ExpandButton onExpand={() => { setExpanded(true); }} />}>
        {body()}
      </Panel>
      <ExpandView open={expanded} onOpenChange={setExpanded} title="Reduced form">
        {body('full')}
      </ExpandView>
    </>
  );
}

/** With one instrument, how the two cards make the estimate: "0.013 ÷ 0.268 = 0.049", the engine's three numbers. */
export function Division({ run, endogenous, instruments: [only, ...others] }: Pick<Props, 'run' | 'endogenous' | 'instruments'>) {
  const reduced = run.reducedForm?.coefs.find((c) => c.term === only);
  const first = run.firstStage?.coefs.find((c) => c.term === only);
  const coef = run.coefs.find((c) => c.term === endogenous);
  if (others.length > 0 || !reduced || !first || coef?.state !== 'shown') return null;
  const { value } = formats();
  return (
    <p className="stage-division small tn">
      With one instrument, 2SLS is the reduced form divided by the first stage: {value(reduced.estimate)} ÷ {value(first.estimate)} = {value(coef.estimate)}
    </p>
  );
}
