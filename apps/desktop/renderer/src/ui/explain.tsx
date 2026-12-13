// The Explanations switch (section 10): Concise by default, Detailed adds the teaching text, in one place and style.
import { useCallback, type ReactNode } from 'react';
import { actions, useSettings } from '../state';
import { Tip } from './buttons';
import { attempt } from './failure';
import { Icon } from './icons';

/** The top bar's icon: flips like a coin between Concise (lines) and Detailed (book); a second press mid-flip turns it back. */
export function Coin() {
  const settings = useSettings();
  const detailed = settings.explanations === 'detailed';
  const label = 'Detailed explanations';
  return (
    <Tip label={detailed ? `${label}: on` : `${label}: off`}>
      <button
        type="button"
        className="coin"
        aria-label={label}
        aria-pressed={detailed}
        onClick={() => { attempt(actions.setSettings({ ...settings, explanations: detailed ? 'concise' : 'detailed' })); }}
      >
        <span className="coin-faces">
          <span className="coin-face">
            <Icon name="lines" />
          </span>
          <span className="coin-face coin-back">
            <Icon name="book" />
          </span>
        </span>
      </button>
    </Tip>
  );
}

/**
 * Text that teaches rather than reports: step introductions, plain-English readings, what an assumption or test means,
 * why a rule applies. Shown only in Detailed; title: its short heading.
 */
export function Teach({ title, children }: { title?: string; children: ReactNode }) {
  const { explanations } = useSettings();
  if (explanations !== 'detailed') return null;
  return (
    <p className="teach">
      {title && <b>{title}</b>}
      {children}
    </p>
  );
}

/** The one margin of notes at a step's right, the same place on every step; it shows only in Detailed. */
export function Margin({ children }: { children: ReactNode }) {
  const { explanations } = useSettings();
  if (explanations !== 'detailed') return null;
  return (
    <aside className="margin" aria-label="Notes">
      <h2 className="margin-head">
        <Icon name="book" small />
        Notes
      </h2>
      {children}
    </aside>
  );
}

/**
 * A how-to hint ("Drag a variable in"), shown where something is empty until the user first does its action, in either
 * setting (section 10). Screen readers skip it: the control's own accessible name carries the instruction.
 */
export function Hint({ id, children }: { id: string; children: ReactNode }) {
  const { tipsDone } = useSettings();
  if (tipsDone.includes(id)) return null;
  return (
    <p className="hint" aria-hidden="true">
      {children}
    </p>
  );
}

/** Retires the hint id: call it when its action first happens. Calling it again does nothing. */
export function useHintDone(id: string): () => void {
  const settings = useSettings();
  return useCallback(() => {
    if (!settings.tipsDone.includes(id)) attempt(actions.setSettings({ ...settings, tipsDone: [...settings.tipsDone, id] }));
  }, [id, settings]);
}
