import { afterEach, describe, expect, it } from 'vitest';
import { OllamaUnreachableError, type OllamaClient, type OllamaRequest } from './ollama.ts';
import fs from 'node:fs';
import path from 'node:path';
import { bootLinked, fixture, git, runner } from './gitfixture.ts';
import { fakeForge, HOST, testApp } from './testutil.ts';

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
    const f: OllamaClient & { failFor: string | null; mode: typeof mode; requests: OllamaRequest[]; release: () => void; gate: Promise<void> } = {
      mode, failFor: null, requests: [], release: () => {}, gate: Promise.resolve(),
      async generate(req) {
        f.requests.push(req);
        if (f.mode === 'slow') await f.gate;
        if (f.mode === 'down') throw new OllamaUnreachableError('ECONNREFUSED');
        if (f.failFor && req.prompt.includes(`Work item: ${f.failFor} `)) throw new Error('model exploded');
        return '- I did something';
      },
      async listModels() { return []; },
    async pull() {},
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

  it('marks one failing Work Item as not generated, writes the others, and retries just that one', async () => {
    const { app, ollama } = await bootWith();
    await item(app, 'A-1', 1);
    await item(app, 'B-1', 2);
    ollama.failFor = 'B-1';
    const agenda = (await gen(app)).json().agenda;
    expect(agenda.text).toContain('## A-1 Title A-1\n\n- I did something');
    expect(agenda.text).toContain('## B-1 Title B-1\n\n_Not generated: model exploded_');
    expect(agenda.text).toContain('- moved to In progress');
    const listed = (await app.inject({ method: 'GET', url: '/api/daily-agenda', headers: HOST })).json();
    expect(listed.notGenerated).toEqual(['B-1']);
    expect(listed.agenda).toEqual(agenda);

    const retry = () => app.inject({ method: 'POST', url: '/api/daily-agenda/items/B-1/retry', headers: HOST });
    expect((await retry()).statusCode).toBe(502);
    expect((await read(app)).text).toBe(agenda.text);

    ollama.failFor = null;
    ollama.requests.length = 0;
    expect((await retry()).statusCode).toBe(200);
    expect(ollama.requests).toHaveLength(1);
    const fixed = await read(app);
    expect(fixed.text).toContain('## B-1 Title B-1\n\n- I did something');
    expect(fixed.text).toContain('## A-1 Title A-1\n\n- I did something');
    expect(fixed.text).not.toContain('Not generated');
    expect(fixed.model).toBe(agenda.model);
    expect(fixed.windowStart).toBe(agenda.windowStart);
    expect((await retry()).statusCode).toBe(404);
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

  it('publishes exactly one completion event with a stable id, ok or with an error', async () => {
    const { app, ollama } = await bootWith();
    const events: { type: string; data?: unknown }[] = [];
    app.ctx.hub.subscribe((e) => events.push(e));
    await item(app, 'A-1', 1);
    await gen(app);
    const finished = () => events.filter((e) => e.type === 'daily-agenda-finished');
    expect(finished()).toHaveLength(1);
    const first = finished()[0]!.data as { id: string; ok: boolean };
    expect(first.ok).toBe(true);
    expect((await status(app)).finished).toEqual(first);
    ollama.mode = 'down';
    await start(app);
    await settle(app);
    expect(finished()).toHaveLength(2);
    const second = finished()[1]!.data as { id: string; ok: boolean; error: string };
    expect(second.ok).toBe(false);
    expect(second.error).toContain('not available');
    expect(second.id).not.toBe(first.id);
    expect((await status(app)).finished).toEqual(second);
  });
});

describe('Commits in the window feed the Daily Agenda', () => {
  type Ollama = OllamaClient & { requests: OllamaRequest[] };
  const boot = async () => {
    const f = await fixture();
    const ollama: Ollama = { requests: [], async generate(req) { ollama.requests.push(req); return '- I built it'; }, async listModels() { return []; }, async pull() {} };
    const t = await bootLinked(f, { ollama });
    close = () => t.app.close();
    const s = (await t.call('GET', '/api/settings')).json();
    await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, dailyAgendaEnabled: true, projectsRoot: f.projects });
    // Make the Work Item old so only commits can qualify it.
    const old = Date.now() - 72 * 3_600_000;
    t.app.ctx.db.sqlite.prepare('update work_items set updated_at = ?, last_activity_at = ?').run(old, old);
    t.app.ctx.db.sqlite.prepare('update work_item_changes set at = ?').run(old);
    const commit = async (file: string, content: string, msg: string, email = 't@t', iso?: string) => {
      fs.writeFileSync(path.join(f.wt, file), content);
      await git(f.wt, 'add', '.');
      const r = await runner.run('git', ['-c', 'user.name=X', '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg], {
        cwd: f.wt, env: iso ? { ...process.env, GIT_COMMITTER_DATE: iso, GIT_AUTHOR_DATE: iso } : process.env,
      });
      if (r.exitCode !== 0) throw new Error(r.stderr);
    };
    const generate = async () => {
      await t.call('POST', '/api/daily-agenda/generate', {});
      for (let i = 0; i < 400; i++) {
        const s = (await t.call('GET', '/api/daily-agenda/status')).json();
        if (!s.running) break;
        await new Promise((r) => setTimeout(r, 5));
      }
      return (await t.call('GET', '/api/daily-agenda')).json().agenda;
    };
    return { t, ollama, commit, generate };
  };

  it('includes a Work Item that only has an in-window commit by the configured author', async () => {
    const { ollama, commit, generate } = await boot();
    await commit('a.txt', 'hello\n', 'add greeting');
    const agenda = await generate();
    expect(agenda.text).toContain('## K-1 work');
    expect(ollama.requests[0]!.prompt).toContain('add greeting');
    expect(ollama.requests[0]!.prompt).toContain('+hello');
  });

  it('ignores other authors, merge commits and commits outside the window', async () => {
    const { t, ollama, commit, generate } = await boot();
    await commit('o.txt', 'other\n', 'theirs', 'other@x');
    await commit('old.txt', 'old\n', 'ancient mine', 't@t', '2020-01-01T00:00:00Z');
    await commit('m.txt', 'mine\n', 'mine today');
    await generate();
    const prompt = ollama.requests[0]!.prompt;
    expect(prompt).toContain('mine today');
    expect(prompt).not.toContain('theirs');
    expect(prompt).not.toContain('ancient mine');
    expect(t.link.branch).toBe('feat');
  });

  it('notes the truncation when diffs were cut', async () => {
    const { ollama, commit, generate } = await boot();
    await commit('package-lock.json', 'LOCKDATA\n', 'bump');
    await commit('s.txt', 'SMALL\n', 'small');
    const agenda = await generate();
    expect(ollama.requests[0]!.prompt).not.toContain('LOCKDATA');
    expect(ollama.requests[0]!.prompt).toContain('truncated');
    expect(agenda.text).toContain('truncated');
  });

  describe('Archived Work Items', () => {
    const archiveIt = async (t: Awaited<ReturnType<typeof boot>>['t'], extra: Record<string, unknown>) => {
      await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
      const plan = (await t.call('GET', `/api/work-items/${t.wi.id}/archive-plan`)).json();
      const res = await t.call('POST', `/api/work-items/${t.wi.id}/archive`, { confirm: true, planHash: plan.planHash, ...extra });
      expect(res.statusCode).toBe(200);
    };

    it('keeps in-window commits from the local branch after archiving', async () => {
      const { t, ollama, commit, generate } = await boot();
      await commit('a.txt', 'hello\n', 'archived work');
      await git(t.link.repoPath, 'update-ref', 'refs/remotes/origin/feat', 'feat');
      await archiveIt(t, { allowUnpushed: true });
      const agenda = await generate();
      expect(agenda.text).toContain('## K-1 work');
      expect(ollama.requests[0]!.prompt).toContain('archived work');
    });

    it('falls back to the remote branch when the local branch is deleted', async () => {
      const { t, ollama, commit, generate } = await boot();
      await commit('a.txt', 'hello\n', 'remote only work');
      await git(t.link.repoPath, 'update-ref', 'refs/remotes/origin/feat', 'feat');
      await archiveIt(t, { deleteBranches: true });
      expect((await git(t.link.repoPath, 'branch', '--list', 'feat')).trim()).toBe('');
      await generate();
      expect(ollama.requests[0]!.prompt).toContain('remote only work');
    });

    it('still lists the item from its change log when both branches are gone', async () => {
      const { t, ollama, commit, generate } = await boot();
      await commit('a.txt', 'hello\n', 'lost work');
      await archiveIt(t, { allowUnpushed: true, deleteBranches: true });
      const agenda = await generate();
      expect(agenda.text).toContain('## K-1 work');
      expect(ollama.requests[0]!.prompt).not.toContain('lost work');
      expect(ollama.requests[0]!.prompt).toContain('moved to Done');
    });
  });
});

