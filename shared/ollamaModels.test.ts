import { describe, expect, it } from 'vitest';
import { INSTALL_OTHER, modelOptions, needsToast, pickerOptions } from './ollamaModels.ts';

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

describe('needsToast', () => {
  const r = { id: 'a', model: 'm', ok: true };
  it('toasts a new id', () => expect(needsToast(r, new Set())).toBe(true));
  it('does not toast an already toasted id', () => expect(needsToast(r, new Set(['a']))).toBe(false));
  it('does not toast when nothing finished', () => expect(needsToast(null, new Set())).toBe(false));
});

describe('pickerOptions', () => {
  it('has no install entry and labels a missing default', () => {
    expect(pickerOptions(['a'], 'gone')).toEqual([{ value: 'a', label: 'a' }, { value: 'gone', label: 'gone (not installed)' }]);
  });
  it('shows only the default when nothing is listed', () => {
    expect(pickerOptions([], 'd')).toEqual([{ value: 'd', label: 'd (not installed)' }]);
  });
});
