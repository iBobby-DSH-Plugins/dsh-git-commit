# Host service API

## Calling from another Host plugin

`@ibobbyts/dsh-git-commit` exposes a **Cordis-native Host service**. Declare `gitCommit` in your plugin's injection list. No separate MCP server or browser RPC is required:

```ts
import type {} from '@ibobbyts/dsh-git-commit'; // optional: Context type augmentation

export const inject = ['gitCommit'];

export async function run(ctx: import('@deepseek-ai/cordis').Context, cwd: string) {
  const result = await ctx.gitCommit.commit({ cwd });
  if (!result.success) throw new Error(result.error ?? 'Git commit failed');

  return {
    hash: result.hash,            // first 7 hex characters
    message: result.message,      // actual committed message
    additions: result.additions,  // actual committed lines
    deletions: result.deletions,
    scope: result.scope,          // 'staged' or 'all'
    llm: result.llm,              // optional Token/TTFT/speed statistics
  };
}
```

`cwd` may point anywhere inside a Git worktree. Pass `{message: 'type: subject'}` to commit with a **caller-supplied message** instead of invoking an LLM, while retaining all snapshot and hook checks. Other operations include `ctx.gitCommit.status({cwd})` and `ctx.gitCommit.settings({cwd})`. For a Git repository, the current Host reports `hasChanges` independently of line counts, so changes such as executable-bit updates and empty files can still be committed. If the previous Host bundle omits this field, the Client falls back to the line counts and the staged, untracked and binary file counts. With only `{sessionId}`, the service targets that Session's effective working directory (worktree-aware, through DSH's `workingDirectory` service), falling back to its original project directory. Importing the types is optional at runtime; the service requires this plugin to be installed and enabled in the same DSH profile.

`ctx.gitCommit.workspaceRepositories({cwd, discover: true})` previews discovered subrepositories outside ignored directories as canonical roots, names and workspace-relative paths, even if inclusion is off or an individual repository is unchecked. The response includes the effective `ignoredSubrepositoryDirs` used by that scan. When Git cannot confirm a discovered directory, `scanError` names its workspace-relative path followed by Git's own explanation (plus a count when several failed); `scanErrorKind: 'unsafe_directory'` with `scanErrorPath` marks a directory Git refused for dubious ownership, which the bundled Client renders as a short localized hint. Without `discover`, only checked subrepositories are returned and disabled workspaces are not scanned. Passing an enabled `workspaceCwd` with an exact target `cwd` scopes Status, Commit, Push and Merge-and-delete to that group's main or included repositories; grouped commits also apply the main repository's fallback settings. With `batch: true`, a clean commit target returns `status: 'skipped'` and no commit hash instead of a failure status. It does not start other commits on its own.

`saveSettings` accepts `includeSubrepositories` and `subrepositorySelection` scoped to the effective directory. Inclusion defaults to `true` in Git and non-Git workspaces unless explicitly saved as `false`. `subrepositorySelection` patches individual relative paths (`true` to check, `false` to uncheck); `settings` returns unchecked paths in `excludedSubrepositoryPaths`. `ignoredSubrepositoryDirs` replaces the workspace's skipped directory names (literal, exact at any depth); see [Ignore subpaths](CONFIGURATION.md) for the current defaults. An explicit list remains workspace-local; pass `[]` for no ignored directories or `null` to restore the defaults. Grouped automatic staging excludes pruned directories but does not alter files already staged explicitly. It also accepts `modelConcurrency` as a partial map keyed by the JSON tuple `[provider, model]`; each changed model limit must be a positive safe integer. Missing entries use the default of 4. The global `retryCount` accepts a nonnegative safe integer (default 1) and counts additional commit attempts, not the initial attempt.

[Full API contract](../lib/index.d.ts) · [Settings reference](CONFIGURATION.md)
