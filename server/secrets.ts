import type { Runner } from './exec.ts';

/** Where secrets live. The only implementation that touches real credentials is the macOS Keychain. */
export interface SecretStore {
  has(name: string): Promise<boolean>;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

const SERVICE = 'aiworkplace';

/** macOS Keychain through the `security` CLI. Values are never written to disk or the database. */
export function createKeychainStore(runner: Runner): SecretStore {
  const find = (name: string) =>
    runner.run('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w']);
  return {
    async has(name) {
      return (await find(name)).exitCode === 0;
    },
    async get(name) {
      const r = await find(name);
      return r.exitCode === 0 ? r.stdout.replace(/\n$/, '') : null;
    },
    async set(name, value) {
      // -U updates an existing item. `security` only accepts the password as an argument.
      const r = await runner.run('security', [
        'add-generic-password', '-U', '-s', SERVICE, '-a', name, '-w', value,
      ]);
      if (r.exitCode !== 0) throw new Error('Could not write to the macOS Keychain');
    },
    async delete(name) {
      await runner.run('security', ['delete-generic-password', '-s', SERVICE, '-a', name]);
    },
  };
}

export function createMemorySecretStore(initial: Record<string, string> = {}): SecretStore {
  const m = new Map(Object.entries(initial));
  return {
    has: async (n) => m.has(n),
    get: async (n) => m.get(n) ?? null,
    set: async (n, v) => void m.set(n, v),
    delete: async (n) => void m.delete(n),
  };
}

export const JIRA_TOKEN = 'jira-token';
export const FEEDBACK_TOKEN = 'feedback-token';
