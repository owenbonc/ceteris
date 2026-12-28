// Enter and Escape as the user means them: while an input method composes, both are its own (section 10).
import type { KeyboardEvent } from 'react';

const pressed = (key: 'Enter' | 'Escape') => (event: KeyboardEvent) => event.key === key && !event.nativeEvent.isComposing;

export const isEnter = pressed('Enter');
export const isEscape = pressed('Escape');
