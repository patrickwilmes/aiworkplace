import type { Feature, FeatureState, Settings, SetupResponse, ToolCheck } from '../shared/schemas.ts';
import { ExecError, type Runner } from './exec.ts';
import type { ForgeAdapter } from './forge.ts';
import { isSupportedVersion, SUPPORTED_VERSIONS } from './forgeRead.ts';

const INSTALL: Record<string, string> = {
  git: 'Install Git: `xcode-select --install` or `brew install git`.',
  glab: 'Install the GitLab CLI: `brew install glab`.',
  gh: 'Install the GitHub CLI: `brew install gh`.',
  code: 'In VS Code run "Shell Command: Install \'code\' command in PATH" from the Command Palette.',
};
const LOGIN: Record<string, string> = {
  glab: 'Run `glab auth login --hostname <your-gitlab-host>`.',
  gh: 'Run `gh auth login`.',
};

export interface SetupDeps {
  runner: Runner;
  glab: ForgeAdapter;
  gh: ForgeAdapter;
}

async function simpleVersion(runner: Runner, cmd: string): Promise<string | null> {
  try {
    const r = await runner.run(cmd, ['--version'], { timeoutMs: 10_000 });
    return r.exitCode === 0 ? (r.stdout.split('\n')[0]?.trim() ?? '') : null;
  } catch (e) {
    if (e instanceof ExecError && e.kind === 'spawn') return null;
    throw e;
  }
}

export async function checkSetup(
  deps: SetupDeps,
  settings: Settings,
  jiraTokenSet: boolean,
  lastJiraSync: SetupResponse['jira']['lastSync'] = null,
): Promise<SetupResponse> {
  const [git, code, glabV, ghV] = await Promise.all([
    simpleVersion(deps.runner, 'git'),
    simpleVersion(deps.runner, 'code'),
    deps.glab.version(),
    deps.gh.version(),
  ]);

  const forge = async (a: ForgeAdapter, version: string | null, hosts?: string[]): Promise<ToolCheck> => {
    if (version === null) return { id: a.cli, installed: false, version: null, fix: INSTALL[a.cli]!, supportedFrom: SUPPORTED_VERSIONS[a.cli] };
    const auth = await a.authStatus(hosts);
    return {
      id: a.cli, installed: true, version, auth, fix: auth.ok ? null : LOGIN[a.cli]!,
      supported: isSupportedVersion(a.cli, version), supportedFrom: SUPPORTED_VERSIONS[a.cli],
    };
  };

  const tools: ToolCheck[] = [
    { id: 'git', installed: git !== null, version: git, fix: git === null ? INSTALL.git! : null },
    await forge(deps.glab, glabV, settings.gitlabHosts),
    await forge(deps.gh, ghV),
    { id: 'code', installed: code !== null, version: code, fix: code === null ? INSTALL.code! : null },
  ];

  const by = Object.fromEntries(tools.map((t) => [t.id, t])) as Record<string, ToolCheck>;
  const forgeState = (t: ToolCheck, feature: Feature, label: string): FeatureState => {
    if (!t.installed) return { feature, available: false, reason: `${label} needs \`${t.id}\`, which is not installed. ${t.fix}` };
    if (!t.auth?.ok) return { feature, available: false, reason: `${label} needs \`${t.id}\` to be logged in. ${t.fix}` };
    return { feature, available: true, reason: null };
  };
  const jiraConfigured = settings.jiraHost.trim() !== '';
  const jiraReason = !jiraConfigured
    ? 'Set the Jira host in Settings to enable the Inbox.'
    : !jiraTokenSet
      ? 'Add a Jira API token in Settings to enable the Inbox.'
      : null;

  const features: FeatureState[] = [
    { feature: 'git', available: by.git!.installed, reason: by.git!.installed ? null : `Git features need \`git\`. ${by.git!.fix}` },
    forgeState(by.glab!, 'gitlab', 'GitLab Merge Requests and Pipelines'),
    forgeState(by.gh!, 'github', 'GitHub Pull Requests and Actions'),
    { feature: 'vscode', available: by.code!.installed, reason: by.code!.installed ? null : `"Open in VS Code" needs \`code\`. ${by.code!.fix}` },
    { feature: 'jira', available: jiraReason === null, reason: jiraReason },
  ];

  return { tools, jira: { configured: jiraConfigured, tokenSet: jiraTokenSet, lastSync: lastJiraSync }, features };
}
