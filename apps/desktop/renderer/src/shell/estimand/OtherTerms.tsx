// The Estimand page's question about terms built from the variable of interest (5.4): what the app knows, Add a term
// for a column it can't know, and No others, which the page needs before Model while the estimand isn't locked.
import type { Dataset, Thread, VariableRef } from '@ceteris/contracts';
import { builtFrom, columnName, datasetColumns, hiddenFrom } from '@ceteris/project';
import { useEffect, useRef, useState } from 'react';
import { actions, engine, plainMessage } from '../../state';
import { Button } from '../../ui/buttons';
import { Skeleton } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { useRequest } from '../datasets/requests';
import { addedRecipe, builtTerms, confirmCard, type BuiltTerm } from './estimand';

/** terms: null until first known; pending: the list shown may still grow, so No others waits. */
export type Built = { terms: BuiltTerm[] | null; error: string | null; pending: boolean };

/**
 * The terms built from the variable of interest (focus, its frame name) on the dataset's current frame: rule 5's hidden
 * set, as the bridge works it out for a run. When the engine can't say, the recorded recipes alone, with why.
 */
export function useBuiltTerms(dataset: Dataset | undefined, focus: string | undefined): Built {
  const asking = dataset && focus !== undefined;
  const frame = useRequest('applyPipeline', asking ? { dataset: dataset.meta.hash, clean: dataset.clean, terms: dataset.terms } : null);
  const columns = dataset ? datasetColumns(dataset, dataset.clean) : [];
  const key = asking && frame.data ? { dataset: dataset.meta.hash, pipeline: frame.data.pipelineHash, recipes: frame.data.recipeHash } : null;
  const id = key ? JSON.stringify([key, focus, columns]) : null;
  const [found, setFound] = useState<{ id: string; focus: string; hidden: Set<string> } | { id: string; error: string } | null>(null);
  useEffect(() => {
    if (id === null || !key || !dataset || focus === undefined) return;
    let live = true;
    hiddenFrom(focus, dataset.terms, columns, async (hidden) => (await engine.request('builtFromFocus', { key, focus: hidden })).columns).then(
      ({ hidden }) => {
        if (live) setFound({ id, focus, hidden });
      },
      (error: unknown) => {
        if (live) setFound({ id, error: plainMessage(error) });
      },
    );
    return () => {
      live = false;
    };
    // The id stands for the frame, the variable of interest and the recorded recipes.
  }, [id]);
  if (!dataset || focus === undefined) return { terms: null, error: null, pending: true };
  const recorded = builtFrom(focus, dataset.terms, columns);
  const error = frame.error ?? (found?.id === id && 'error' in found ? found.error : null);
  if (error !== null) return { terms: builtTerms(dataset, focus, recorded), error, pending: false };
  if (found && 'hidden' in found && found.id === id) return { terms: builtTerms(dataset, focus, found.hidden), error: null, pending: false };
  // Until the data are checked again, the last answer for this variable stays on screen with what is recorded now.
  if (found && 'hidden' in found && found.focus === focus) return { terms: builtTerms(dataset, focus, new Set([...found.hidden, ...recorded])), error: null, pending: true };
  return { terms: null, error: null, pending: true };
}

/** The section under the variable of interest. asks: No others is still to press; the estimand is neither confirmed nor locked. */
export function OtherTerms({ dataset, thread, focus, focusRef, built, asks }: { dataset: Dataset; thread: Thread; focus: string; focusRef: VariableRef; built: Built; asks: boolean }) {
  const { terms, error } = built;
  const listed = new Set(terms?.map((t) => t.name));
  // A column is named by its loaded-file name, a built term by its name in the frame, as 5.1's recipes are.
  const input = 'column' in focusRef ? focusRef.column : focus;
  const options = dataset.meta.columns.flatMap((c) => {
    const name = columnName(c.name, dataset.clean);
    return name === focus || listed.has(name) ? [] : [{ value: c.name, label: name, ...(c.description && { hint: c.description }) }];
  });
  const add = (column: string) => {
    const recipe = dataset.meta.columns.find((c) => c.name === column)?.recipe;
    attempt(actions.setColumnRecipe(dataset.meta.hash, column, addedRecipe(recipe, input)));
  };
  const heading = `${thread.id}-built`;
  // No others leaves as it is answered: the focus moves to the line that says so, not to the page.
  const [pressed, setPressed] = useState(false);
  const done = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pressed || asks) return;
    done.current?.focus();
    setPressed(false);
  }, [pressed, asks]);
  return (
    <section className="est-built" aria-labelledby={heading}>
      <h2 id={heading} className="est-built-title">
        Are there other terms built from <span className="nm">{focus}</span>?
      </h2>
      <p className="est-built-why small muted">
        Their results stay hidden with {focus}’s until you lock the model. <InfoLink entry="builtfrom" />
      </p>
      {error !== null && (
        <p className="est-built-error small" role="note">
          <Icon name="alert" small />
          <span>Couldn’t check the data, so only recorded recipes are listed: {error}</span>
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
              <span className="nm" title={t.name}>
                {t.name}
              </span>
              <span className="muted small nm" title={t.reason}>
                {t.reason}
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
              attempt(actions.setCard(thread.id, confirmCard(focusRef, terms)));
            }}
          >
            No others
          </Button>
        )}
        {!asks && terms !== null && thread.lockedRunId === null && (
          <span className="est-built-done small muted" tabIndex={-1} ref={done}>
            <Icon name="check" small />
            No others
          </span>
        )}
      </div>
    </section>
  );
}
