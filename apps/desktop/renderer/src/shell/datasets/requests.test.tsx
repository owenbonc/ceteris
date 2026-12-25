// @vitest-environment jsdom
// The Datasets steps' request cache: a step that comes back shows its last answer at once, for the last few requests only.
import { EngineError, type EngineFailure } from '@ceteris/engine-bridge';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

let failure: EngineFailure | null = null;
const asked: string[] = [];

vi.mock('../../state', () => ({
  engine: {
    request: (_type: string, payload: { key: { pipeline: string } }) => {
      asked.push(payload.key.pipeline);
      return failure ? Promise.reject(new EngineError(failure)) : Promise.resolve({ total: 1, positions: [0], values: [[payload.key.pipeline]] });
    },
  },
  plainMessage: (error: unknown) => (error as Error).message,
}));

const { askAgain, useRequest } = await import('./requests');

const payload = (n: number) => ({ key: { dataset: 'a'.repeat(64), pipeline: String(n), recipes: 'c'.repeat(64) }, offset: 0, limit: 10 });

/** Asks for the frame's rows until the answer lands, and answers what the hook showed on its first render. */
async function ask(n: number) {
  const { result, unmount } = renderHook(() => useRequest('rows', payload(n)));
  const first = result.current.data;
  await waitFor(() => {
    expect(result.current.data).not.toBeNull();
  });
  unmount();
  return first;
}

test('shows a recent answer at once, and forgets answers older than the last 16', async () => {
  for (let n = 0; n <= 16; n++) await ask(n);
  expect(await ask(16)).toEqual({ total: 1, positions: [0], values: [['16']] });
  expect(await ask(1)).not.toBeNull();
  expect(await ask(0)).toBeNull();
});

test.each(['cancelled', 'stopped'] as const)('asks again for every request that got no answer (%s), once each, and for none that has left the screen', async (kind) => {
  failure = { kind, message: 'No answer.' };
  const [one, two, gone] = [101, 102, 103].map((n) => renderHook(() => useRequest('rows', payload(n))));
  await waitFor(() => {
    for (const hook of [one, two, gone]) expect(hook?.result.current).toMatchObject({ data: null, error: { message: 'No answer.', unanswered: true } });
  });
  gone?.unmount();
  failure = null;
  asked.length = 0;
  act(askAgain);
  expect(one?.result.current).toMatchObject({ data: null, error: null });
  await waitFor(() => {
    expect(one?.result.current.data?.values).toEqual([['101']]);
    expect(two?.result.current.data?.values).toEqual([['102']]);
  });
  act(askAgain);
  expect(asked).toEqual(['101', '102']);
  one?.unmount();
  two?.unmount();
});

test.each(['internal', 'bad-request'] as const)('never asks again what would fail the same way (%s)', async (kind) => {
  failure = { kind, message: 'No.' };
  const { result, unmount } = renderHook(() => useRequest('rows', payload(200)));
  await waitFor(() => {
    expect(result.current.error).toEqual({ message: 'No.', unanswered: false });
  });
  asked.length = 0;
  act(askAgain);
  expect(asked).toEqual([]);
  unmount();
  failure = null;
});
