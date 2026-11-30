import type { z } from 'zod';
import { ApiError } from '@shared/schemas';

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function fail(path: string, res: Response): Promise<never> {
  const parsed = ApiError.safeParse(await res.json().catch(() => null));
  const message = parsed.success ? (parsed.data.message ?? parsed.data.error) : `${path} failed: ${res.status}`;
  throw new ApiRequestError(message, res.status, parsed.success ? parsed.data.error : undefined);
}

export async function apiGet<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S>> {
  const res = await fetch(path);
  if (!res.ok) return fail(path, res);
  return schema.parse(await res.json());
}

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export function apiSend(method: Method, path: string, body: unknown): Promise<void>;
export function apiSend<S extends z.ZodType>(method: Method, path: string, body: unknown, schema: S): Promise<z.infer<S>>;
export async function apiSend(method: Method, path: string, body: unknown, schema?: z.ZodType): Promise<unknown> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) return fail(path, res);
  if (!schema || res.status === 204) return undefined;
  return schema.parse(await res.json());
}
