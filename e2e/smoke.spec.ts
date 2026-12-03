import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createRunner } from '../server/exec.ts';

const dir = process.env.E2E_DIR!;
const projects = path.join(dir, 'projects');
const worktree = path.join(projects, '.worktrees', 'app', 'E2E-1-smoke-test');
const BRANCH = 'feature/E2E-1-smoke-test';

// One continuous story: each test builds on the state the previous one left in the app.
test.describe.configure({ mode: 'serial' });

const openItem = (page: Page) => page.getByRole('link', { name: /^E2E-1 Smoke test/ }).click();
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

test('starts empty and clear', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Work Items', exact: true })).toBeVisible();
  await expect(page.getByText('All clear. Nothing needs you right now.')).toBeVisible();
  await expect(page.getByText(/No Work Items yet/)).toBeVisible();
});

test('creates a Work Item with the keyboard shortcut', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('n');
  const form = page.getByRole('form', { name: 'New Work Item' });
  await expect(form).toBeVisible();
  await form.getByLabel('Key', { exact: true }).fill('E2E-1');
  await form.getByLabel('Title').fill('Smoke test');
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('link', { name: /E2E-1.*Smoke test/ })).toBeVisible();

  // a duplicate key is rejected with a clear message
  await page.keyboard.press('n');
  await form.getByLabel('Key', { exact: true }).fill('e2e-1');
  await form.getByLabel('Title').fill('dup');
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(form.getByRole('alert')).toContainText('already exists');
});

test('makes the repository Managed', async ({ page }) => {
  await page.goto('/');
  await nav(page, 'Repositories');
  const row = page.getByRole('row', { name: /^app / });
  await expect(row).toContainText('main');
  await expect(row).not.toContainText('Managed');
  await row.getByRole('button', { name: 'Manage…' }).click();
  const form = page.getByRole('form', { name: 'Manage app' });
  await form.getByLabel('Branch prefix').fill('feature/');
  await form.getByLabel('Forge override').selectOption('gitlab');
  await form.getByRole('button', { name: 'Manage this Repository' }).click();
  await expect(page.getByRole('row', { name: /^app / })).toContainText('Managed');
  await expect(page.getByRole('row', { name: /^app / })).toContainText('GitLab');
});

test('creates a worktree and shows live status', async ({ page }) => {
  await page.goto('/');
  await openItem(page);
  const section = page.getByRole('region', { name: 'Worktrees' });
  await section.getByLabel('Repository').selectOption({ label: 'app' });
  await section.getByRole('button', { name: 'Create worktree' }).click();
  await expect(section.getByText(BRANCH)).toBeVisible();
  await expect(section.getByText('clean', { exact: true })).toBeVisible();
  expect(fs.existsSync(path.join(worktree, '.git'))).toBe(true);

  // a change made outside the app shows up (the server watches git while a tab is open)
  fs.writeFileSync(path.join(worktree, 'notes.txt'), 'hello from the smoke test\n');
  await expect(section.getByText('dirty', { exact: true })).toBeVisible({ timeout: 15_000 });
});

