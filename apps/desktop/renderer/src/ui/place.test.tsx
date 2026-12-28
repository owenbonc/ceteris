// @vitest-environment jsdom
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { draftLeft, forgetProjectPlaces, placeKey, useDraft, useScrollPlace } from './place';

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

  test('a place the content is still too short for is reached once the rest arrives, unless the user scrolled meanwhile', async () => {
    // jsdom lays nothing out: a screen whose content ends `room` below its top, as a browser holds its scroll.
    let room = 1000;
    const tops = new WeakMap<object, number>();
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return Math.min(tops.get(this) ?? 0, room);
      },
      set(this: HTMLElement, top: number) {
        tops.set(this, Math.min(top, room));
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => room });
    try {
      const model = placeKey(true, 'estimand/t1/model');
      const first = render(<Screen place={model} />);
      scrollTo(first.container.firstElementChild as HTMLElement, 240);
      first.unmount();

      room = 0;
      const back = render(<Screen place={model} />);
      const body = back.container.firstElementChild as HTMLElement;
      body.dispatchEvent(new Event('scroll'));
      room = 1000;
      body.append('the table the engine was asked for');
      await waitFor(() => {
        expect(body.scrollTop).toBe(240);
      });
      back.unmount();

      room = 100;
      const again = render(<Screen place={model} />);
      const later = again.container.firstElementChild as HTMLElement;
      scrollTo(later, 50);
      room = 1000;
      later.append('the table');
      await new Promise((done) => setTimeout(done));
      expect(later.scrollTop).toBe(50);
      again.unmount();

      // The place is still out of reach when the user clicks, types or turns the wheel: what that brings in stays where they are.
      for (const act of ['pointerdown', 'keydown', 'wheel']) {
        room = 0;
        const acted = render(<Screen place={model} />);
        const body = acted.container.firstElementChild as HTMLElement;
        body.dispatchEvent(new Event(act, { bubbles: true }));
        room = 1000;
        body.append('columns the user asked for');
        await new Promise((done) => setTimeout(done));
        expect(body.scrollTop, act).toBe(0);
        acted.unmount();
      }
      expect(render(<Screen place={model} />).getAllByTestId('body').at(-1)?.scrollTop).toBe(50);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop');
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
    }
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

  test('what a screen of a closed project sets reaches nothing of the next (5.11)', () => {
    const model = placeKey(true, 'estimand/t1/model');
    const old = renderHook(() => useDraft(model, 'draft', 'opened'));
    forgetProjectPlaces();
    const next = renderHook(() => useDraft(model, 'draft', 'opened'));
    act(() => { old.result.current[1]('too late'); });
    expect(next.result.current[0]).toBe('opened');
    act(() => { next.result.current[1]('typed'); });
    act(() => { old.result.current[2](); });
    expect(next.result.current[0]).toBe('typed');
    expect(draftLeft(model, 'draft')).toBe('typed');
  });

  test('a screen outside the project keeps what is typed on it after a project closes', () => {
    const start = placeKey(false, 'start');
    const { result } = renderHook(() => useDraft(start, 'question', ''));
    forgetProjectPlaces();
    act(() => { result.current[1]('Does schooling raise wages?'); });
    expect([result.current[0], draftLeft(start, 'question')]).toEqual(['Does schooling raise wages?', 'Does schooling raise wages?']);
  });
});
