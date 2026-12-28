// The instruments row's changes (P2.3): opened, closed, and each variable dropped on it judged by the engine before it joins.
import { columnRecipes, datasetColumns, findRunNow, sameValue, specToEstimate } from '@ceteris/project';
import { EngineError } from '@ceteris/engine-bridge';
import { useEffect, useRef, useState } from 'react';
import { engine } from '../../../state';
import { useHintDone } from '../../../ui/explain';
import { addInstruments, modelOf, openInstruments, pooled, removeInstrument, rowOf, stopInstruments } from './draft';
import type { RefusedInstrument } from './Refusal';
import { frameOf as currentFrame } from './terms/frame';
import type { TrayItem } from './Tray';
import { heldDraft, type Step } from './useModelDraft';

export function useInstruments({ key, project, thread, dataset, at, panel, edit, announce, here, setRefused, setToRow, toInstruments, openedRow }: Step) {
  // The variables the engine is judging as instruments for a regressor, each after the one before it has landed.
  const [judging, setJudging] = useState<{ key: string; name: string; endogenous: string }[]>([]);
  const drops = useRef(0);
  const judged = useRef(Promise.resolve());
  const rowCard = useRef<HTMLDivElement>(null);
  const dragged = useHintDone('model-drag');

  // A link into the row, as from Check, puts the keyboard in it this once (P2.3).
  useEffect(() => {
    if (!toInstruments) return;
    openedRow();
    toSlot();
  }, []);

  const toSlot = () => rowCard.current?.querySelector<HTMLElement>('.iv-slot')?.focus();
  const openRow = (name: string) => {
    edit(openInstruments(heldDraft(key), name, at));
    setToRow(true);
    announce(`Instruments for ${name}: Enter on a variable adds it here.`);
    // Once the details card has closed and given its focus back.
    requestAnimationFrame(() => requestAnimationFrame(toSlot));
  };
  /** The draft with the item's terms among its instruments, or null when there is nothing to add or no row. */
  const rowWith = (item: TrayItem) => addInstruments(heldDraft(key), item.terms, at);
  /** The model with the item among its instruments and the data it stands on; null when there is none to judge. */
  const modelWith = (item: TrayItem) => {
    const to = rowWith(item);
    const made = to && specToEstimate(dataset, modelOf(to.draft, at), 0);
    return made && 'spec' in made ? { spec: made.spec, fresh: to.fresh, clean: dataset.clean, terms: dataset.terms } : null;
  };
  /** Why the item can't be an instrument (P2.3), or null: it can, or the engine couldn't say and Estimate will. */
  const judge = async (item: TrayItem, model: ReturnType<typeof modelWith>): Promise<RefusedInstrument | null> => {
    if (!model) return null;
    const { spec, fresh } = model;
    const columns = datasetColumns(dataset, dataset.clean).map(({ name, inputs }) => ({ name, inputs: [...inputs] }));
    const recorded = findRunNow(project, dataset, thread.id, spec)?.lookedAt === undefined ? columns : null;
    try {
      const { key } = await currentFrame(dataset);
      for (const instrument of fresh) await engine.request('judgeInstrument', { key, spec, instrument, recipes: columnRecipes(dataset.meta.columns, dataset.clean), recorded });
    } catch (error) {
      if (!(error instanceof EngineError)) return null;
      const { failure } = error;
      if (failure.kind === 'bad-instrument' || failure.kind === 'collinear') return { message: failure.message, terms: item.terms };
      // It can be another variable of the model that the engine can't use, so the item isn't marked.
      if (failure.kind === 'bad-request') return { message: failure.message, terms: [] };
    }
    return null;
  };
  /** Says why a variable dropped among the instruments isn't one, beside the reasons that still stand. */
  const refuse = (why: RefusedInstrument) => {
    const drop = { ...why, dropped: drops.current };
    setRefused((was) => ({ drops: [...(was && 'drops' in was ? was.drops : []), drop] }));
    announce(why.message);
  };
  /** endogenous: whose instruments it was dropped among; a row opened since for another regressor doesn't get it. */
  const land = (item: TrayItem, endogenous: string, drop: number, why: RefusedInstrument | null) => {
    const held = heldDraft(key);
    const to = rowWith(item);
    // The estimator of a run that has landed since takes no instruments (P2.2).
    if (rowOf(held, at) !== 'none' && !pooled(held, at)) {
      refuse({ message: `${item.name} wasn’t added to the instruments. They need Pooled OLS as the estimator.`, terms: [] });
      return;
    }
    if (to?.endogenous !== endogenous) return;
    if (why) {
      refuse(why);
      return;
    }
    edit(to.draft, drop);
    dragged();
    announce(`Added ${item.name} to the instruments for ${to.endogenous}.`);
  };
  // As last drawn, since the model can change while the engine judges.
  const latest = useRef({ modelWith, judge, land });
  latest.current = { modelWith, judge, land };
  const judgeInstrument = (item: TrayItem) => {
    const to = rowWith(item);
    const mine = (i: { key: string; endogenous: string }) => i.key === item.key && i.endogenous === to?.endogenous;
    if (!to || judging.some(mine)) return;
    const drop = ++drops.current;
    setJudging((items) => [...items, { key: item.key, name: item.name, endogenous: to.endogenous }]);
    announce(`Checking ${item.name}.`);
    judged.current = judged.current.then(async () => {
      let model, why;
      do {
        model = latest.current.modelWith(item);
        why = await latest.current.judge(item, model);
        if (!here.current) return;
      } while (!sameValue(model, latest.current.modelWith(item)));
      setJudging((items) => items.filter((i) => !mine(i)));
      latest.current.land(item, to.endogenous, drop, why);
    });
  };
  const takeInstrument = (name: string) => {
    const held = heldDraft(key);
    const to = removeInstrument(held, name, at);
    if (to === held) return;
    edit(to);
    announce(`Took ${name} out of the instruments.`);
  };
  const stopRow = () => {
    edit(stopInstruments(heldDraft(key), at));
    announce(`Stopped using instruments. The model is ${panel ? 'pooled OLS' : 'OLS'}.`);
  };
  return { judging, refuse, rowCard, openRow, judgeInstrument, takeInstrument, stopRow };
}
