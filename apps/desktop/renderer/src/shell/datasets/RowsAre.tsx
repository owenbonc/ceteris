// The "Rows are" line on Data (P2.2): whether the dataset holds one row per unit or the same units over time, the panel
// the engine suggests, and what the declared one is. The app names a pair of columns and never sets it (section 1).
import type { Dataset, Panel, PanelShape } from '@ceteris/contracts';
import { columnName, panelNow } from '@ceteris/project';
import { useRef, useState } from 'react';
import { actions, plainMessage } from '../../state';
import { Button } from '../../ui/buttons';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { formatAverage, formatCount } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { Line } from '../../ui/name';
import { leaveDraft, placeKey, useDraft, usePlaceKey } from '../../ui/place';
import { Table, Td, Th } from '../../ui/table';
import { screenKey } from '../tree';
import { REPEATS, article, counted } from './logic';
import { usePipeline, useRequest } from './requests';
import { TryAgain } from './TryAgain';

const NO_TERMS: never[] = [];
const NO_TIME = '';

export function RowsAre({ dataset }: { dataset: Dataset }) {
  const { hash } = dataset.meta;
  const { panel } = dataset;
  const place = usePlaceKey();
  // "The same units over time" chosen, with no unit yet: nothing is declared before one is.
  const [choosing, setChoosing] = useDraft(place, 'panel-choosing', false);
  const [time, setTime] = useDraft<string | null>(place, 'panel-time', null);
  const [refused, setRefused] = useState<string | null>(null);
  const suggestion = useRequest('suggestPanel', panel || choosing ? null : { dataset: hash });
  const cleaned = usePipeline(hash, dataset.clean, NO_TERMS);
  const now = panelNow(dataset);
  const shape = useRequest('panelShape', cleaned.data && now && { key: cleaned.data.key, panel: now });
  const over = panel !== null || choosing;
  const rowsAre = useRef<HTMLButtonElement>(null);

  const declare = async (next: Panel | null): Promise<boolean> => {
    setRefused(null);
    try {
      await actions.setPanel(hash, next);
      setChoosing(false);
      setTime(null);
      return true;
    } catch (error) {
      setRefused(plainMessage(error));
      return false;
    }
  };
  const options = (except: string | null, kinds: ReadonlySet<string>) =>
    dataset.meta.columns
      .filter((c) => c.name !== except && kinds.has(c.kind))
      .map((c) => {
        const renamed = columnName(c.name, dataset.clean);
        return { value: c.name, label: c.name, ...(renamed !== c.name && { hint: `now ${renamed}` }) };
      });
  const chosenTime = panel ? panel.time : time;
  const names = dataset.meta.columns.map((c) => c.name);
  const pair = suggestion.data;
  const error = shape.error ?? cleaned.error;
  return (
    <div className="sec ds-rowsare">
      <div className="ds-rowsline">
        <b>Rows are</b>
        <Select
          ref={rowsAre}
          label="Rows are"
          value={over ? 'panel' : 'one'}
          options={[
            { value: 'one', label: 'one per unit' },
            { value: 'panel', label: 'the same units over time' },
          ]}
          onChange={(next) => {
            setRefused(null);
            if (next === 'panel') setChoosing(true);
            else if (panel) void declare(null);
            else {
              setChoosing(false);
              setTime(null);
            }
          }}
        />
        {over && (
          <>
            <span className="ds-rowspick">
              <span className="muted">unit</span>
              <Select
                label="Unit: the person, firm or country each row belongs to"
                value={panel?.unit ?? null}
                placeholder="Choose a column"
                options={options(chosenTime, UNITS)}
                onChange={(unit) => void declare({ unit, time: chosenTime })}
              />
            </span>
            <span className="ds-rowspick">
              <span className="muted">time</span>
              <Select
                label="Time: the period of each row"
                value={chosenTime ?? NO_TIME}
                options={[{ value: NO_TIME, label: 'none' }, ...options(panel?.unit ?? null, TIMES)]}
                onChange={(next) => {
                  const column = next === NO_TIME ? null : next;
                  if (panel) void declare({ unit: panel.unit, time: column });
                  else setTime(column);
                }}
              />
            </span>
          </>
        )}
        {!over && pair && (
          <span className="ds-suggest">
            <span>
              <Line words={[{ name: pair.unit }, ' and ', { name: pair.time }, ' together identify every row']} among={names} />
            </span>
            <Button
              onClick={({ currentTarget }) => {
                // The button goes with the suggestion, so focus moves to what it set, unless the user has moved it on.
                void declare(pair).then((done) => {
                  if (done && [currentTarget, document.body].includes(document.activeElement as HTMLElement)) rowsAre.current?.focus();
                });
              }}
            >
              Set as panel
            </Button>
          </span>
        )}
        <b className="tn" role="status">
          {now && shape.data && shapeWords(shape.data)}
        </b>
      </div>
      {refused && (
        <p className="ds-rowsnote" role="alert">
          <Icon name="alert" small />
          <span>{refused}</span>
        </p>
      )}
      {now && error && (
        <p className="ds-rowsnote" role="alert">
          <Icon name="alert" small />
          <span>
            {error.message} <TryAgain failure={error} />
          </span>
        </p>
      )}
      {now && shape.data && <ShapeNotes hash={hash} panel={now} shape={shape.data} />}
    </div>
  );
}

