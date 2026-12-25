// 2SLS's two other regressions (P2.3): the first stage, which shows before the lock, and the reduced form, which a view
// carries only once its run is revealed (rule 5). On Model and Result each is a card that opens and closes from its header;
// the report prints what the cards hold.
import type { RunView } from '@ceteris/contracts';
import { Fragment, useState } from 'react';
import { ExpandButton, Panel } from '../../../ui/card';
import { formatCount } from '../../../ui/format';
import { Name } from '../../../ui/name';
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
  precision?: Precision;
};

const dfOf = (df: number[]) => `(${df.map(formatCount).join(', ')})`;
/** A stage's name with its key number, as its card's header and the report's heading give it. The first stage's test gives its own df below. */
export const stageTitle = (name: 'First stage' | 'Reduced form', { f }: Stage, precision?: Precision) => `${name} · ${'stat' in f ? `F${name === 'Reduced form' ? dfOf(f.df) : ''} = ${formats(precision).stat(f.stat)}` : 'F can’t be given'}`;

function StageTable({ run, stage, instruments, classical, brief, precision }: Omit<Props, 'endogenous'> & { stage: Stage }) {
  const coefs = [...stage.coefs.filter((c) => instruments.includes(c.term)), ...stage.coefs.filter((c) => !instruments.includes(c.term))];
  return <CoefTable run={{ ...run, coefs: coefs.map((c) => ({ state: 'shown', ...c })) }} focus={null} classical={classical} brief={brief} precision={precision} />;
}

function StrengthTests({ run, first, endogenous, instruments, precision }: Omit<Props, 'classical' | 'brief'> & { first: NonNullable<RunView['firstStage']> }) {
  const f = formats(precision);
  const F = 'stat' in first.f ? first.f : null;
  const rows = F ? oncePerSe([{ se: seName(run.seType), statistic: F.stat, df: F.df, p: F.p }, ...('statistic' in F.classical ? [{ se: 'classical', ...F.classical }] : [])]) : [];
  const reasons = [...new Set([first.f, F?.classical].flatMap((x) => (x && 'unavailable' in x ? [x.unavailable] : [])))];
  return (
    <div className="stage-strength">
      <p>
        <b>
          {instruments.length === 1 ? 'Does the instrument move' : 'Do the instruments move'} <Name>{endogenous}</Name>?
        </b>{' '}
        <span className="muted">
          {instruments.map((name, i) => (
            <Fragment key={name}>
              {i > 0 && ', '}
              <Name>{name}</Name>
            </Fragment>
          ))}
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

export function FirstStage({ run, endogenous, instruments, classical = false, brief = false, precision }: Props) {
  const first = run.firstStage;
  return (
    first && (
      <>
        <div className="stage-table">
          <StageTable run={run} stage={first} instruments={instruments} classical={classical} brief={brief} precision={precision} />
        </div>
        <StrengthTests run={run} first={first} endogenous={endogenous} instruments={instruments} precision={precision} />
      </>
    )
  );
}

/** Nothing until the run is revealed, when its view first carries the reduced form (rule 5). */
export function ReducedForm({ run, instruments, classical = false, precision }: Omit<Props, 'endogenous' | 'brief'>) {
  const reduced = run.reducedForm;
  return (
    reduced && (
      <div className="stage-table">
        <StageTable run={run} stage={reduced} instruments={instruments} classical={classical} precision={precision} />
        {'unavailable' in reduced.f && <p className="small muted">{reduced.f.unavailable}</p>}
      </div>
    )
  );
}

export function FirstStageCard(props: Omit<Props, 'precision'>) {
  const [expanded, setExpanded] = useState(false);
  const first = props.run.firstStage;
  if (!first) return null;
  return (
    <>
      <Panel id="first-stage" className="stage" title={stageTitle('First stage', first)} actions={<ExpandButton name="First stage" onExpand={() => { setExpanded(true); }} />}>
        <FirstStage {...props} />
      </Panel>
      <ExpandView open={expanded} onOpenChange={setExpanded} title="First stage">
        <FirstStage {...props} brief={false} precision="full" />
      </ExpandView>
    </>
  );
}

export function ReducedFormCard(props: Omit<Props, 'endogenous' | 'brief' | 'precision'>) {
  const [expanded, setExpanded] = useState(false);
  const reduced = props.run.reducedForm;
  if (!reduced) return null;
  return (
    <>
      <Panel id="reduced-form" className="stage" title={stageTitle('Reduced form', reduced)} actions={<ExpandButton name="Reduced form" onExpand={() => { setExpanded(true); }} />}>
        <ReducedForm {...props} />
      </Panel>
      <ExpandView open={expanded} onOpenChange={setExpanded} title="Reduced form">
        <ReducedForm {...props} precision="full" />
      </ExpandView>
    </>
  );
}

/** With one instrument, how the two cards make the estimate: "0.013 ÷ 0.268 = 0.049", the engine's three numbers. */
export function Division({ run, endogenous, instruments: [only, ...others], precision }: Pick<Props, 'run' | 'endogenous' | 'instruments' | 'precision'>) {
  const reduced = run.reducedForm?.coefs.find((c) => c.term === only);
  const first = run.firstStage?.coefs.find((c) => c.term === only);
  const coef = run.coefs.find((c) => c.term === endogenous);
  if (others.length > 0 || !reduced || !first || coef?.state !== 'shown') return null;
  const { value } = formats(precision);
  return (
    <p className="stage-division small tn">
      With one instrument, 2SLS is the reduced form divided by the first stage: {value(reduced.estimate)} ÷ {value(first.estimate)} = {value(coef.estimate)}
    </p>
  );
}