test('stages, commits, and sees the commit', async ({ page }) => {
  await page.goto('/');
  await openItem(page);
  await page.getByRole('link', { name: `Details for app ${BRANCH}` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('app');

  await page.getByRole('button', { name: 'notes.txt', exact: true }).click();
  await expect(page.getByLabel('Diff')).toContainText('hello from the smoke test');
  await page.getByRole('button', { name: 'Stage notes.txt' }).click();
  await expect(page.getByRole('heading', { name: 'Staged (1)' })).toBeVisible();

  await page.getByLabel('Commit message').fill('Add notes from smoke test');
  await page.getByRole('button', { name: 'Commit staged changes' }).click();
  await expect(page.getByText('Working tree clean. Nothing to commit.')).toBeVisible();

  await page.getByRole('tab', { name: 'Commits' }).click();
  const commit = page.getByRole('button', { name: /Add notes from smoke test/ });
  await expect(commit).toBeVisible();
  await expect(commit).toContainText('unpushed');
  await commit.click();
  await expect(page.getByRole('cell', { name: 'hello from the smoke test' })).toBeVisible(); // the commit's diff
});

test('pushes, opens a Merge Request, and reads its pipeline', async ({ page }) => {
  await page.goto('/');
  await openItem(page);
  await page.getByRole('link', { name: `Details for app ${BRANCH}` }).click();
  await page.getByRole('tab', { name: 'Push & MR' }).click();

  await page.getByRole('button', { name: 'Push branch' }).click();
  await expect(page.getByText('up to date')).toBeVisible();

  await expect(page.getByLabel('Title')).toHaveValue('E2E-1: Smoke test');
  await page.getByRole('button', { name: 'Create Merge Request' }).click();

  const region = page.getByRole('region', { name: 'Push and Merge Request' });
  await expect(region.getByText('Merge Request !41')).toBeVisible();
  await expect(region.getByText('2 unresolved comment threads')).toBeVisible();
  await expect(region.getByText('Pipeline must pass')).toBeVisible();
  await expect(region.getByRole('heading', { name: 'Pipeline' })).toBeVisible();
  await expect(region.getByText('compile')).toBeVisible();

  await region.getByRole('button', { name: 'Show log tail' }).click();
  await expect(region.getByText('expected 3 to equal 4')).toBeVisible();
});

test('Needs Attention deep-links to the failing pipeline', async ({ page }) => {
  await page.goto('/');
  const strip = page.getByRole('region', { name: 'Needs attention' });
  await expect(strip.getByText('E2E-1: pipeline is failing')).toBeVisible();
  await expect(strip.getByText('E2E-1: 2 review threads waiting')).toBeVisible();
  await strip.getByRole('link', { name: /pipeline is failing/ }).click();
  await expect(page).toHaveURL(/\/links\/\d+\?tab=mr/);
  await expect(page.getByRole('region', { name: 'Push and Merge Request' }).getByText('Merge Request !41')).toBeVisible();
});

test('suggests In review, and only changes status when clicked', async ({ page }) => {
  await page.goto('/');
  await openItem(page);
  const bar = page.getByRole('region', { name: 'Status from worktrees' });
  await expect(bar.getByText('0 of 1 merged, 1 open')).toBeVisible();
  await expect(bar.getByText('Suggestion: mark as In review.')).toBeVisible();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('Inbox'); // nothing silent
  await bar.getByRole('button', { name: 'Mark as In review' }).click();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('In review');
  await expect(bar.getByText('Suggestion')).toHaveCount(0);
});

test('deletes a Work Item only after confirming', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('n');
  const form = page.getByRole('form', { name: 'New Work Item' });
  await form.getByLabel('Key', { exact: true }).fill('E2E-DEL');
  await form.getByLabel('Title').fill('Delete me');
  await form.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('link', { name: /^E2E-DEL Delete me/ }).click();

  const confirm = page.getByRole('dialog', { name: 'Delete Work Item E2E-DEL?' });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Title')).toHaveValue('Delete me');

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('link', { name: /^E2E-DEL Delete me/ })).toHaveCount(0);
});

test('archives with a confirmation, removing the worktree and keeping the archive', async ({ page }) => {
  await page.goto('/');
  await openItem(page);
  await page.getByLabel('Status', { exact: true }).selectOption('Done');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Archive…' }).click();
  const confirm = page.getByRole('region', { name: 'Archive confirmation' });
  await expect(confirm.getByRole('heading', { name: 'Archive E2E-1?' })).toBeVisible();
  await expect(confirm.getByText(/Remove the worktree/)).toBeVisible();
  await expect(confirm.getByText(/Remote branches are never deleted/)).toBeVisible();
  expect(fs.existsSync(worktree)).toBe(true); // nothing happens until confirmed

  await confirm.getByRole('button', { name: 'Archive and remove worktrees' }).click();
  await expect(page.getByText('This Work Item is archived and read-only.')).toBeVisible();
  expect(fs.existsSync(worktree)).toBe(false);
  expect(fs.existsSync(path.join(dir, 'archive', 'E2E-1', '1-app-feature-e2e-1-smoke-test', 'info.json'))).toBe(true);

  // the remote branch is untouched
  expect(fs.readFileSync(path.join(dir, 'origin.git', 'refs', 'heads', 'feature', 'E2E-1-smoke-test'), 'utf8')).toMatch(/^[0-9a-f]{40}/);
  // and it left the Needs Attention list
  await nav(page, 'Work Items');
  await expect(page.getByText('E2E-1: pipeline is failing')).toHaveCount(0);
});

