import { describe, expect, test } from 'vitest';
import { cutOf, isolated, shortened, wordsWith } from './name';

/** The least a name shows: one letter of its head, or the whole name where it wraps. */
const least = (name: string, among: string[]) => {
  const cut = cutOf(name, among);
  return cut ? `${cut.head.slice(0, 1)}…${cut.kept}${cut.rest && '…'}` : name;
};

describe('a cut name keeps the part that tells it from the names beside it', () => {
  test('a name no other begins like ends in an ellipsis', () => {
    expect(cutOf('years_of_completed_schooling', ['years_of_completed_schooling', 'tenure', 'f'])).toEqual({ head: 'years_of_completed_schooling', kept: '', rest: '' });
  });

  test.each([
    ['that part at the end', ['lives_in_region_south', 'lives_in_region_west'], ['l…south', 'l…west']],
    ['one of which goes on from the other', ['years_of_experience', 'years_of_experience_squared'], ['y…experience', 'y…squared']],
    ['whose last words are the same', ['tax_paid_1990_net', 'tax_paid_1991_net'], ['t…1990_net', 't…1991_net']],
    ['numbered like survey questions', ['survey_question_1_a', 'survey_question_1_b', 'survey_question_12_a'], ['s…1_a', 's…b', 's…12_a']],
    ['that differ in a separator', ['household_size_in', 'household_size.in'], ['h…size_in', 'h…size.in']],
    ['that part before a long ending they share', ['control_number_01_with_a_long_suffix', 'control_number_02_with_a_long_suffix'], ['c…01_…', 'c…02_…']],
    ['that part twice before a long ending', ['income_in_1990_men_in_all_occupations', 'income_in_1991_men_in_all_occupations', 'income_in_1990_women_in_all_occupations'], ['i…1990_men_…', 'i…1991_…', 'i…women_…']],
    ['with no breaks', ['AnnualHouseholdIncome1990', 'AnnualHouseholdIncome1991'], ['A…ldIncome1990', 'A…ldIncome1991']],
    ['with no breaks in wide letters', ['家庭年收入总额一九九零年税前', '家庭年收入总额一九九一年税前'], ['家…九九零年税前', '家…九九一年税前']],
    ['in a right-to-left script', ['دخل_الأسرة_السنوي_قبل', 'دخل_الأسرة_السنوي_بعد'], ['د…قبل', 'د…بعد']],
  ])('names %s', (_, names, shown) => {
    expect(names.map((name) => least(name, names))).toEqual(shown);
  });

  test('a name only a long word tells apart is never cut', () => {
    const names = ['household_manufacturing1_before_all_taxes', 'household_manufacturing2_before_all_taxes'];
    expect(names.map((name) => cutOf(name, names))).toEqual([null, null]);
    expect(names.map((name) => shortened(name, names, 24))).toEqual(names);
  });

  test('however names share words, no two read alike at their shortest', () => {
    const words = ['household', 'income', 'tax', 'a', '1'];
    const names = words.flatMap((a) => words.flatMap((b) => words.flatMap((c) => [`household_${a}_${b}_${c}`, `household_${a}_${b}`, `household_${a}_${b}_before_all_taxes`, `household_${a}_of_all_the_others`])));
    const all = [...new Set(names)];
    expect(new Set(all.map((name) => least(name, all))).size).toBe(all.length);
  });

  test('a name mixing writing directions is never cut, and one that only holds digits beside its script is', () => {
    expect(cutOf('أجر_hourly_wage', ['أجر_hourly_wage', 'f'])).toBeNull();
    expect(cutOf('hourly_wage_أجر', ['f'])).toBeNull();
    expect(cutOf('دخل_الأسرة_1990', ['دخل_الأسرة_1991'])).toEqual({ head: 'دخل_الأسرة_', kept: '1990', rest: '' });
  });

  test('an ending of very wide letters counts them double, so it fits where it is kept', () => {
    expect(cutOf('INCOME_OF_MWWWMWWM', ['INCOME_OF_WWWWMWWW'])).toEqual({ head: 'INCOME_OF_MW', kept: 'WWMWWM', rest: '' });
    expect(cutOf('survey_question_１９９０１９９０', ['survey_question_１９９０１９９１'])?.kept).toBe('９０１９９０');
    expect(cutOf('survey_answer_😀😀😀😀😀😀😀😀', ['survey_answer_😀😀😀😀😀😀😀🎉'])?.kept).toBe('😀'.repeat(6));
  });

  test('a cut never splits a letter from its accent', () => {
    const names = ['proportionofcafesinthecafe\u0301s', 'proportionofcafesinthecafe\u0302s'];
    for (const name of names) expect(cutOf(name, names)?.kept).toMatch(/^\P{M}/u);
  });
});

test('a shortened name holds at most the letters asked for, and a short one stays whole', () => {
  const names = ['years_of_potential_experience', 'years_of_potential_experience_squared', 'log_of_average_hourly_earnings', 'f'];
  expect(shortened('control_number_01_with_a_long_suffix', ['control_number_02_with_a_long_suffix'], 24)).toBe('control_number_01_…');
  expect(names.map((name) => shortened(name, names, 24))).toEqual(['years_of_pote…experience', 'years_of_potenti…squared', 'log_of_average_hourly_e…', 'f']);
});

test('a shortened name marks a cut only where letters went', () => {
  const names = ['tax_rate_before_01_all_other_taxes', 'tax_rate_before_02_all_other_taxes', 'years_of_potential_experience_in_1990_before_any_tax', 'years_of_potential_experience_in_1991_before_any_tax'];
  for (const most of [16, 20, 24, 28])
    for (const name of names) {
      const parts = shortened(name, names, most).split('…');
      expect(parts.join('…').length).toBeLessThanOrEqual(most);
      let from = 0;
      for (const [i, part] of parts.entries()) {
        const at = part === '' && i === parts.length - 1 ? name.length : name.indexOf(part, from);
        expect(at, `${part} of ${name} in ${String(most)}`).toBeGreaterThanOrEqual(i === 0 ? 0 : from + 1);
        from = at + part.length;
      }
    }
});

test('a name that holds another is kept whole in a sentence', () => {
  expect(wordsWith('عمر الأب and عمر', ['عمر', 'عمر الأب'])).toEqual(['', { name: 'عمر الأب' }, ' and ', { name: 'عمر' }, '']);
});

test('a line made as one string isolates each right-to-left name in it, and no other, so a tooltip keeps the line’s order', () => {
  expect(isolated('Without خبرة, عمر, exper', ['خبرة', 'عمر', 'exper'])).toBe('Without \u2068خبرة\u2069, \u2068عمر\u2069, exper');
});
