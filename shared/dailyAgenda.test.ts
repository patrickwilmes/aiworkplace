import { describe, expect, it } from 'vitest';
import { windowLabel } from './dailyAgenda.ts';

describe('windowLabel', () => {
  it('shows weekday and 24-hour time', () => {
    expect(windowLabel(Date.UTC(2026, 11, 2, 9, 14), 'en-US', 'UTC')).toBe('Changes since Wed 09:14');
  });
  it('respects the time zone', () => {
    expect(windowLabel(Date.UTC(2026, 11, 2, 23, 5), 'en-US', 'Europe/Berlin')).toBe('Changes since Thu 00:05');
  });
});