test('setup shows tools and which features are available', async ({ page }) => {
  await page.goto('/');
  await nav(page, 'Setup');
  const tools = page.getByRole('region', { name: 'Tools' });
  await expect(tools).toContainText('git');
  await expect(tools).toContainText('glab');
  await expect(page.getByRole('region', { name: 'Features' })).toContainText('jira');
  await expect(page.getByText('Set the Jira host in Settings to enable the Inbox.')).toBeVisible();
});

test('unknown pages and the keyboard', async ({ page }) => {
  await page.goto('/nope/not/here');
  await expect(page.getByText('Page not found')).toBeVisible();

  await page.goto('/');
  await expect(page.locator('[data-nav-item]').first()).toBeVisible(); // wait for the list before using the keys
  await page.keyboard.press('j');
  await expect(page.locator('[data-nav-item]').first()).toBeFocused();
  // typing in a field never triggers shortcuts
  await page.keyboard.press('n');
  await page.getByLabel('Key', { exact: true }).fill('jjj');
  await expect(page.getByLabel('Key', { exact: true })).toHaveValue('jjj');

  // the skip link is the first tab stop
  await page.goto('/settings');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
});

test('dark mode follows the toggle and persists', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const html = page.locator('html');
  await expect(html).not.toHaveClass(/dark/);
  const toggle = page.getByRole('button', { name: /^Theme:/ });
  await toggle.click(); // system -> light
  await toggle.click(); // light -> dark
  await expect(html).toHaveClass(/dark/);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).not.toBe('rgb(252, 252, 252)');
  await page.reload();
  await expect(html).toHaveClass(/dark/); // no flash back to light
  await page.getByRole('button', { name: /^Theme:/ }).click(); // dark -> system
  await expect(html).not.toHaveClass(/dark/);

  // system preference is honoured
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await expect(html).toHaveClass(/dark/);
});

test('layout does not overflow horizontally on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  for (const route of ['/', '/repositories', '/settings', '/setup', '/inbox']) {
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(0);
  }
});

test('Feedback bubble appears with a token and files through the dialog', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Work Items', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send feedback' })).toHaveCount(0);

  // the endpoint is stubbed: no real GitHub issue is ever filed
  let sent: unknown = null;
  await page.route('**/api/feedback', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { url: 'https://github.example.test/o/r/issues/77', number: 77 } });
  });

  expect((await request.put('/api/settings/feedback-token', { data: { token: 'github_pat_stub' } })).ok()).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Send feedback' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  await expect(dialog.getByText('Filing as: Feature Request')).toBeVisible();
  await dialog.getByLabel('Bug').check();
  await expect(dialog.getByText('Filing as: Bug')).toBeVisible();

  await dialog.getByRole('button', { name: 'Send', exact: true }).click(); // empty: inline validation, nothing sent
  await expect(dialog.getByText('Title is required')).toBeVisible();
  expect(sent).toBeNull();

  await dialog.getByLabel('Title').fill('Search is slow');
  await dialog.getByLabel('Description').fill('It takes **ages**.');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name: 'Open issue #77' })).toHaveAttribute('href', 'https://github.example.test/o/r/issues/77');
  expect(sent).toEqual({ title: 'Search is slow', description: 'It takes **ages**.', bug: true });

  expect((await request.delete('/api/settings/feedback-token')).ok()).toBe(true);
});

