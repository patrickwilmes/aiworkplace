import { afterEach, describe, expect, it } from 'vitest';
import type { OllamaClient, OllamaRequest } from './ollama.ts';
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

describe('Generate a Daily Agenda', () => {
  const HOUR = 3_600_000;
  const fake = (mode: 'ok' | 'down' | 'slow' = 'ok') => {
    const f: OllamaClient & { mode: typeof mode; requests: OllamaRequest[]; release: () => void; gate: Promise<void> } = {
      mode, requests: [], release: () => {}, gate: Promise.resolve(),
      async generate(req) {
        f.requests.push(req);
        if (f.mode === 'slow') await f.gate;
        if (f.mode === 'down') throw new Error('ECONNREFUSED');
        return '- I did something';
      },
    };
    return f;
  };
  const bootWith = async () => {
    const ollama = fake();
    const t = await testApp({ ollama });
    close = () => t.app.close();
    await setSettings(t.app, { dailyAgendaEnabled: true });
    return { app: t.app, ollama };
  };
  const item = async (app: App, key: string, ageH: number) => {
    const w = (await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key, title: `Title ${key}`, status: 'In progress' } })).json();
    const at = Date.now() - ageH * HOUR;
    app.ctx.db.sqlite.prepare('update work_items set updated_at = ?, last_activity_at = ? where id = ?').run(at, at, w.id);
    app.ctx.db.sqlite.prepare('update work_item_changes set at = ? where work_item_id = ?').run(at, w.id);
    return w;
  };
  const start = (app: App, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: '/api/daily-agenda/generate', headers: HOST, payload });
  const status = async (app: App) => (await app.inject({ method: 'GET', url: '/api/daily-agenda/status', headers: HOST })).json();
  const settle = async (app: App) => {
    for (let i = 0; i < 200; i++) {
      const s = await status(app);
      if (!s.running) return s;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('run did not finish');
  };
  /** Starts a run, waits for it and reports the outcome with the stored Agenda. */
  const gen = async (app: App, payload: Record<string, unknown> = {}) => {
    const res = await start(app, payload);
    if (res.json().state !== 'started') return { statusCode: res.statusCode, json: () => res.json() };
    const s = await settle(app);
    if (s.error) return { statusCode: 502, json: () => ({ message: s.error }) };
    const agenda = (await app.inject({ method: 'GET', url: '/api/daily-agenda', headers: HOST })).json().agenda;
    return { statusCode: 200, json: () => ({ state: 'generated', agenda }) };
  };
  const read = async (app: App) => (await app.inject({ method: 'GET', url: '/api/daily-agenda', headers: HOST })).json().agenda;

  it('includes the 23h item and Archived ones but not the 25h item, with code-made headings', async () => {
    const { app, ollama } = await bootWith();
    await item(app, 'IN-1', 23);
    await item(app, 'OUT-1', 25);
    const arc = await item(app, 'ARC-1', 2);
    app.ctx.db.sqlite.prepare("update work_items set status = 'Archived' where id = ?").run(arc.id);
    const res = (await gen(app)).json();
    expect(res.state).toBe('generated');
    expect(res.agenda.text).toContain('## IN-1 Title IN-1\n\n- I did something');
    expect(res.agenda.text).toContain('## ARC-1 Title ARC-1');
    expect(res.agenda.text).not.toContain('OUT-1');
    expect(res.agenda.text.indexOf('ARC-1')).toBeLessThan(res.agenda.text.indexOf('IN-1'));
    expect(ollama.requests).toHaveLength(2);
  });

  it('stores the latest Agenda with time, window and model, replaced on regeneration', async () => {
    const { app } = await bootWith();
    expect(await read(app)).toBeNull();
    await item(app, 'A-1', 1);
    const first = (await gen(app, { model: 'big:1' })).json().agenda;
    expect(first.model).toBe('big:1');
    expect(first.generatedAt - first.windowStart).toBeGreaterThanOrEqual(24 * HOUR);
    expect(await read(app)).toEqual(first);
    const second = (await gen(app)).json().agenda;
    expect(second.model).toBe('llama3.2');
    expect(await read(app)).toEqual(second);
    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(s.ollamaModel).toBe('llama3.2');
  });

  it('answers nothing changed for an empty window without calling the model or replacing the Agenda', async () => {
    const { app, ollama } = await bootWith();
    await item(app, 'A-1', 30);
    expect((await gen(app)).json()).toEqual({ state: 'nothing_changed' });
    expect(ollama.requests).toHaveLength(0);
    expect(await read(app)).toBeNull();
  });

  it('gives a readable error when Ollama is down and keeps the last good Agenda', async () => {
    const { app, ollama } = await bootWith();
    await item(app, 'A-1', 1);
    const good = (await gen(app)).json().agenda;
    ollama.mode = 'down';
    const res = await gen(app);
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toContain('not available');
    expect(await read(app)).toEqual(good);
  });

  it('runs in the background with progress, rejects a second start and stores the Agenda when finished', async () => {
    const { app, ollama } = await bootWith();
    await item(app, 'A-1', 1);
    await item(app, 'B-1', 2);
    ollama.mode = 'slow';
    let release!: () => void;
    ollama.gate = new Promise<void>((r) => { release = r; });
    const res = await start(app);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ state: 'started', total: 2 });
    expect(await status(app)).toMatchObject({ running: true, completed: 0, total: 2, error: null });
    const second = await start(app);
    expect(second.statusCode).toBe(409);
    expect(await read(app)).toBeNull();
    release();
    const done = await settle(app);
    expect(done).toMatchObject({ running: false, completed: 2, total: 2, error: null });
    expect((await read(app)).text).toContain('## A-1');
  });

  it('records a whole-run failure in the status and keeps the previous Agenda', async () => {
    const { app, ollama } = await bootWith();
    await item(app, 'A-1', 1);
    await gen(app);
    const good = await read(app);
    ollama.mode = 'down';
    expect((await start(app)).statusCode).toBe(202);
    const s = await settle(app);
    expect(s.error).toContain('not available');
    expect(await read(app)).toEqual(good);
  });
});
