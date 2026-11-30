import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'web'),
      '@shared': path.resolve(import.meta.dirname, 'shared'),
    },
  },
  test: { include: ['server/**/*.test.ts', 'shared/**/*.test.ts'] },
});