test('Feedback description previews Markdown and Esc confirms before discarding', async ({ page, request }) => {
  await page.route('**/api/feedback', async (route) => {
    await route.fulfill({ json: { url: 'https://github.example.test/o/r/issues/78', number: 78 } });
  });
  expect((await request.put('/api/settings/feedback-token', { data: { token: 'github_pat_stub' } })).ok()).toBe(true);
  await page.goto('/');
  const bubble = page.getByRole('button', { name: 'Send feedback' });
  await bubble.click();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });

  await page.keyboard.press('Escape'); // empty: closes straight away
  await expect(dialog).toBeHidden();

  await bubble.click();
  await dialog.getByLabel('Title').fill('Preview me');
  await dialog.getByLabel('Description').fill('It takes **ages**.');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog.getByLabel('Description preview').locator('strong')).toHaveText('ages');
  await dialog.getByRole('button', { name: 'Write' }).click();
  await expect(dialog.getByLabel('Description')).toHaveValue('It takes **ages**.');

  const confirm = page.getByRole('dialog', { name: 'Discard your unsaved feedback?' });
  await page.keyboard.press('Escape'); // dirty: asks, and we decline
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Description')).toHaveValue('It takes **ages**.');

  await page.keyboard.press('Escape');
  await confirm.getByRole('button', { name: 'Discard' }).click();
  await expect(dialog).toBeHidden();

  expect((await request.delete('/api/settings/feedback-token')).ok()).toBe(true);
});

test('adds, validates and removes a Reference on a Work Item', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('n');
  const form = page.getByRole('form', { name: 'New Work Item' });
  await form.getByLabel('Key', { exact: true }).fill('E2E-2');
  await form.getByLabel('Title').fill('Reference test');
  await form.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('link', { name: /^E2E-2 Reference test/ }).click();

  const section = page.getByRole('region', { name: 'References' });
  await expect(section.getByText('No References yet')).toBeVisible();

  await section.getByLabel('Reference title').fill('Design doc');
  await section.getByLabel('Reference URL').fill('https://docs.example.test/design');
  await section.getByLabel('Reference URL').press('Enter');
  const link = section.getByRole('link', { name: 'Design doc' });
  await expect(link).toHaveAttribute('href', 'https://docs.example.test/design');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener noreferrer/);

  // a javascript: URL is rejected inline and the typed text is kept
  await section.getByLabel('Reference title').fill('Sneaky');
  await section.getByLabel('Reference URL').fill('javascript:alert(1)');
  await section.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(section.getByRole('alert')).toContainText('http or https');
  await expect(section.getByLabel('Reference URL')).toHaveValue('javascript:alert(1)');
  await expect(section.getByRole('link', { name: 'Sneaky' })).toHaveCount(0);

  await section.getByRole('button', { name: 'Remove Reference: Design doc' }).click();
  await expect(section.getByRole('link', { name: 'Design doc' })).toHaveCount(0);
  await expect(section.getByText('No References yet')).toBeVisible();
});

