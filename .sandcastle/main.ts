// Sequential Reviewer — implement-then-review loop
//
// This template drives a two-phase workflow per issue:
//   Phase 1 (Implement): A sonnet agent picks an open issue, works on it
//                        on a dedicated branch, commits the changes, and signals
//                        completion.
//   Phase 2 (Review):    A second sonnet agent reviews the branch diff and either
//                        approves it or makes corrections directly on the branch.
//
// A third step then pushes the branch, opens a pull request, merges it, and
// updates local main so the next issue builds on the merged result.
//
// Both phases share a single sandbox created via createSandbox(), so the
// implementer and reviewer work on the same explicit branch.
//
// The outer loop repeats up to MAX_ITERATIONS times, processing one issue per
// iteration and stopping early once the backlog is exhausted (an implement
// phase that produces no commits). This is a middle-complexity option between
// the simple-loop (no review gate) and the parallel-planner (concurrent
// execution with a planning phase).
//
// Usage:
//   npx tsx .sandcastle/main.ts
// Or add to package.json:
//   "scripts": { "sandcastle": "npx tsx .sandcastle/main.ts" }

import * as sandcastle from "@ai-hero/sandcastle";
import { podman } from "@ai-hero/sandcastle/sandboxes/podman";
import { execFileSync } from "node:child_process";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Maximum number of implement→review cycles to run before stopping.
// Each cycle works on one issue. Raise this to process more issues per run.
const MAX_ITERATIONS = 100;

// Hooks run inside the sandbox before the agent starts each iteration.
// npm install ensures the sandbox always has fresh dependencies.
const hooks = {
  sandbox: { onSandboxReady: [{ command: "npm install" }] },
};

// Copy node_modules from the host into the worktree before each sandbox
// starts. Avoids a full npm install from scratch; the hook above handles
// platform-specific binaries and any packages added since the last copy.
const copyToWorktree = ["node_modules"];

// The base branch every iteration branches from and every PR targets.
const BASE_BRANCH = "main";

// Runs on the host (which is already authenticated with gh and git), not in
// the sandbox, so the container never needs push or merge permissions.
function host(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

// Pushes the iteration branch, opens a PR against BASE_BRANCH, merges it, and
// fast-forwards the local base branch so the next iteration starts from the
// merged result.
function openAndMergePullRequest(branch: string, commitCount: number): void {
  const log = host("git", ["log", `${BASE_BRANCH}..${branch}`, "--format=- %s"]);
  const title = host("git", ["log", `${BASE_BRANCH}..${branch}`, "--format=%s"]).split("\n").at(-1)!;

  host("git", ["push", "--set-upstream", "origin", branch]);

  const prUrl = host("gh", [
    "pr", "create",
    "--base", BASE_BRANCH,
    "--head", branch,
    "--title", title,
    "--body", `Automated by Sandcastle (${commitCount} commit(s)).\n\n${log}`,
  ]);
  console.log(`Opened ${prUrl}`);

  // No --delete-branch: gh would also try to delete the local branch, which is
  // still checked out in the sandbox worktree and makes git refuse. Delete only
  // the remote branch; the local one goes away with the sandbox.
  host("gh", ["pr", "merge", prUrl, "--merge"]);
  console.log(`Merged ${prUrl}`);
  host("git", ["push", "origin", "--delete", branch]);

  host("git", ["pull", "--ff-only", "origin", BASE_BRANCH]);
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
  console.log(`\n=== Iteration ${iteration}/${MAX_ITERATIONS} ===\n`);

  // Generate a unique branch name for this iteration.
  const branch = `sandcastle/sequential-reviewer/${Date.now()}`;

  // Create a single sandbox that both the implementer and reviewer share.
  // This gives both agents a real, named branch that persists across phases.
  const sandbox = await sandcastle.createSandbox({
    branch,
    sandbox: podman(),
    hooks,
    copyToWorktree,
  });

  try {
    // -----------------------------------------------------------------------
    // Phase 1: Implement
    //
    // A sonnet agent picks the next open issue, writes the
    // implementation (using RGR: Red → Green → Repeat → Refactor), and
    // commits the result.
    //
    // The agent signals completion via <promise>COMPLETE</promise> when done.
    // -----------------------------------------------------------------------
    // One iteration so each outer pass implements a single issue on its own
    // branch, then hands it to the reviewer. A higher value lets the agent
    // drain the whole backlog onto this one branch in a single pass, which
    // defeats the per-issue review.
    const implement = await sandbox.run({
      name: "implementer",
      maxIterations: 1,
      agent: sandcastle.claudeCode("claude-sonnet-5-5"),
      promptFile: "./.sandcastle/implement-prompt.md",
    });

    if (implement.commits.length === 0) {
      // No commits means the backlog is empty or every remaining issue is
      // blocked — there is nothing left to implement or review, so stop.
      console.log("Implementation agent made no commits. Stopping.");
      break;
    }

    console.log(`\nImplementation complete on branch: ${branch}`);
    console.log(`Commits: ${implement.commits.length}`);

    // -----------------------------------------------------------------------
    // Phase 2: Review
    //
    // A second sonnet agent reviews the diff of the branch produced by
    // Phase 1. It uses the {{BRANCH}} prompt argument to inspect the right
    // branch, and either approves or makes corrections directly on the branch.
    // -----------------------------------------------------------------------
    await sandbox.run({
      name: "reviewer",
      maxIterations: 1,
      agent: sandcastle.claudeCode("claude-sonnet-5-5"),
      promptFile: "./.sandcastle/review-prompt.md",
      promptArgs: {
        BRANCH: branch,
      },
    });

    console.log("\nReview complete.");

    // Phase 3: every iteration ends as a merged pull request. If this throws
    // (e.g. failing required checks, merge conflict) the run stops rather than
    // stacking further iterations on an unmerged base.
    openAndMergePullRequest(branch, implement.commits.length);
  } finally {
    await sandbox.close();
  }
}

console.log("\nAll done.");
