import { describe, expect, test } from 'vitest';
import { pieces } from './name';

/** What still shows when the rest gives up its letters. */
const kept = (name: string, among: string[]) =>
  pieces(name, among)
    .map((p) => (p.kept ? p.text : '…'))
    .join('');

describe('a cut name keeps the words that tell it from the names beside it', () => {
  test('a name no other begins like is one piece that ends in an ellipsis', () => {
    expect(pieces('years_of_completed_schooling', ['years_of_completed_schooling', 'tenure', 'f'])).toEqual([{ text: 'years_of_completed_schooling', kept: false }]);
  });

  test.each([
    ['that part at the end', ['lives_in_region_south', 'lives_in_region_west'], ['lives_in…south', 'lives_in…west']],
    ['that part in the middle', ['household_income_1990_before_tax', 'household_income_1991_before_tax'], ['househol…1990…', 'househol…1991…']],
    ['one of which goes on from the other', ['years_of_experience', 'years_of_experience_squared'], ['years_of_experience', 'years_of…squared']],
    ['that part inside a long word', ['AnnualHouseholdIncomeFromWages', 'AnnualHouseholdIncomeFromSavings'], ['AnnualHo…IncomeFromWages', 'AnnualHo…IncomeFromSavings']],
    ['in another script', ['دخل_الأسرة_السنوي_قبل', 'دخل_الأسرة_السنوي_بعد'], ['دخل…قبل', 'دخل…بعد']],
  ])('names %s', (_, names, shown) => {
    expect(names.map((name) => kept(name, names))).toEqual(shown);
  });

  test('names that part twice keep both words', () => {
    const names = ['income_in_1990_before_tax', 'income_in_1990_after_tax', 'income_in_1991_before_tax', 'income_in_1991_after_tax'];
    expect(names.map((name) => kept(name, names))).toEqual(['income…1990_before…', 'income…1990_after…', 'income…1991_before…', 'income…1991_after…']);
  });

  test('the pieces are the whole name, never splitting a letter from its accent', () => {
    const names = ['proportion_of_cafe\u0301_a', 'proportion_of_cafe\u0302_a'];
    for (const name of names) {
      const all = pieces(name, names).map((p) => p.text);
      expect(all.join('')).toBe(name);
      expect(all.some((text) => /^\p{M}/u.test(text))).toBe(false);
    }
  });
});