test('shows checklist progress on the card, blocks a one-step move, and marks an acknowledged jump', async ({ page, request }) => {
  const put = (status: string, items: { text: string }[]) => request.put(`/api/settings/checklists/${status}`, { data: { items } });
  expect((await put('Inbox', [{ text: 'Triage it' }])).ok()).toBe(true);
  expect((await put('Specifying', [{ text: 'Write the spec' }])).ok()).toBe(true);

  await page.goto('/');
  await page.keyboard.press('n');
  const form = page.getByRole('form', { name: 'New Work Item' });
  await form.getByLabel('Key', { exact: true }).fill('E2E-3');
  await form.getByLabel('Title').fill('Checklist test');
  await form.getByRole('button', { name: 'Create' }).click();
  const card = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: /^E2E-3 Checklist test/ }) });
  await expect(card.locator('[data-status="Inbox"]')).toHaveAttribute('title', 'Inbox: 0/1');
  await page.getByRole('link', { name: /^E2E-3 Checklist test/ }).click();

  // a one-step move with an unticked item is blocked, and nothing changes
  const status = page.getByLabel('Status', { exact: true });
  await status.selectOption('Specifying');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Triage it' })).toBeVisible();

  // ticking fills the strip on the card
  await page.getByRole('checkbox', { name: 'Inbox: Triage it' }).check();
  await page.getByRole('link', { name: '← All Work Items' }).click();
  await expect(card.locator('[data-status="Inbox"]')).toHaveAttribute('title', 'Inbox: 1/1');

  // a jump over an incomplete checklist goes through only once acknowledged, and leaves a marker
  await page.getByRole('link', { name: /^E2E-3 Checklist test/ }).click();
  await page.getByLabel('Status', { exact: true }).selectOption('Ready');
  await page.getByRole('button', { name: 'Save' }).click();
  const skip = page.getByRole('dialog', { name: 'Skip incomplete checklists?' });
  await expect(skip.getByText('Specifying')).toBeVisible();
  await expect(skip.getByText('Write the spec')).toBeVisible();

  // cancelling aborts the move
  await skip.getByRole('button', { name: 'Cancel' }).click();
  await expect(skip).toBeHidden();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('Ready');
  await page.reload();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('Inbox');

  await page.getByLabel('Status', { exact: true }).selectOption('Ready');
  await page.getByRole('button', { name: 'Save' }).click();
  await skip.getByRole('button', { name: 'Skip on purpose' }).click();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('Ready');
  await page.getByRole('link', { name: '← All Work Items' }).click();
  await expect(card.getByText('Skipped: Specifying (1 open)')).toBeVisible();

  await put('Inbox', []);
  await put('Specifying', []);
});

test('discovers a Merge Request in the Inbox, adopts it as a Work Item, and opens its Pipeline panel', async ({ page }) => {
  await page.goto('/');
  await nav(page, 'Inbox');
  const list = page.getByRole('list', { name: 'Merge Requests' });
  const row = list.getByRole('listitem').filter({ hasText: 'Adopt me' });
  await expect(row.getByText('Authored')).toBeVisible();
  await row.getByRole('button', { name: 'Create Work Item' }).click();
  const modal = page.getByRole('dialog', { name: 'Create Work Item' });
  await expect(modal.getByLabel('Status')).toHaveValue('In review');
  await modal.getByRole('button', { name: 'Create', exact: true }).click();

  await expect(page.getByRole('heading', { name: /Adopt me/ })).toBeVisible();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('In review');
  const mrs = page.getByRole('region', { name: 'Merge Requests' });
  await expect(mrs.getByRole('link', { name: 'Open app MR !77 on the Forge' })).toBeVisible();
  await mrs.getByRole('button', { name: 'Pipeline for app MR !77' }).click();
  await expect(mrs.getByText('compile')).toBeVisible();
});

test('searches for a remote-only branch and creates a worktree from it', async ({ page }) => {
  // A branch pushed to origin after the clone: only a fetch makes it known locally.
  const seedDir = path.join(dir, 'seed');
  const g = async (...args: string[]) => {
    const r = await createRunner().run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: seedDir });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };
  await g('checkout', '-q', '-b', 'topic/remote-search');
  await g('commit', '-q', '--allow-empty', '-m', 'remote work');
  await g('push', '-q', path.join(dir, 'origin.git'), 'topic/remote-search');

  await page.goto('/');
  await page.keyboard.press('n');
  const form = page.getByRole('form', { name: 'New Work Item' });
  await form.getByLabel('Key', { exact: true }).fill('E2E-2');
  await form.getByLabel('Title').fill('Remote branch');
  await form.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('link', { name: /^E2E-2 Remote branch/ }).click();

  const section = page.getByRole('region', { name: 'Worktrees' });
  await section.getByLabel('Repository').selectOption({ label: 'app' });
  await section.getByRole('button', { name: 'Existing branch' }).click();
  const combo = section.getByRole('combobox', { name: 'Existing branch' });
  await combo.fill('REMOTE-SEARCH');
  const option = section.getByRole('option', { name: 'topic/remote-search' });
  await expect(option).toBeVisible();
  await option.click();
  await expect(combo).toHaveValue('topic/remote-search');
  await section.getByRole('button', { name: 'Create worktree' }).click();

  await expect(section.getByText('topic/remote-search').first()).toBeVisible();
  expect(fs.existsSync(path.join(projects, '.worktrees', 'app', 'E2E-2-remote-branch', '.git'))).toBe(true);
});

