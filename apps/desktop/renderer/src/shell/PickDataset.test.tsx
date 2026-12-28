// @vitest-environment jsdom
import { createProject, newEstimand } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { actions } from '../state';
import { PickDataset } from './Start';

afterEach(cleanup);

test('Enter that saves the question hands focus to Edit without editing again', async () => {
  const user = userEvent.setup();
  const save = vi.spyOn(actions, 'editEstimand').mockResolvedValue();
  const now = new Date().toISOString();
  const { project } = newEstimand(createProject({ id: 'q', name: 'Class size', track: 'question-first', now }), { threadId: 't', text: 'Does class size matter?', dataset: null, now });
  const thread = project.threads[0];
  if (!thread) throw new Error('No estimand.');
  render(<PickDataset thread={thread} />);
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  await user.type(screen.getByRole('textbox', { name: /Your question/ }), '?{Enter}');
  expect(save).toHaveBeenCalledExactlyOnceWith('t', { text: 'Does class size matter??' });
  expect(screen.queryByRole('textbox', { name: /Your question/ })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit the question' }));
});

test('the Enter and Escape that end an input method’s composition leave the question open as typed', async () => {
  const user = userEvent.setup();
  const save = vi.spyOn(actions, 'editEstimand').mockResolvedValue();
  save.mockClear();
  const now = new Date().toISOString();
  const { project } = newEstimand(createProject({ id: 'q', name: 'Class size', track: 'question-first', now }), { threadId: 't', text: 'Does class size matter?', dataset: null, now });
  const thread = project.threads[0];
  if (!thread) throw new Error('No estimand.');
  render(<PickDataset thread={thread} />);
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  const field = screen.getByRole<HTMLInputElement>('textbox', { name: /Your question/ });
  await user.type(field, '?');
  for (const key of ['Enter', 'Escape']) expect(fireEvent.keyDown(field, { key, isComposing: true })).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: /Your question/ })).toBe(field);
  expect(field.value).toBe('Does class size matter??');
});

test('Choose a file keeps focus while the file is read, announces that it is busy, and opens one picker however often it is pressed', async () => {
  const user = userEvent.setup();
  const picked = Promise.withResolvers<null>();
  const invoke = vi.fn(() => picked.promise);
  vi.stubGlobal('ceteris', { invoke, on: () => () => undefined });
  const now = new Date().toISOString();
  const { project } = newEstimand(createProject({ id: 'q', name: 'Class size', track: 'question-first', now }), { threadId: 't', text: 'Does class size matter?', dataset: null, now });
  const thread = project.threads[0];
  if (!thread) throw new Error('No estimand.');
  render(<PickDataset thread={thread} />);
  const choose = screen.getByRole('button', { name: 'Choose a file' });
  await user.click(choose);
  expect(document.activeElement).toBe(choose);
  expect(choose.getAttribute('aria-disabled')).toBe('true');
  await user.click(choose);
  await user.keyboard('{Enter}');
  await act(async () => {
    picked.resolve(null);
    await picked.promise;
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(choose);
});
