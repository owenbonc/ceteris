// Model's lines beside the equation: instruments for a regressor (P2.3), and why the last estimate gave no model (5.5).
import type { ModelSpec } from '@ceteris/contracts';
import type { EngineFailure } from '@ceteris/engine-bridge';
import { specNames } from '@ceteris/project';
import type { Ref } from 'react';
import { askedFor } from '../../../state';
import { Button, Tip } from '../../../ui/buttons';
import { InfoLink } from '../../../ui/help';
import { Cut, Name, Sentence } from '../../../ui/name';
import { CardNote, Retry } from '../shared';

/** The end of a regressor's details card (P2.3): instruments for it, or why it can't have them now. */
export function InstrumentsFor({ name, outcome, own, off, onUse, onStop }: { name: string; outcome: string; own: boolean; off: string | null; onUse: () => void; onStop: () => void }) {
  if (own)
    return (
      <div className="vcard-actions vcard-apart">
        <Button onClick={onStop}>Stop using instruments</Button>
      </div>
    );
  return (
    <div className="vcard-iv">
      <p className="small muted">
        If something you can’t hold fixed drives both <Name>{name}</Name> and <Name>{outcome}</Name>:
      </p>
      <Tip label={`Use instruments for ${name}`}>
        <Button aria-disabled={off !== null} aria-describedby={off === null ? undefined : 'vcard-iv-off'} aria-label={`Use instruments for ${name}`} onClick={off === null ? onUse : undefined}>
          Use instruments for <Cut className="nm" name={name} among={[name]} />
        </Button>
      </Tip>
      {off !== null && (
        <p id="vcard-iv-off" className="small muted">
          {off}
        </p>
      )}
    </div>
  );
}

/** The model an estimate gave no answer for, and why (5.5). why: the reason it has no Retry, when it has none. */
export function UnansweredNotice({ failure, spec, why, onRetry }: { failure: EngineFailure; spec: ModelSpec; why: string | null; onRetry?: () => void }) {
  return (
    <CardNote tone="warn" actions={onRetry && <Retry onRetry={onRetry} />}>
      <Sentence text={[`${askedFor(spec)}: ${failure.message}`, why].filter(Boolean).join(' ')} names={specNames(spec)} />
    </CardNote>
  );
}

/**
 * Why estimation stopped, in the engine's plain words, with its fixes under them: collinear terms (MLR.3), and those that
 * never change within a unit (P2.2), can each be left out here; a term one row determines names its three fixes (5.5).
 */
export function RefusedNotice({ ref, failure, terms, focus, onRemove }: { ref: Ref<HTMLDivElement>; failure: EngineFailure; terms: string[]; focus: string; onRemove: (term: string) => void }) {
  const named = failure.kind === 'collinear' || failure.kind === 'never-changes';
  const removable = named ? failure.terms.filter((t) => t !== focus && terms.includes(t)) : [];
  return (
    <CardNote
      ref={ref}
      tone="warn"
      actions={
        named && (
          <>
            {removable.map((term) => (
              <Tip key={term} label={`Leave ${term} out`}>
                <Button
                  variant="quiet"
                  aria-label={`Leave ${term} out`}
                  onClick={() => {
                    onRemove(term);
                  }}
                >
                  Leave <Cut className="nm card-note-name" name={term} among={failure.terms} /> out
                </Button>
              </Tip>
            ))}
            {failure.kind === 'collinear' && <InfoLink entry="collinear" />}
          </>
        )
      }
    >
      <Sentence text={failure.message} names={terms} />
    </CardNote>
  );
}
