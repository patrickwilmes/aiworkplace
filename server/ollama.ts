export interface OllamaRequest {
  host: string;
  model: string;
  prompt: string;
}

/** Local model access. Implementations throw when the model cannot be reached or times out. */
export interface OllamaClient {
  generate(req: OllamaRequest): Promise<string>;
}

/** The Ollama host could not be reached at all (as opposed to a model call that failed). */
export class OllamaUnreachableError extends Error {}

const TIMEOUT_MS = 120_000;

/** Talks to a local Ollama over HTTP. Only ever the configured host: there is no cloud fallback (ADR 0006). */
export function createOllamaClient(): OllamaClient {
  return {
    async generate({ host, model, prompt }) {
      const base = /^https?:\/\//.test(host) ? host : `http://${host}`;
      const res = await fetch(`${base.replace(/\/$/, '')}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt, stream: false }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch((e: unknown) => {
        if (e instanceof Error && e.name === 'TimeoutError') throw e;
        throw new OllamaUnreachableError(e instanceof Error ? e.message : 'Ollama is unreachable');
      });
      if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
      const body = (await res.json()) as { response?: unknown };
      if (typeof body.response !== 'string' || !body.response.trim()) throw new Error('Ollama returned no text');
      return body.response.trim();
    },
  };
}
