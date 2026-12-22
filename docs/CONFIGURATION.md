# Settings and Session panel section

`Git commit settings` is rendered in DSH's native right sidebar. The page automatically saves changes; there is no Save button or Saved notice. Save failures are shown.

The commit controls themselves live in DSH's official Session panel as the **Git commit** section (see [Session panel section](#session-panel-section) below).

The settings page has two tabs at its top:

- **Repository** (default when a Git project is active): **Model** (inherit or select an explicit DSH provider/model), **Concurrency** (shown with an explicit model), **Inherit global instruction** (checked by default), **Repository commit instruction**, and the path. Under the path, **Include subrepositories** is on by default for both Git and non-Git workspaces. Below the switch, **Ignore subpaths** manages directory names to skip before discovery. The remaining list shows workspace-relative paths even when inclusion is off. Each discovered subrepository has its own checkbox, checked by default; only checked subrepositories are included in the section and batch commits. In a non-Git directory, use the Repository tab to configure inclusion; the Global tab remains the default there.
- **Global**: **Global commit instruction**, **Model** (explicit DSH provider/model or DSH default), **Concurrency**, **Retry count** (default **1**), **Hide the section in non-git projects** (off by default), **Show token details** (off by default), and **Countdown color** (orange `#f59e0b` by default).

The preview recursively finds independent Git worktrees, excluding symlinked directories, submodules and linked worktrees. Inclusion and individual checkbox choices are saved for the Session's effective directory; model and instruction overrides are saved for the canonical Git root. An explicit off choice is saved; workspaces with no saved choice use the on default.

**Ignore subpaths** matches whole directory names at any depth, not relative paths or glob patterns. The default names are:

- Dependencies and caches: `node_modules`, `.pnpm-store`, `.venv`, `.uv-cache`, `__pycache__`, `.cache`, `vendor`.
- Build output and tooling: `.svelte-kit`, `.wrangler`, `target`, `.build`, `build`, `dist`, `out`.
- Plugin and worktree directories: `.agent-work`, `git-worktree`, `worktrees`, `.worktrees`.

An explicitly saved list replaces the defaults for that workspace and is kept as-is. Add a name with Enter or **Add**, remove a name with **×**, or choose **Restore defaults** to use the current defaults again. Changes refresh the workspace's settings list, Session panel section and batch scope.

Grouped status and automatic staging skip these directories even when they contain tracked files. If a workspace keeps maintained files under a name such as `vendor` or `build`, remove that name from its list. Files you explicitly stage still take precedence. Ignoring a name never deletes files and does not affect opening a pruned repository directly.

When a subrepository is opened directly, a missing model or instruction uses the same global rules as before. When operated from a main repository's Session panel section, each missing setting falls back to that main repository: **child model override → main model override → global model override → DSH default → first configured model**. A nonempty child instruction replaces the main instruction; the child's explicitly set global-instruction checkbox takes precedence over the main checkbox. When there is no main Git repository, there is no intermediate fallback.

Each effective **provider/model** pair has one shared positive-integer concurrency limit, default **4**. Editing the same model from Global or Repository edits the same value; the limit applies across all repositories and Sessions in one Host. Changes to the limit affect queued work without interrupting active model generation. It does not limit explicit Push, Merge-and-delete, or commits with caller-supplied messages.

**Retry count** is a global number of additional attempts after a commit error. For example, **1** means up to two attempts in total; **0** disables retries. During retries the repository stays in its existing committing state. A successful result is displayed normally; if every attempt fails, only the last error is shown. Batch commits use the same policy independently per repository. Push and Merge-and-delete are not retried.

## Error diagnostics

The Host writes Git commit, push, merge-and-delete, status, discovery, settings, model and notice failures to the active profile's `$DSH_HOME/dsh-git-commit-errors.jsonl` (default: `~/.dsh/dsh-git-commit-errors.jsonl`). It creates the file on the first error and keeps one previous segment (`.jsonl.1`). Rotation is triggered around 8 MiB, between records; it does not cut an individual response. Logs are local, mode `0600`, and cover this plugin, not DSH's chat model requests. Expected states such as a non-Git workspace, a clean batch target, and cancelled Client polls do not produce error entries.

For model errors and anomalies, the record contains classification or generation, provider/model, attempt, terminal reason, usage and the complete model text, reasoning and tool-call content that DSH delivered to the plugin, including any partial output received before interruption. An upstream failure can arrive with no output blocks. The Host does not save model input, Git patches, transport headers, attachment contents or provider replay metadata. Known credential patterns are redacted without otherwise shortening the response; model output may still contain sensitive project text or unrecognized secrets, so review it before sharing. The `runId` and `commitId` link a model error with the failed commit attempt even when a retry succeeds. For unrelated Git and Host failures, the log records operation, stage, reason and available safe error codes rather than raw commands or stderr.

