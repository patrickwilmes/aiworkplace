import fs from 'node:fs';
import type { LaunchTarget, Settings } from '../shared/schemas.ts';

/**
 * Builds the argv for a launch. `{path}` is substituted inside each argument only; the result is
 * an array handed to spawn without a shell, so a path can never be split or interpreted.
 */
export function buildLaunch(target: LaunchTarget, settings: Pick<Settings, 'launchTerminal' | 'launchClaude'>, worktreePath: string): string[] {
  const sub = (a: string) => a.split('{path}').join(worktreePath);
  switch (target) {
    case 'vscode':
      return ['code', '--', worktreePath];
    case 'terminal':
      return settings.launchTerminal.map(sub);
    case 'claude':
      return settings.launchClaude.map(sub);
  }
}

export const isDirectory = (p: string) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