test('creates a Queue from pasted entries', async ({ page }) => {
  await page.goto('/');
  await nav(page, 'Queues');
  await expect(page.getByRole('heading', { name: 'Queues', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New Queue' }).click();
  const form = page.getByRole('form', { name: 'New Queue' });
  const submit = form.getByRole('button', { name: 'Create Queue' });
  await expect(submit).toBeDisabled();
  await form.getByLabel('Name (optional)').fill('Sprint batch');
  // E2E-1 already exists, so only that line is rejected
  await form.getByLabel('Entries').fill('QU-1 | First queued\nE2E-1 | Clash\nBare title item');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.getByRole('heading', { name: 'Sprint batch' })).toBeVisible();
  const banner = page.getByRole('alert');
  await expect(banner).toContainText('Line 2');
  await expect(banner).toContainText('already exists');
  const items = page.getByRole('listitem');
  await expect(items.filter({ hasText: 'QU-1' })).toContainText('First queued');
  await expect(items.filter({ hasText: 'Bare title item' })).toContainText(/Q-\d+/);
  await expect(items.filter({ hasText: 'QU-1' })).toContainText('Inbox');
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toBeHidden();

  await nav(page, 'Queues');
  await expect(page.getByRole('row').or(page.getByRole('listitem')).filter({ hasText: 'Sprint batch' })).toContainText('0 of 2 Done');
});

test('defers and removes Queue items without confirmation', async ({ page }) => {
  await page.goto('/queues');
  await page.getByRole('button', { name: 'New Queue' }).click();
  const form = page.getByRole('form', { name: 'New Queue' });
  await form.getByLabel('Entries').fill('QD-1 | Defer me\nQD-2 | Stay put\nQD-3 | Remove me');
  await form.getByRole('button', { name: 'Create Queue' }).click();
  const items = page.getByRole('listitem');
  await items.filter({ hasText: 'QD-1' }).getByRole('button', { name: 'Defer to end' }).click();
  await expect(items.last()).toContainText('QD-1');
  await expect(items.last()).toContainText('Deferred');
  await items.filter({ hasText: 'QD-3' }).getByRole('button', { name: 'Remove from Queue' }).click();
  await expect(items.filter({ hasText: 'QD-3' })).toHaveCount(0);
});

test('adds an existing Work Item to a Queue through the picker', async ({ page }) => {
  await page.goto('/queues');
  expect((await page.request.post('/api/work-items', { data: { key: 'QA-2', title: 'Loose item', status: 'Inbox' } })).ok()).toBe(true);
  for (const entries of ['QA-1 | Already queued', 'QA-3 | Target Queue']) {
    await page.getByRole('button', { name: 'New Queue' }).click();
    const form = page.getByRole('form', { name: 'New Queue' });
    await form.getByLabel('Entries').fill(entries);
    await form.getByRole('button', { name: 'Create Queue' }).click();
    await page.getByRole('link', { name: 'All Queues' }).click();
  }
  await page.getByRole('link', { name: /^Queue \d{4}-\d{2}-\d{2}$/ }).last().click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Add to Queue' });
  await picker.getByLabel('Search').fill('QA-');
  await expect(picker.getByRole('button', { name: 'Add QA-1' })).toHaveCount(0);
  await picker.getByRole('button', { name: 'Add QA-2' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'QA-2' })).toHaveCount(1);
});

test('moves a finished Queue to Finished and makes it read-only', async ({ page }) => {
  await page.goto('/queues');
  await page.getByRole('button', { name: 'New Queue' }).click();
  const form = page.getByRole('form', { name: 'New Queue' });
  await form.getByLabel('Name (optional)').fill('Wrap-up batch');
  await form.getByLabel('Entries').fill('QF-1 | First to finish\nQF-2 | Second to finish');
  await form.getByRole('button', { name: 'Create Queue' }).click();
  await expect(page.getByRole('heading', { name: 'Wrap-up batch' })).toBeVisible();
  const queueUrl = page.url();
  const items = page.getByRole('listitem');
  await expect(items.filter({ hasText: 'QF-1' }).getByRole('button', { name: 'Defer to end' })).toBeVisible();

  const list = (await (await page.request.get('/api/work-items')).json()) as { id: number; key: string }[];
  for (const key of ['QF-1', 'QF-2']) {
    const id = list.find((i) => i.key === key)!.id;
    expect((await page.request.patch(`/api/work-items/${id}`, { data: { status: 'Done' } })).ok()).toBe(true);
  }

  await expect(page.getByText('2 of 2 Done · finished')).toBeVisible();
  await expect(items.filter({ hasText: 'QF-1' })).toContainText('Done');
  await expect(items.filter({ hasText: 'QF-2' })).toContainText('Done');
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Defer to end' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove from Queue' })).toHaveCount(0);

  await nav(page, 'Queues');
  await expect(page.getByRole('link', { name: 'Wrap-up batch' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Finished' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Wrap-up batch' })).toContainText('2 of 2 Done');
  await page.goto(queueUrl);
  await expect(page.getByRole('heading', { name: 'Wrap-up batch' })).toBeVisible();
});

