import type { Reading } from './model';

/** A CSV file with its names on row 1 and nothing for Data to say. */
export const READING: Reading = { csv: { separator: ',', encoding: 'utf-8-sig' }, firstRow: 2, textAbove: [], renamed: [], textNumbers: [], keptText: [], suggested: [] };
