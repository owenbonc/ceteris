// The Estimand page's question about terms built from the variable of interest (5.4): what the app knows, Add a term
// for a column it can't know, and No others, which the page needs before Model.
import type { Dataset, Thread, VariableRef } from '@ceteris/contracts';
import { builtFrom, columnName, confirmCard, datasetColumns, hiddenFrom, readAs } from '@ceteris/project';
import { useEffect, useRef, useState } from 'react';
import { actions, engine } from '../../state';
import { Button } from '../../ui/buttons';
import { Skeleton } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { Cut, Line, Name, plain } from '../../ui/name';
import { failureOf, useAskedAgain, useRequest, type Failure } from '../datasets/requests';
import { TryAgain } from '../datasets/TryAgain';
import { builtTerms, parents, type BuiltTerm, type Releasable } from './estimand';

/** terms: null until first known; pending: the list shown may still grow, so No others waits. */
export type Built = { terms: BuiltTerm[] | null; error: Failure | null; pending: boolean };

/**
 * The terms built from the variable of interest (focus, its frame name) on the dataset's current frame: rule 5's hidden
 * set, as the bridge works it out for a run. When the engine can't say, the recorded recipes alone, with why.
 */
export function useBuiltTerms(dataset: Dataset | undefined, focus: string | undefined): Built {
  const asking = dataset && focus !== undefined;
  const frame = useRequest('applyPipeline', asking ? { ...readAs(dataset.meta), clean: dataset.clean, terms: dataset.terms } : null);
  const columns = dataset ? datasetColumns(dataset, dataset.clean) : [];
  const key = asking && frame.data ? { dataset: dataset.meta.hash, pipeline: frame.data.pipelineHash, recipes: frame.data.recipeHash } : null;
  const id = key ? JSON.stringify([key, focus, columns]) : null;
  const [found, setFound] = useState<{ id: string; focus: string; hidden: Set<string>; releasable: Releasable } | { id: string; error: Failure } | null>(null);
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (id === null || !key || !dataset || focus === undefined) return;
    let live = true;
    // A column is new in one answer only, then sent back as a seed, so each answer's releasable columns are its own.
    const hiddenWith = async (released: string[]) => {
      const releasable: string[] = [];
      const ask = async (hidden: string[]) => {
        const answer = await engine.request('builtFromFocus', { key, focus: hidden, released });
        releasable.push(...answer.releasable);
        return answer.built;
      };
      return { hidden: await hiddenFrom(focus, dataset.terms, columns, ask), releasable };
    };
    // Asked with no releases, so a released row stays listed.
    hiddenWith([])
      .then(async ({ hidden, releasable }) => ({ hidden, releasable: await parents(releasable, async (column) => (await hiddenWith([column])).hidden) }))
      .then(
        (answer) => {
          if (live) setFound({ id, focus, ...answer });
        },
        (error: unknown) => {
          if (live) setFound({ id, error: failureOf(error) });
        },
      );
    return () => {
      live = false;
    };
  }, [id, asks]);
  const unfound = found?.id === id && 'error' in found ? found.error : null;
  useAskedAgain(unfound, () => {
    setFound(null);
    setAsks((n) => n + 1);
  });
  if (!dataset || focus === undefined) return { terms: null, error: null, pending: true };
  const recorded = builtFrom(focus, dataset.terms, columns);
  const error = frame.error ?? unfound;
  if (error !== null) return { terms: builtTerms(dataset, focus, recorded), error, pending: false };
  if (found && 'hidden' in found && found.id === id) return { terms: builtTerms(dataset, focus, found.hidden, found.releasable), error: null, pending: false };
  const staleForFocus = found && 'hidden' in found && found.focus === focus ? found : null;
  if (staleForFocus) return { terms: builtTerms(dataset, focus, new Set([...staleForFocus.hidden, ...recorded]), staleForFocus.releasable), error: null, pending: true };
  return { terms: null, error: null, pending: true };
}

const loadedName = (t: BuiltTerm) => ('column' in t.ref ? t.ref.column : t.name);

/** The section under the variable of interest. names: every variable's, which a cut one must not read like. asks: No others is still to press for this variable on this dataset. */
export function OtherTerms({ dataset, thread, focus, focusRef, names, built, asks }: { dataset: Dataset; thread: Thread; focus: string; focusRef: VariableRef; names: string[]; built: Built; asks: boolean }) {
  const { terms, error } = built;
  const listed = new Set(terms?.map((t) => t.name));
  // A column is named by its loaded-file name, a built term by its name in the frame, as 5.1's recipes are.
  const input = 'column' in focusRef ? focusRef.column : focus;
  const options = dataset.meta.columns.flatMap((c) => {
    const name = columnName(c.name, dataset.clean);
    return name === focus || listed.has(name) ? [] : [{ value: c.name, label: name, ...(c.description && { hint: c.description }) }];
  });
  const add = (column: string) => {
    attempt(actions.addBuiltFrom(dataset.meta.hash, column, input));
  };
  const heading = `${thread.id}-built`;
  const [pressed, setPressed] = useState(false);
  const done = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pressed || asks) return;
    done.current?.focus();
    setPressed(false);
  }, [pressed, asks]);
  return (
    <section className="est-built" aria-labelledby={heading}>
      <h2 id={heading} className="est-built-title" aria-label={`Are there other terms built from ${focus}?`}>
        Are there other terms built from <Name among={names}>{focus}</Name>?
      </h2>
      <p className="est-built-why small muted">
        Their results stay hidden with <Name among={names}>{focus}</Name>’s until you lock the model. <InfoLink entry="builtfrom" />
      </p>
      {error !== null && (
        <p className="est-built-error small" role="note">
          <Icon name="alert" small />
          <span>Couldn’t check the data, so only recorded recipes are listed: {error.message} <TryAgain failure={error} /></span>
        </p>
      )}
      {terms === null ? (
        <div className="est-built-list" aria-busy="true" aria-label={`Terms built from ${focus}, being found`}>
          <Skeleton width={180} />
          <Skeleton width={140} />
        </div>
      ) : terms.length === 0 ? (
        <p className="small muted">None found in this dataset.</p>
      ) : (
        // Focusable, so a long list scrolls from the keyboard too.
        <ul className="est-built-list" aria-label={`Terms built from ${focus}`} tabIndex={0}>
          {terms.map((t) => (
            <li key={t.name}>
              {t.releasable && (
                <label className="tick-box">
                  <input
                    type="checkbox"
                    aria-label={`Hide ${t.name} with ${focus} until the lock`}
                    checked={!thread.released.includes(loadedName(t))}
                    onChange={(event) => {
                      attempt(actions.release(thread.id, loadedName(t), !event.currentTarget.checked));
                    }}
                  />
                </label>
              )}
              <span className="nm" title={t.name}>
                <Cut name={t.name} among={names} />
              </span>
              <span className="muted small nm" title={plain(t.reason)}>
                <Line words={t.reason} among={names} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="est-built-actions">
        {options.length > 0 && <Select label={`Add a term built from ${focus}`} value={null} placeholder="Add a term" options={options} onChange={add} />}
        {asks && terms !== null && !built.pending && (
          <Button
            onClick={() => {
              setPressed(true);
              attempt(actions.setCard(thread.id, () => confirmCard(thread)));
            }}
          >
            No others
          </Button>
        )}
        {!asks && (
          <span className="est-built-done small muted" role="status" tabIndex={-1} ref={done}>
            <Icon name="check" small />
            No others, confirmed
          </span>
        )}
      </div>
    </section>
  );
}
