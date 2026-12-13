// @vitest-environment jsdom
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { forgetProjectPlaces, placeKey, useDraft, useScrollPlace } from './place';

afterEach(forgetProjectPlaces);

/** A scrolling screen, as StepBody is: it opens where the user left it. */
function Screen({ place }: { place: string }) {
  return (
    <div data-testid="body" ref={useScrollPlace(place)}>
      body
    </div>
  );
}

function scrollTo(node: HTMLElement, top: number) {
  node.scrollTop = top;
  node.dispatchEvent(new Event('scroll'));
}

describe('coming back keeps your place', () => {
  test('each screen comes back scrolled where it was left, and another opens at the top', () => {
    const model = placeKey(true, 'estimand/t1/model');
    const first = render(<Screen place={model} />);
    scrollTo(first.getByTestId('body'), 240);
    first.unmount();
    expect(render(<Screen place={model} />).getAllByTestId('body').at(-1)?.scrollTop).toBe(240);
    expect(render(<Screen place={placeKey(true, 'estimand/t1/check')} />).getAllByTestId('body').at(-1)?.scrollTop).toBe(0);
  });

  test('text typed on a screen comes back there, and clear() empties it once submitted', () => {
    const start = placeKey(false, 'start');
    const typed = renderHook(() => useDraft(start, 'question', ''));
    act(() => {
      typed.result.current[1]('Does schooling raise wages?');
    });
    typed.unmount();
    const back = renderHook(() => useDraft(start, 'question', ''));
    expect(back.result.current[0]).toBe('Does schooling raise wages?');
    expect(renderHook(() => useDraft(placeKey(true, 'start'), 'question', '')).result.current[0]).toBe('');
    act(() => {
      back.result.current[2]();
    });
    expect(back.result.current[0]).toBe('');
    expect(renderHook(() => useDraft(start, 'question', '')).result.current[0]).toBe('');
  });

  test("closing the project forgets its screens, not the ones outside it", () => {
    const inside = renderHook(() => useDraft(placeKey(true, 'dataset/h/data'), 'note', ''));
    const outside = renderHook(() => useDraft(placeKey(false, 'start'), 'question', ''));
    act(() => {
      inside.result.current[1]('kept while open');
      outside.result.current[1]('kept');
    });
    forgetProjectPlaces();
    expect(renderHook(() => useDraft(placeKey(true, 'dataset/h/data'), 'note', '')).result.current[0]).toBe('');
    expect(renderHook(() => useDraft(placeKey(false, 'start'), 'question', '')).result.current[0]).toBe('kept');
  });
});
