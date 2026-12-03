import { describe, expect, it } from 'vitest';
import { INSTALL_OTHER, modelOptions } from './ollamaModels.ts';

const INSTALL = { value: INSTALL_OTHER, label: 'Install another model…' };

describe('modelOptions', () => {
  it('lists installed models', () => {
    expect(modelOptions(['a', 'b'], 'a')).toEqual([{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }, INSTALL]);
  });
  it('labels a saved model that is not installed and keeps it last', () => {
    expect(modelOptions(['a'], 'gone')).toEqual([{ value: 'a', label: 'a' }, { value: 'gone', label: 'gone (not installed)' }, INSTALL]);
  });
  it('does not duplicate the saved model or repeated names', () => {
    expect(modelOptions(['a', 'a'], 'a')).toEqual([{ value: 'a', label: 'a' }, INSTALL]);
  });
});
