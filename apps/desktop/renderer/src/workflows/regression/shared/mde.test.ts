import type { ColumnRecipe, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { mdeNames, mdeReading } from './mde';

const log = (input: string): ColumnRecipe => ({ kind: 'log', inputs: [input], params: {} });
const loaded: Record<string, ColumnRecipe> = { lsalary: log('salary'), lsales: log('sales') };
const logWage: TermRecipe = { id: 'r2', name: 'logwage', kind: 'log', inputs: ['wage'], params: { dropNonPositive: false } };

describe('the minimum detectable effect’s reading (5.5)', () => {
  it('names the outcome and the variable of interest before their logs, built in Model or loaded', () => {
    const names = mdeNames({ outcome: 'lsalary' }, 'lsales', [], loaded, []);
    expect(mdeReading({ value: 0.1234, se: 0.0074, unit: 'elasticity' }, names, 'display')).toBe('an elasticity of 0.123: a 1% rise in sales goes with a 0.12% change in salary');
    const level = mdeNames({ outcome: 'salary' }, 'lsales', [], loaded, []);
    expect(mdeReading({ value: 0.4, se: 0.0074, unit: 'perPercent' }, level, 'display')).toBe('0.400 of salary per 1% more sales');
    const built = mdeNames({ outcome: 'logwage' }, 'educ', [logWage], {}, []);
    expect(mdeReading({ value: 2.1, se: 0.0074, unit: 'percent' }, built, 'display')).toBe('about 2.10% of wage per one more educ');
  });

  it('reads the effect at the means the engine names: one, several, or none', () => {
    const names = mdeNames({ outcome: 'wage' }, 'educ', [], {}, []);
    expect(mdeReading({ value: 0.5, se: 0.0074, unit: 'level', at: { exper: 17.0234 } }, names, 'display')).toBe('0.500 of wage per one more educ, at the average exper (17.023)');
    expect(mdeReading({ value: 0.5, se: 0.0074, unit: 'level', at: { educ: 12.5634, exper: 17.0234 } }, names, 'display')).toBe(
      '0.500 of wage per one more educ, at the average educ (12.563) and the average exper (17.023)',
    );
    expect(mdeReading({ value: 0.5, se: 0.0074, unit: 'level' }, names, 'display')).toBe('0.500 of wage per one more educ');
  });

  it('reads an extra gap as one, in the outcome’s own units (P2.1)', () => {
    const gap = { term: 'female_married', of: 'married', at: 'female' };
    const names = mdeNames({ outcome: 'lwage' }, 'female_married', [], { lwage: log('wage') }, ['female_married', 'female', 'married'], gap);
    expect(mdeReading({ value: 0.2018, se: 0.0721, unit: 'level' }, names, 'display')).toBe(
      '0.202 of lwage in the gap between married = 1 and married = 0, at female = 1 against female = 0',
    );
  });

  it('names the fix where the percentage is too large for a number (P2.1)', () => {
    const rate = mdeNames({ outcome: 'lwage' }, 'rate', [], { lwage: log('wage') }, []);
    expect(mdeReading({ value: 102841.7, se: 36729.2, unit: 'level', percentTooLarge: true }, rate, 'display')).toBe(
      '102,841.700 of lwage per one more rate. Rescale rate (for example per 100) to read this as a percentage.',
    );
    expect(mdeReading({ value: 102841.7, se: 36729.2, unit: 'level' }, rate, 'display')).not.toContain('Rescale');
  });

  it('reads a 0/1 variable of interest, as the engine found it, as its two groups compared (5.7) and a held one at its share', () => {
    const female = mdeNames({ outcome: 'lwage' }, 'female', [logWage], { lwage: log('wage') }, ['female']);
    expect(mdeReading({ value: 11.47, se: 0.04, unit: 'percent' }, female, 'display')).toBe('about 11.47% of wage for female = 1 against female = 0');
    const sex = mdeNames({ outcome: 'wage' }, 'sex', [], {}, []);
    expect(mdeReading({ value: 0.5, se: 0.2, unit: 'level' }, sex, 'display')).toBe('0.500 of wage per one more sex');
    const educ = mdeNames({ outcome: 'wage' }, 'educ', [], {}, ['female']);
    expect(mdeReading({ value: 0.5, se: 0.2, unit: 'level', at: { female: 0.4791 } }, educ, 'display')).toBe('0.500 of wage per one more educ, at the share of female (0.479)');
    expect(mdeReading({ value: 0.5, se: 0.2, unit: 'level', at: { educ: 12.5634, female: 0.4791 } }, educ, 'display')).toBe(
      '0.500 of wage per one more educ, at the average educ (12.563) and the share of female (0.479)',
    );
  });
});