const UNITS: ReadonlySet<string> = new Set(['numeric', 'binary', 'categorical', 'text', 'date']);
// Whole numbers or dates, which the engine checks: a year may be typed as a category.
const TIMES: ReadonlySet<string> = new Set(['numeric', 'binary', 'categorical', 'date']);

/** "545 units · 8 periods · balanced"; nothing is said of balance while rows repeat a unit and period. */
function shapeWords({ units, periods }: PanelShape): string {
  const balance = periods && periods.repeats.count === 0 && (periods.balanced ? 'balanced' : 'unbalanced');
  return [counted(units, 'unit'), periods && counted(periods.count, 'period'), balance].filter(Boolean).join(' · ');
}

function ShapeNotes({ hash, panel: { unit, time }, shape: { rowsPerUnit, noUnit, periods } }: { hash: string; panel: Panel; shape: PanelShape }) {
  const repeats = periods?.repeats.count ?? 0;
  const noTime = periods?.noTime.count ?? 0;
  const [fewest, average, most] = rowsPerUnit;
  return (
    <>
      {periods && repeats === 0 && !periods.balanced && (
        <Table className="ds-perunit">
          <thead>
            <tr>
              <Th scope="col">Rows per unit</Th>
              <Th scope="col" num>Fewest</Th>
              <Th scope="col" num>Average</Th>
              <Th scope="col" num>Most</Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="nm" title={unit}>{unit}</th>
              <Td num>{formatCount(fewest)}</Td>
              <Td num>{formatAverage(average)}</Td>
              <Td num>{formatCount(most)}</Td>
            </tr>
          </tbody>
        </Table>
      )}
      {time !== null && repeats > 0 && (
        <p className="ds-rowsnote">
          <Icon name="alert" small />
          <span>
            <b>
              {counted(repeats, 'row')} {repeats === 1 ? 'repeats' : 'repeat'} {article(unit)} {unit} and {time}.
            </b>{' '}
            Fixed and random effects wait until each {unit} has one row {article(time)} {time}.
          </span>
          <Button
            onClick={() => {
              showRepeats(hash);
            }}
          >
            See them in Clean
          </Button>
        </p>
      )}
      {time !== null && noTime > 0 && (
        <p className="muted">
          {counted(noTime, 'row')} {noTime === 1 ? 'has' : 'have'} no {time}, so {noTime === 1 ? 'it' : 'they'} can’t be checked for repeats.
        </p>
      )}
      {noUnit.count > 0 && (
        <p className="muted">
          {counted(noUnit.count, 'row')} {noUnit.count === 1 ? 'has' : 'have'} no {unit}. Fixed and random effects leave {noUnit.count === 1 ? 'it' : 'them'} out.
        </p>
      )}
    </>
  );
}

/** Opens Clean with the rows that repeat a unit and period on show. */
export function showRepeats(hash: string): void {
  const route = { screen: 'dataset', dataset: hash, step: 'clean' } as const;
  const key = placeKey(true, screenKey(route));
  leaveDraft(key, 'editing', null);
  leaveDraft(key, 'finding', REPEATS);
  attempt(actions.reach(route));
}
