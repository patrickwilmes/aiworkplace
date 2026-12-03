export const AGENDA_WINDOW_MS = 24 * 60 * 60 * 1000;

/** "Changes since Wed 09:14" for the start of the Agenda window, in the given locale and time zone (browser defaults). */
export function windowLabel(windowStart: number, locale?: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
    .formatToParts(new Date(windowStart));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `Changes since ${get('weekday')} ${get('hour')}:${get('minute')}`;
}
