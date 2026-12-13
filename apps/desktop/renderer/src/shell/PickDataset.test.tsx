// @vitest-environment jsdom
import { createProject, newEstimand } from '@ceteris/project';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { actions } from '../state';
import { PickDataset } from './Start';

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
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('textbox', { name: /Your question/ })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit the question' }));
});
