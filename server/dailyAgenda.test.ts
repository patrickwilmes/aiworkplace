import { afterEach, describe, expect, it } from 'vitest';
import { HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
const boot = async () => {
  const t = await testApp();
  close = () => t.app.close();
  return t.app;
};
type App = Awaited<ReturnType<typeof boot>>;

const setSettings = async (app: App, patch: Record<string, unknown>) => {
  const current = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
  return app.inject({
    method: 'PUT', url: '/api/settings', headers: HOST,
    payload: { ...current, jiraTokenSet: undefined, feedbackTokenSet: undefined, ...patch },
  });
};

describe('Daily Agenda switch', () => {
  it('is off by default, can be saved, and is independent of Sprint Review', async () => {
    const app = await boot();
    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(s.dailyAgendaEnabled).toBe(false);
    const on = (await setSettings(app, { dailyAgendaEnabled: true })).json();
    expect(on.dailyAgendaEnabled).toBe(true);
    expect(on.sprintReviewEnabled).toBe(false);
    const both = (await setSettings(app, { sprintReviewEnabled: true })).json();
    expect(both.dailyAgendaEnabled).toBe(true);
    const off = (await setSettings(app, { dailyAgendaEnabled: false })).json();
    expect(off.dailyAgendaEnabled).toBe(false);
    expect(off.sprintReviewEnabled).toBe(true);
  });

  it('refuses Daily Agenda endpoints while disabled', async () => {
    const app = await boot();
    const res = await app.inject({ method: 'GET', url: '/api/daily-agenda', headers: HOST });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('daily_agenda_off');
    await setSettings(app, { dailyAgendaEnabled: true });
    expect((await app.inject({ method: 'GET', url: '/api/daily-agenda', headers: HOST })).statusCode).toBe(200);
  });
});