test('opens an empty Queue when every line is rejected', async ({ page }) => {
  await page.goto('/queues');
  await page.getByRole('button', { name: 'New Queue' }).click();
  const form = page.getByRole('form', { name: 'New Queue' });
  await form.getByLabel('Entries').fill('E2E-1 | Clash');
  await form.getByRole('button', { name: 'Create Queue' }).click();
  await expect(page.getByRole('heading', { name: /^Queue \d{4}-\d{2}-\d{2}$/ })).toBeVisible();
  await expect(page.getByText('This Queue is empty.')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('E2E-1 | Clash');
});

test('starts and ends a Sprint from the Dashboard', async ({ page }) => {
  await page.goto('/settings');
  const mainNav = page.getByRole('navigation', { name: 'Main' });
  await expect(mainNav.getByRole('link', { name: 'Dashboard', exact: true })).toHaveCount(0);
  await page.getByLabel(/Sprint Review/).check();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await nav(page, 'Dashboard');
  await expect(page.getByText(/Sprint Review lets you/)).toBeVisible();
  await page.getByLabel('Name (optional)').fill('Demo sprint');
  await page.getByRole('button', { name: 'Start Sprint' }).click();
  await expect(page.getByRole('status')).toContainText('Demo sprint');

  await page.goto('/settings');
  await page.getByLabel(/Sprint Review/).uncheck();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('alert')).toContainText('End the Sprint first');

  await nav(page, 'Dashboard');
  await page.getByRole('button', { name: 'End Sprint', exact: true }).click();
  await page.getByRole('button', { name: 'End Sprint and archive' }).click();
  await expect(page.getByRole('button', { name: 'Start Sprint' })).toBeVisible();

  await nav(page, 'Settings');
  await page.getByLabel(/Sprint Review/).uncheck();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(mainNav.getByRole('link', { name: 'Dashboard', exact: true })).toHaveCount(0);
});

test('says so when the server goes away', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/health', (r) => r.abort());
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'Cannot reach the AI Workplace server' })).toBeVisible();
});
