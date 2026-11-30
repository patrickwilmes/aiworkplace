import { z } from 'zod';

export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
  time: z.string(),
  db: z.object({ schemaVersion: z.number().int().nonnegative() }),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const SseEvent = z.object({
  type: z.string(),
  data: z.unknown().optional(),
});
export type SseEvent = z.infer<typeof SseEvent>;
