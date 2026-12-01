import { describe, expect, it } from 'vitest';
import { filterOptions } from '../web/components/ui/combobox.tsx';

const options = [{ value: 'main' }, { value: 'feature/Search-Box' }, { value: 'fix/other', label: 'fix/other' }];

describe('filterOptions', () => {
  it('matches a case-insensitive substring', () => {
    expect(filterOptions(options, 'SEARCH').map((o) => o.value)).toEqual(['feature/Search-Box']);
    expect(filterOptions(options, 'f').map((o) => o.value)).toEqual(['feature/Search-Box', 'fix/other']);
  });
  it('returns everything for an empty query and nothing for no match', () => {
    expect(filterOptions(options, '  ')).toHaveLength(3);
    expect(filterOptions(options, 'zzz')).toEqual([]);
  });
});
