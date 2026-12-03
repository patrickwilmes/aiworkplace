import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_JQL, Settings } from '../shared/schemas.ts';

export function defaultConfigPath(): string {
  return path.join(os.homedir(), '.aiworkplace', 'config.json');
}

export function defaultSettings(): Settings {
  return {
    projectsRoot: path.join(os.homedir(), 'projects'),
    gitlabHosts: [],
    jiraHost: '',
    jiraEmail: '',
    jiraJql: DEFAULT_JQL,
    jiraProject: '',
    jiraIssueType: '',
    jiraTicketDefaults: [],
    launchTerminal: ['open', '-a', 'Terminal', '{path}'],
    launchClaude: ['open', '-a', 'Terminal', '{path}'],
    stalenessDays: 3,
    pollIntervalMinutes: 5,
    awaitingDeployEnabled: false,
    sprintReviewEnabled: false,
    dailyAgendaEnabled: false,
    ollamaHost: 'localhost:11434',
    ollamaModel: 'llama3.2',
    checklists: {},
  };
}

/** JSON file store for Settings. Secrets never pass through here. */
export class ConfigStore {
  constructor(private readonly file: string) {}

  load(): Settings {
    let raw: unknown = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // Missing or unreadable file: fall back to defaults.
    }
    // Unknown/invalid fields fall back to defaults field by field.
    const merged = { ...defaultSettings(), ...(typeof raw === 'object' && raw ? raw : {}) };
    const parsed = Settings.safeParse(merged);
    return parsed.success ? parsed.data : defaultSettings();
  }

  save(settings: Settings): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
