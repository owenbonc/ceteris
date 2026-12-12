import type { CleanBlock, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { variableName } from './variables';

const rename = (id: string, from: string, to: string, enabled = true): CleanBlock => ({ id, enabled, kind: 'rename', params: { from, to } });
const dropMissing: CleanBlock = { id: 'd', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } };
const educsq: TermRecipe = { id: 'r1', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };

describe('variableName', () => {
  it('names a column as the file does when nothing renames it', () => {
    expect(variableName({ column: 'educ' }, [dropMissing, rename('b1', 'exper', 'experience')], [])).toBe('educ');
  });

  it('follows a Rename block, and chained renames in order', () => {
    expect(variableName({ column: 'educ' }, [rename('b1', 'educ', 'schooling')], [])).toBe('schooling');
    expect(variableName({ column: 'educ' }, [rename('b1', 'educ', 'schooling'), dropMissing, rename('b2', 'schooling', 'school')], [])).toBe('school');
    // A rename of the new name that runs before the column has it does nothing.
    expect(variableName({ column: 'educ' }, [rename('b2', 'schooling', 'school'), rename('b1', 'educ', 'schooling')], [])).toBe('schooling');
  });

  it('skips a Rename block that is turned off', () => {
    expect(variableName({ column: 'educ' }, [rename('b1', 'educ', 'schooling', false)], [])).toBe('educ');
  });

  it('names a term by its recipe, under whatever name the recipe has now', () => {
    expect(variableName({ term: 'r1' }, [], [educsq])).toBe('educsq');
    expect(variableName({ term: 'r1' }, [], [{ ...educsq, name: 'educ_squared' }])).toBe('educ_squared');
  });

  it('is null when the snapshot has no recipe for the term', () => {
    expect(variableName({ term: 'r9' }, [], [educsq])).toBeNull();
  });
});
