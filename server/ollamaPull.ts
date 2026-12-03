import { randomUUID } from 'node:crypto';
import type { OllamaClient } from './ollama.ts';

export interface ActivePull {
  model: string;
  host: string;
  completed: number;
  total: number;
}

export interface FinishedPull {
  id: string;
  model: string;
  ok: boolean;
  error?: string;
}

export interface PullStatus {
  pull: ActivePull | null;
  finished: FinishedPull | null;
}

/** Runs one Ollama model pull at a time in the background. State is memory-only (ADR 0003). */
export class PullTracker {
  private active: ActivePull | null = null;
  private last: FinishedPull | null = null;

  constructor(
    private readonly client: OllamaClient,
    private readonly onFinished?: (result: FinishedPull) => void,
  ) {}

  status(): PullStatus {
    return { pull: this.active && { ...this.active }, finished: this.last };
  }

  /** Starts a pull and returns at once. Returns false when one is already running. */
  start(host: string, model: string): boolean {
    if (this.active) return false;
    const active: ActivePull = { model, host, completed: 0, total: 0 };
    this.active = active;
    const finish = (result: { ok: boolean; error?: string }) => {
      this.active = null;
      this.last = { id: randomUUID(), model, ...result };
      this.onFinished?.(this.last);
    };
    this.client
      .pull(host, model, (p) => Object.assign(active, p))
      .then(
        () => finish({ ok: true }),
        (e: unknown) => finish({ ok: false, error: e instanceof Error ? e.message : 'Pull failed' }),
      );
    return true;
  }
}
