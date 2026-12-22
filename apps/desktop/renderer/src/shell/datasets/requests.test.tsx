// @vitest-environment jsdom
// The Datasets steps' request cache: a step that comes back shows its last answer at once, for the last few requests only.
import { renderHook, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

vi.mock('../../state', () => ({
  engine: { request: (_type: string, payload: { key: { pipeline: string } }) => Promise.resolve({ total: 1, positions: [0], values: [[payload.key.pipeline]] }) },
  plainMessage: (error: unknown) => String(error),
}));

const { useRequest } = await import('./requests');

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
