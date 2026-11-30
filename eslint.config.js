import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'server/db/migrations'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // No shell strings anywhere: only execFile via server/exec.ts.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'child_process', message: 'Use server/exec.ts (execFile, no shell).' },
            { name: 'node:child_process', message: 'Use server/exec.ts (execFile, no shell).' },
          ],
        },
      ],
    },
  },
  {
    files: ['server/exec.ts', 'server/exec.test.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
);
