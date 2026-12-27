// Model's draft as the screen holds it, kept while the project is open (section 10).
import { draftLeft, useDraft } from '../../../ui/place';
import { UNTOUCHED, type Draft } from './draft';

export const useModelDraft = (key: string) => useDraft<Draft>(key, 'draft', UNTOUCHED);

/** The draft as last set, which a callback that lands between two drawings changes. */
export const heldDraft = (key: string): Draft => (draftLeft(key, 'draft') as Draft | undefined) ?? UNTOUCHED;
