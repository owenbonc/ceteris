import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { forgetPlaces, placeKey, recallDraft, recallScroll, rememberDraft, rememberScroll, useDraft } from './place';

function Question({ screen }: { screen: string }) {
  const [text] = useDraft(screen, 'question', '');
  return createElement('textarea', { value: text, readOnly: true });
}

describe('coming back keeps your place', () => {
  test('each screen keeps its own scroll position and drafts', () => {
    const model = placeKey('p1', 'estimand/t1/model');
    const check = placeKey('p1', 'estimand/t1/check');
    rememberScroll(model, 240);
    rememberDraft(model, 'note', 'tenure belongs');
    expect(recallScroll(model)).toBe(240);
    expect(recallScroll(check)).toBe(0);
    expect(recallDraft(model, 'note')).toBe('tenure belongs');
    expect(recallDraft(check, 'note')).toBeUndefined();
  });

  test('a screen opens with the text typed there before, and empty elsewhere', () => {
    rememberDraft(placeKey(null, 'start'), 'question', 'Does schooling raise wages?');
    expect(renderToString(createElement(Question, { screen: placeKey(null, 'start') }))).toContain('Does schooling raise wages?');
    expect(renderToString(createElement(Question, { screen: placeKey('p1', 'start') }))).not.toContain('schooling');
  });

  test("closing a project forgets its screens and no other project's", () => {
    rememberScroll(placeKey('p1', 'dataset/h/data'), 80);
    rememberScroll(placeKey('p10', 'dataset/h/data'), 90);
    rememberDraft(placeKey(null, 'start'), 'question', 'kept');
    forgetPlaces(placeKey('p1', ''));
    expect(recallScroll(placeKey('p1', 'dataset/h/data'))).toBe(0);
    expect(recallScroll(placeKey('p10', 'dataset/h/data'))).toBe(90);
    expect(recallDraft(placeKey(null, 'start'), 'question')).toBe('kept');
  });
});
