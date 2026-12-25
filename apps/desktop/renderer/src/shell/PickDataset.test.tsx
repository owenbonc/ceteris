// @vitest-environment jsdom
import { createProject, newEstimand } from '@ceteris/project';
import { act, cleanup, render, screen } from '@testing-library/react';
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

/** The question screen over a question whose saves end as save says, and whose text on screen is the typed one. */
function asked(save: () => Promise<void>) {
  const saving = vi.spyOn(actions, 'editEstimand').mockImplementation(save);
  vi.spyOn(actions, 'fail').mockImplementation(() => undefined);
  const now = new Date().toISOString();
  const { project } = newEstimand(createProject({ id: 'q', name: 'Class size', track: 'question-first', now }), { threadId: 't', text: 'Does class size matter?', dataset: null, now });
  const thread = project.threads[0];
  if (!thread) throw new Error('No estimand.');
  saving.mockClear();
  return { saving, thread, screen: () => render(<PickDataset thread={thread} />) };
}
const field = () => screen.queryByRole<HTMLInputElement>('textbox', { name: /Your question/ });

test('a question whose save fails stays in its field, through leaving the field and the screen, until Enter saves it (5.4)', async () => {
  const user = userEvent.setup();
  let full = true;
  const { saving, thread, screen: show } = asked(() => (full ? Promise.reject(new Error('the disk is full')) : Promise.resolve()));
  const first = show();
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  await user.type(field() ?? document.body, '?{Enter}');
  expect(actions.fail).toHaveBeenCalledOnce();
  expect(field()?.value).toBe('Does class size matter??');
  await user.click(document.body);
  expect(field()?.value).toBe('Does class size matter??');
  first.unmount();
  const { rerender } = show();
  expect(field()?.value).toBe('Does class size matter??');
  full = false;
  await user.type(field() ?? document.body, '{Enter}');
  expect(saving).toHaveBeenCalledTimes(2);
  expect(saving).toHaveBeenLastCalledWith('t', { text: 'Does class size matter??' });
  expect(field()).toBeNull();
  // Edited again, the field starts from the question as saved.
  rerender(<PickDataset thread={{ ...thread, estimand: { ...thread.estimand, text: 'Does class size matter??' } }} />);
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  expect(field()?.value).toBe('Does class size matter??');
});

test('typing again while the question is being saved keeps what was typed since', async () => {
  const user = userEvent.setup();
  const { promise, resolve } = Promise.withResolvers<undefined>();
  const { screen: show } = asked(() => promise);
  show();
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  await user.type(field() ?? document.body, '?{Enter}');
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  await user.type(field() ?? document.body, ' In Israel');
  await act(async () => {
    resolve(undefined);
    await promise;
  });
  expect(field()?.value).toBe('Does class size matter?? In Israel');
  await user.type(field() ?? document.body, '{Escape}');
});

test('Escape drops the typed question, and leaving a field nothing was typed in closes it', async () => {
  const user = userEvent.setup();
  const { saving, screen: show } = asked(() => Promise.resolve());
  show();
  const edit = () => user.click(screen.getByRole('button', { name: 'Edit the question' }));
  await edit();
  await user.type(field() ?? document.body, ' Really{Escape}');
  expect(field()).toBeNull();
  await edit();
  expect(field()?.value).toBe('Does class size matter?');
  await user.click(document.body);
  expect(field()).toBeNull();
  expect(saving).not.toHaveBeenCalled();
});
