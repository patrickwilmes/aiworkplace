import { describe, expect, it } from 'vitest';
import { modelOptions } from './ollamaModels.ts';

describe('modelOptions', () => {
  it('lists installed models', () => {
    expect(modelOptions(['a', 'b'], 'a')).toEqual([{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }]);
  });
  it('labels a saved model that is not installed and keeps it last', () => {
    expect(modelOptions(['a'], 'gone')).toEqual([{ value: 'a', label: 'a' }, { value: 'gone', label: 'gone (not installed)' }]);
  });
  it('does not duplicate the saved model or repeated names', () => {
    expect(modelOptions(['a', 'a'], 'a')).toEqual([{ value: 'a', label: 'a' }]);
  });
});