If the browser cannot obtain a Connection response, the Client retains up to 100 transport-failure records under `dsh-git-commit:transport-errors` in local storage for that origin, when storage is available. These entries contain only time, operation, diagnostic category and HTTP status when known.

## Session panel section

The Git commit UI is a custom section of DSH's official Session panel. It is registered in `conversation.session.panel.section` with `id: git-commit`, `order: 50`, and the localized title **Git commit** / **Git 提交**. It appears only in the Chat view while the Session panel is open; the Trajectory view and other views do not show it. The official panel owns the surrounding width, scrolling, collapsing and drag reordering, and presents the section at 300–360px when docked or 280px when it overlays the chat in a narrow frame. The section fills that width and lets the official panel scroll long repository lists instead of nesting its own scroll area. Its body applies the panel's 6px horizontal gutter, matching section titles and standard panel rows, so the left and right edges line up with the surrounding Environment rows. Commit and Settings use 36 × 36 px buttons; Push and the wider Merge-and-delete action appear when applicable.

There is no separate floating window: the plugin does not register a `shell.overlay` entry, does not persist a panel position, and has no Reset position control or bundle-detail config page. Older settings files containing `floatingPosition` remain readable; the legacy field is ignored on load and rejected when submitted as a settings patch. **Commit settings** opens the native right-sidebar tab and closes a Session panel overlay first when the panel is in overlay presentation.

## Status and commit feedback

When **Include subrepositories** is enabled and at least one discovered subrepository is checked, the section body starts with **Commit all repositories**, with **Settings** immediately to its right. If the workspace has a main Git repository, this header is followed by a divider and the main repository section. Changing the inclusion setting uses the discovered list without restarting background polling or clearing the main repository’s status and feedback. Background checks update the section and settings list only when their results change. Regardless of whether there is a main Git repository, each included subrepository section is separated by a divider and shows its name, branch, line counts and actions, in that order. A unique folder name is shown on its own; every repeated name uses its relative path instead.

**Commit all repositories** first checks the current Git status of the main repository (if present) and every included subrepository. Clean repositories are silently skipped before any commit request is sent. Each changed repository starts independently; model jobs above their shared limit wait. Success, failure and retry are per repository: failures never roll back a success or stop a sibling. This action never pushes or merges.

- Main repository row 1: branch with a tooltip containing its full name.
- Row 2: `+added` and `−deleted` relative to HEAD, plus trackable untracked text files.
- Row 3: left-aligned Commit, plus Settings when the batch header is hidden, Push after a successful commit, and Merge-and-delete for eligible non-default branches.
- Push and Merge-and-delete each have their own result notice and ten-second countdown. Hover pauses every visible countdown at its own remaining duration; a result for one operation does not reset another. The Push action remains available after a successful merge.
- On success, for **10 seconds**: first line `Committed <hash> · +<additions> −<deletions>` (monospace), second line **only** the commit subject (UI font), optional third monospace metrics line, and a configurable countdown bar. The track follows the section’s inner width; the fill keeps the same remaining percentage when the host panel width changes.
- Optional metrics: `↓ <input> · ↑ <output> | <TTFT>s · <decode speed>t/s`. Input includes uncached, cache-read and cache-write tokens; unknown values show `—`.

In a non-Git directory with at least one included subrepository, the section shows the same subrepository rows and batch controls, without a main repository row. Use Repository settings to change selections. When a non-Git directory has no included repositories, the section says **Not a git repository** and offers only Settings, with no commit action. When **Hide the section in non-git projects** is on, the section renders nothing for such a directory (neither a main Git repository nor any included subrepository), so the official Session panel hides its title as well. The setting defaults to off, which keeps the non-Git notice visible.

## Model notices

After a successful commit the model is told, at the next accepted step with messages in that Session, that those changes are committed (see [Architecture](ARCHITECTURE.md#model-visible-commit-notice)). The notice is model-facing only: it adds no Chat transcript row and never appears as your own message; it stays inspectable in the Session log and the Trajectory view. Turn it off for a profile in `cordis.patch.yml`:

```yaml
- id: dsh-git-commit
  name: '@ibobbyts/dsh-git-commit'
  config:
    notifyModel: false
```

## Language

The plugin follows DSH's Client locale service (`@deepseek-ai/dsh-client-locale`) automatically. It provides Simplified Chinese (`zh`) and English (`en`) dictionaries. Changing **DSH Settings → General → Language** updates the plugin's Session panel section title and body plus its settings page without a reload. Other DSH languages fall back to English. There is no separate plugin language setting, and the Git commit message/model output is not translated.
