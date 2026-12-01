import type { z } from 'zod';
import { ApiError, WORK_ITEM_STATUSES } from '@shared/schemas';
import { confirmDialog } from '@/lib/confirm';

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number,
    readonly code?: string,
    readonly incomplete?: { status: string; openItems: string[] }[],
  ) {
    super(message);
  }
}

async function fail(path: string, res: Response): Promise<never> {
  const parsed = ApiError.safeParse(await res.json().catch(() => null));
  const message = parsed.success ? (parsed.data.message ?? parsed.data.error) : `${path} failed: ${res.status}`;
  throw new ApiRequestError(message, res.status, parsed.success ? parsed.data.error : undefined, parsed.success ? parsed.data.incomplete : undefined);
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

/**
 * Changes a Work Item's Status. A forward jump over incomplete checklists is refused by the server with the
 * list of Statuses; the user must confirm skipping them on purpose before the request is repeated.
 */
export async function changeStatus<S extends z.ZodType>(path: string, body: Record<string, unknown>, schema: S): Promise<z.infer<S>> {
  try {
    return await apiSend('PATCH', path, body, schema);
  } catch (e) {
    if (!(e instanceof ApiRequestError) || e.code !== 'needs_acknowledgement') throw e;
    const ok = await confirmDialog({
      title: 'Skip incomplete checklists?',
      message: e.incomplete?.length ? 'These Statuses still have open Checklist Items:' : e.message,
      groups: e.incomplete?.map((c) => ({ heading: c.status, items: c.openItems })),
      confirmLabel: 'Skip on purpose',
      destructive: true,
    });
    if (!ok) throw new Error('Move cancelled', { cause: e });
    return apiSend('PATCH', path, { ...body, acknowledgedSkips: WORK_ITEM_STATUSES }, schema);
  }
}
