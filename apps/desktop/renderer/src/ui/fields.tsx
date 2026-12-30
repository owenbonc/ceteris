// Fields a step asks the user to fill: a picker, a line of text and a set of choices. Base UI's, so arrow keys,
// typeahead, Escape and focus behave as people expect.
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Select as Base } from '@base-ui/react/select';
import { useId, type ComponentProps, type ReactNode, type Ref } from 'react';
import { cx } from './buttons';
import { Icon } from './icons';
import { Cut } from './name';

type Option<T extends string> = { value: T; label: string; hint?: string };

/**
 * A compact picker, such as the outcome's "lwage ⌄": the chosen label and a chevron, opening a list with a tick on the
 * current choice. label: its accessible name, for when the words beside it say what it picks. A choice too long
 * for its place is cut, its whole text in a tooltip.
 */
export function Select<T extends string>({
  label,
  value,
  onChange,
  options,
  placeholder = 'Choose',
  disabled,
  ref,
}: {
  label: string;
  value: T | null;
  onChange: (value: T) => void;
  options: Option<T>[];
  placeholder?: string;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  const chosen = options.find((option) => option.value === value)?.label;
  return (
    <Base.Root
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <Base.Trigger ref={ref} className="select" aria-label={label} title={chosen}>
        <Base.Value className="nm" placeholder={placeholder}>
          {chosen === undefined ? null : <Cut name={chosen} among={options.map((option) => option.label)} />}
        </Base.Value>
        <Icon name="chevd" small />
      </Base.Trigger>
      <Base.Portal>
        <Base.Positioner sideOffset={6} alignItemWithTrigger={false} className="menu-positioner">
          <Base.Popup className="menu select-menu">
            <Base.List>
              {options.map((option) => (
                <Base.Item key={option.value} value={option.value} className="menu-item">
                  <span className="menu-tick">
                    <Base.ItemIndicator>
                      <Icon name="check" small />
                    </Base.ItemIndicator>
                  </span>
                  <span className="menu-text">
                    <Base.ItemText>{option.label}</Base.ItemText>
                    {option.hint && <span className="menu-hint">{option.hint}</span>}
                  </span>
                </Base.Item>
              ))}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

/** One line of text with its label above and, when the value can't be used, the reason below in the field's words. */
export function TextField({
  label,
  description,
  error,
  className,
  ...input
}: Omit<ComponentProps<'input'>, 'id' | 'aria-invalid' | 'aria-describedby'> & { label: string; description?: ReactNode; error?: string | null }) {
  const id = useId();
  const described = [description && `${id}-d`, error && `${id}-e`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx('field', className)}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input className="field-input" {...input} id={id} aria-invalid={error ? true : undefined} aria-describedby={described} />
      {description && (
        <span className="field-note" id={`${id}-d`}>
          {description}
        </span>
      )}
      <span className="field-error" id={`${id}-e`} aria-live="polite">
        {error}
      </span>
    </div>
  );
}

/** One choice among a few, as chips in a row: a radio group, so the arrow keys move between them and Tab leaves. */
export function ChoiceGroup<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T | null;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode }[];
}) {
  return (
    <RadioGroup
      aria-label={label}
      className="choices"
      value={value}
      onValueChange={(next) => {
        onChange(next as T);
      }}
    >
      {options.map((option) => (
        <Radio.Root key={option.value} value={option.value} nativeButton render={<button type="button" />} className="chip chip-choice">
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
