import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core';

// Placeholder table so the migration runner has something real to apply.
// Domain tables arrive with their tickets (see docs/tickets).
export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
