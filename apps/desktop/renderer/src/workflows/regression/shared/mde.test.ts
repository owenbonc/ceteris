import type { ColumnRecipe, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { mdeNames, mdeReading } from './mde';

const log = (input: string): ColumnRecipe => ({ kind: 'log', inputs: [input], params: {} });
const loaded: Record<string, ColumnRecipe> = { lsalary: log('salary'), lsales: log('sales'), expersq: { kind: 'power', inputs: ['exper'], params: { power: 2 } } };
const educFem: TermRecipe = { id: 'r1', name: 'educfem', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
const logWage: TermRecipe = { id: 'r2', name: 'logwage', kind: 'log', inputs: ['wage'], params: { dropNonPositive: false } };

describe('the minimum detectable effect’s reading (5.5)', () => {
  it('names the outcome and the variable of interest before their logs, built in Model or loaded', () => {
    const names = mdeNames({ outcome: 'lsalary', regressors: ['lsales', 'roe'] }, 'lsales', [], loaded);
    expect(mdeReading({ value: 0.1234, unit: 'elasticity' }, names, 'display')).toBe('an elasticity of 0.1234: a 1% rise in sales with a 0.1234% change in salary');
    const level = mdeNames({ outcome: 'salary', regressors: ['lsales'] }, 'lsales', [], loaded);
    expect(mdeReading({ value: 0.4, unit: 'perPercent' }, level, 'display')).toBe('0.4000 of salary per 1% more sales');
    const built = mdeNames({ outcome: 'logwage', regressors: ['educ'] }, 'educ', [logWage], {});
    expect(mdeReading({ value: 2.1, unit: 'percent' }, built, 'display')).toBe('about 2.100% of wage per one more educ');
  });

  it('reads a power at the mean of x and an interaction at the mean of the other variable', () => {
    const square = mdeNames({ outcome: 'lwage', regressors: ['exper', 'expersq'] }, 'exper', [], loaded);
    expect(square.held).toEqual(['exper']);
    expect(mdeReading({ value: 17, unit: 'level', at: 17.0234 }, square, 'display')).toBe('17.00 of lwage per one more exper, at the average exper (17.02)');
    const interaction = mdeNames({ outcome: 'wage', regressors: ['educ', 'female', 'educfem'] }, 'educ', [educFem], {});
    expect(mdeReading({ value: 0.5, unit: 'level', at: 0.4791 }, interaction, 'display')).toBe('0.5000 of wage per one more educ, at the average female (0.4791)');
  });

  it('names every variable held at its mean when there are several, and none for a model without them', () => {
    const both = mdeNames({ outcome: 'wage', regressors: ['educ', 'female', 'educfem', 'educsq'] }, 'educ', [educFem], { educsq: { kind: 'power', inputs: ['educ'], params: { power: 2 } } });
    expect(mdeReading({ value: 0.5, unit: 'level' }, both, 'display')).toBe('0.5000 of wage per one more educ, at the averages of female and educ');
    const plain = mdeNames({ outcome: 'wage', regressors: ['educ', 'exper', 'expersq'] }, 'educ', [], loaded);
    expect(mdeReading({ value: 0.5, unit: 'level' }, plain, 'display')).toBe('0.5000 of wage per one more educ');
  });
});
