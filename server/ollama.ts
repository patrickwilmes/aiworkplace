export interface OllamaRequest {
  host: string;
  model: string;
  prompt: string;
}

/** Local model access. Implementations throw when the model cannot be reached or times out. */
export interface OllamaClient {
  generate(req: OllamaRequest): Promise<string>;
  /** Names of the models installed on the host. Throws OllamaUnreachableError when the host cannot be reached. */
  listModels(host: string): Promise<string[]>;
  /**
   * Downloads a model onto the host, reporting bytes as they arrive. Resolves when the pull finishes and
   * rejects with Ollama's message when it fails. Throws OllamaUnreachableError when the host cannot be reached.
   */
  pull(host: string, model: string, onProgress: (p: PullProgress) => void): Promise<void>;
}

export interface PullProgress {
  completed: number;
  total: number;
}

/** The Ollama host could not be reached at all (as opposed to a model call that failed). */
export class OllamaUnreachableError extends Error {}

const TIMEOUT_MS = 120_000;
const LIST_TIMEOUT_MS = 10_000;

const baseUrl = (host: string) => (/^https?:\/\//.test(host) ? host : `http://${host}`).replace(/\/$/, '');

/** Talks to a local Ollama over HTTP. Only ever the configured host: there is no cloud fallback (ADR 0006). */
export function createOllamaClient(): OllamaClient {
  return {
    async generate({ host, model, prompt }) {
      const res = await fetch(`${baseUrl(host)}/api/generate`, {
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
    async listModels(host) {
      const res = await fetch(`${baseUrl(host)}/api/tags`, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) }).catch((e: unknown) => {
        throw new OllamaUnreachableError(e instanceof Error ? e.message : 'Ollama is unreachable');
      });
      if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
      const body = (await res.json()) as { models?: { name?: unknown }[] };
      return (body.models ?? []).map((m) => m.name).filter((n): n is string => typeof n === 'string');
    },
    async pull(host, model, onProgress) {
      // No timeout: a pull legitimately takes minutes.
      const res = await fetch(`${baseUrl(host)}/api/pull`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: true }),
      }).catch((e: unknown) => {
        throw new OllamaUnreachableError(e instanceof Error ? e.message : 'Ollama is unreachable');
      });
      if (!res.ok || !res.body) throw new Error(await res.text().then((t) => (JSON.parse(t) as { error?: string }).error, () => undefined) ?? `Ollama answered ${res.status}`);
      const handle = (line: string) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line) as { error?: unknown; completed?: unknown; total?: unknown };
        if (typeof msg.error === 'string') throw new Error(msg.error);
        if (typeof msg.completed === 'number' && typeof msg.total === 'number') onProgress({ completed: msg.completed, total: msg.total });
      };
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        lines.forEach(handle);
      }
      handle(buffer);
    },
  };
}
