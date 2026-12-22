// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { formatCount } from './format';
import { FailureBoundary } from './failure';

test('a screen that throws while drawing shows what went wrong, and the way back draws the app again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  let broken = true;
  function Screen() {
    const [, redraw] = useState(0);
    return <button onClick={() => { redraw(1); }}>{broken ? formatCount(2.5) : 'Drawn'}</button>;
  }
  render(
    <FailureBoundary>
      <Screen />
    </FailureBoundary>,
  );
  expect(screen.getByRole('alert').textContent).toContain("This screen couldn't be shown: A count must be a whole number, not 2.5.");
  broken = false;
  await userEvent.click(screen.getByRole('button', { name: 'Go to the start screen' }));
  expect(screen.getByRole('button', { name: 'Drawn' })).toBeTruthy();
});