describe('Merge Request activity feeds the Daily Agenda', () => {
  const HOUR = 3_600_000;
  const boot = async () => {
    const ollama: OllamaClient & { requests: OllamaRequest[] } = { requests: [], async generate(req) { ollama.requests.push(req); return '- I shipped'; }, async listModels() { return []; }, async pull() {} };
    const glab = fakeForge('glab', 'glab 1.0');
    const t = await testApp({ ollama, glab });
    close = () => t.app.close();
    await setSettings(t.app, { dailyAgendaEnabled: true });
    const w = (await t.app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: 'M-1', title: 'Mr work', status: 'In review' } })).json();
    const old = Date.now() - 72 * HOUR;
    t.app.ctx.db.sqlite.prepare('update work_items set updated_at = ?, last_activity_at = ? where id = ?').run(old, old, w.id);
    t.app.ctx.db.sqlite.prepare('update work_item_changes set at = ?').run(old);
    t.app.ctx.db.sqlite.prepare('insert into links (work_item_id, repo_path, branch, mr_ref, created_at) values (?, ?, ?, ?, ?)')
      .run(w.id, '/nowhere', 'feat', JSON.stringify({ forge: 'gitlab', number: 7, url: 'https://x/mr/7' }), old);
    const generate = async () => {
      await t.app.inject({ method: 'POST', url: '/api/daily-agenda/generate', headers: HOST, payload: {} });
      for (let i = 0; i < 400; i++) {
        if (!(await t.app.inject({ method: 'GET', url: '/api/daily-agenda/status', headers: HOST })).json().running) break;
        await new Promise((r) => setTimeout(r, 5));
      }
      return (await t.app.inject({ method: 'GET', url: '/api/daily-agenda', headers: HOST })).json().agenda;
    };
    return { t, glab, ollama, generate };
  };

  it('lists an item with only in-window Merge Request activity and gives the model the events and comments', async () => {
    const { glab, ollama, generate } = await boot();
    glab.activity = {
      title: 'Add widgets', url: 'https://x/mr/7', opened: false, merged: true, closed: false, lastAt: Date.now() - HOUR,
      comments: [{ author: 'bob', own: false, body: 'Please rename this' }, { author: 'me', own: true, body: 'Renamed it' }],
    };
    const agenda = await generate();
    expect(agenda.text).toContain('## M-1 Mr work');
    const prompt = ollama.requests[0]!.prompt;
    expect(prompt).toContain('Add widgets (merged in the window)');
    expect(prompt).toContain('received from bob: Please rename this');
    expect(prompt).toContain('I posted: Renamed it');
    expect(glab.activityCalls).toEqual([7]);
  });

  it('does not list an item whose Merge Request had no activity in the window', async () => {
    const { ollama, generate } = await boot();
    expect(await generate()).toBeNull();
    expect(ollama.requests).toHaveLength(0);
  });

  it('still writes the item up when the Forge fails, with a visible note, and stores nothing else', async () => {
    const { t, glab, ollama, generate } = await boot();
    t.app.ctx.db.sqlite.prepare('update work_items set updated_at = ?').run(Date.now() - HOUR);
    glab.failWith = 'glab: not authenticated';
    const agenda = await generate();
    expect(agenda.text).toContain('## M-1 Mr work\n\n- I shipped');
    expect(agenda.text).toContain('_Merge Request information unavailable_');
    expect(ollama.requests[0]!.prompt).toContain('Merge Request information unavailable');
    expect(JSON.stringify(agenda)).not.toContain('not authenticated');
  });
});
