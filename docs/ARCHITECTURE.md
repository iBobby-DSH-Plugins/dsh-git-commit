# Architecture and safety model

## Integration

- Host `lib/index.js` registers the Cordis service `gitCommit` and an authenticated exact Connection fetch route at `/api/git-commit`; it does not expose an unauthenticated web server.
- Client `lib/client.js` is a Web/Desktop browser-loader bundle using DSH's official Session panel section (`conversation.session.panel.section`, `id: git-commit`, order `50`) and native right-sidebar slots. Both are session-scoped: the section and settings page receive `sessionId` and `useSessions` through their slot props, so each surface targets its own Session's effective working directory. The plugin registers no `shell.overlay` or `plugins.bundle.config` entry.
- The targeted directory is the Session's effective working directory — DSH's live `workingDirectory` projection, which carries worktrees entered from the chat UI or the `create_worktree` tool — falling back to the row's original `cwd` when no projection value exists. The Host resolves `sessionId`-only requests through the same precedence: the `workingDirectory` service, then the Session's original header directory.
- The Host watches filesystem changes with `fs.watch` and a bounded debounce; the Client checks a cheap change token every 900 ms. The Client refreshes full status when the token or workspace scope changes, or on the 30-second fallback. After a failed poll it keeps the last snapshot with a refresh error and probes again after five seconds even if the token is unchanged. Until the first snapshot arrives, counts are unknown, not zero.

## Git index isolation

1. `plannedMode()` chooses `staged` if the real index has staged entries; otherwise it chooses `all`.
2. If there are no staged changes, the Host runs `git add -A` on the real index **before** generating a commit message. If message generation fails, the staged content is deliberately retained for inspection or retry. Existing staged changes are not expanded with unstaged changes.
3. `preparedSnapshot(root, 'staged')` captures the candidate tree and Diff from the real index. Commit message generation sees only this preselected snapshot. After generation, the plugin verifies HEAD and index tree, then performs `git commit` with normal hooks. Newly edited, unstaged content is not silently added to the commit.
4. The result retains the originally selected scope (`staged` or `all`). The real committed message, seven-digit hash, and actual line statistics are returned. A rejected hook never reports success; staged changes may remain after failure.

Commit retries stay inside the same per-repository lock. A retry reuses the selected index tree and any successfully generated message rather than restaging; the pre-write HEAD and index checks still apply. Once Git reports that the commit was written, only result readback can retry. Cancellation stops further attempts, and a clean batch target or rejected admission is not retried. Intermediate failures are not published to the Client.

When inclusion is on, the Host verifies that each group mutation still targets the main repository or an exact, selected subrepository root in the workspace. Automatic staging excludes all nested repository boundaries, including unchecked subrepositories and excluded worktrees, and prunes directories configured in **Ignore subpaths**, so hidden repositories cannot be staged as embedded-repository gitlinks. Even under an ignored directory, exclusions match the exact repository path and its descendants without asking Git to stage any ignored path. The real staged index remains authoritative when the user staged paths explicitly. Workspace discovery and status reads never mutate the index or refs.

The plugin does not fetch, amend, force-push, reset refs, or stage ignored files. Commit, explicit Push and explicit Merge-and-delete share a per-repository exclusion lock: duplicate requests for the same operation share its result, while a different in-flight operation is rejected rather than queued.

`src/core/actions.ts` owns the follow-up Git operations, exposed by both the `gitCommit` Host service and the existing authenticated RPC allowlist. Push honors normal Git push configuration for an upstream branch; without an upstream it pushes `HEAD:refs/heads/<branch>` to origin and sets upstream. Merge-and-delete resolves `origin/HEAD` without guessing, requires an attached non-default/non-main branch, a clean index/worktree and no unfinished Git operation, then switches to the existing local default, merges the captured source tip, checks that the source has not moved and deletes it using `-d`. Failure results include the stage and completed `merged`/`deleted` flags. Conflicts are preserved for manual resolution; no automatic reset, forced delete, remote deletion or push occurs.

## Model-visible commit notice

A successful commit with a Session ID saves a notice for that Session in `$DSH_HOME/dsh-git-commit-notices.json`. The latest commit replaces any pending notice. Entries expire after seven days and the file holds up to 100 Sessions.

- Desktop counts both Agent inbox queues as active work. Saving or restoring a notice leaves both queues idle. On Agent creation the plugin removes a previously queued Git notice only when its source and stored message ID match.
- At `agent/pre-step`, the plugin awaits the other listeners. For an accepted, nonempty batch it checks that HEAD still matches, then prepends the notice before the existing messages. Rejected, empty and cancelled steps cannot start work for a notice.
- The message source is `{ kind: 'git-commit', form: 'notice', summary }`. The model receives the context and the Session log and Trajectory retain it without a user Chat row.
- The matching `user/message` append retires the record. Cancellation before append leaves it available for another attempt. A late append or HEAD check cannot clear a newer commit.
- All of this is advisory: notice failures are logged and never turn a completed commit into a failed result.

## LLM context routing (at most two calls per attempt)

The Host shares a FIFO across all repositories and Sessions for each resolved provider/model pair. Each commit holds one slot through its complete model generation phase (classification and final generation), then releases it even on failure. Git phases and caller-supplied messages do not use these slots. Different models run independently.

The plugin builds a complete file inventory and parses each unified Diff file section. A file is **large** when it exceeds **2,000 changed lines or 60,000 patch characters**; the character gate catches a single generated line such as a source map. When every file is below both thresholds, it makes one generation call. Otherwise, it makes one classification call with every path/stat and a bounded sample of each large file: at most 200 patch lines, each clipped to 400 characters, shared across a 48,000-character sample budget. A strictly parsed model decision determines which large files need full Diff.

Every model-visible patch is bounded. Previews stop at 200 lines, a 400-character line cap and 24,000 characters. Selected full patches are included whole up to 120,000 characters; a larger selected patch is clipped to 120,000 characters with a 2,000-character line cap. The final input reserves at most 60% of the request safety budget for patch text and allocates it cheapest-first, so one generated artifact cannot starve accompanying source files. Any omitted content carries an explicit `[TRUNCATED ...]`, `[BOUNDED ...]`, `[FULL GIT PATCH CLIPPED]` or `[no patch text fit ...]` marker. Missing/invalid decisions fall back to full Diff, still subject to the same ceilings. The plugin fails explicitly when even the inventory, instructions and minimal patch framing cannot fit; it never silently drops files or launches unbounded Map-Reduce requests.

Classification and final generation use the same reasoning effort. Both prefer `low`, then `medium`, then `off` (including `none` or `disabled`). If none match, the plugin uses the first valid effort advertised by the provider. When no effort is available, it leaves the selection to the provider.

Both calls forward the requesting Session id as `GenerateOptions.sessionId`: Session-keyed provider routes reuse it for request routing and prompt caching, and OpenCode rejects a call without its `x-opencode-session` header (400 `MissingSessionID`). A commit requested without a Session (for example by another Host plugin passing only `cwd`) sends no Session metadata, exactly like any other Session-less one-shot call.

Both model inputs are best-effort redacted with `@visulima/redact` credential rules. Redaction is *not* a guarantee against every secret or sensitive source path. The real Git snapshot is never modified by prompt redaction. Review changes and avoid staging credentials before committing.

The final prompt is checked against `min(1.5M, contextWindow * 2)` characters as a hard safety ceiling. Character counts are not token counts; the provider remains the authority on exact context fit.

## Statistics

Each direct `ctx.llm.stream()` call captures provider `usage` and local monotonic time. The returned `llm` object aggregates input including cache-read and cache-write, output, cache and reasoning counts, TTFT, elapsed model-phase time and decoded-token throughput. Missing provider usage stays `null`. `totalDurationMs` measures the entire commit operation. Caller-supplied messages skip LLM generation and its usage object.

## Config and lifecycle

Settings are atomically written to `$DSH_HOME/dsh-git-commit.json`, permissions `0600` on newly written files, with per-repository instructions keyed by canonical Git root and global UI settings. The Client keeps no panel position state: an older `floatingPosition` value in the settings file is ignored on read and rejected by `saveSettings`, and placement, width, scrolling, collapsing and ordering belong to DSH's official Session panel. The Client registers the `conversation.session.panel.section` entry `git-commit` at order `50` and the session-scoped native right-sidebar settings tab `dsh-git-commit/settings`; opening Settings from the section switches to that tab and dismisses a Session panel overlay. No settings are written inside a Git repository.

## Validation

- `pnpm check`: separate Host/Client types, candidate builds, artifact/install checks and Node integration tests using real temporary Git repositories plus a Client browser-loader hook harness.
- `npm pack --dry-run`: inspect the publishable artifact.
- Real Desktop rendering, actual LLM provider calls, and registry package installation must still be checked in an installed DSH runtime; passing component tests alone cannot establish those behaviors.

## Completion notice

The Client keeps the success notice visible for 10 seconds of **unhovered** time. Hovering anywhere on the section body pauses both the dismissal timer and CSS progress animation. The CSS animation timeline retains its original ten-second duration without recalculating negative `animation-delay` on hover transitions, avoiding progress-bar disappearance after repeated mouse entries. Moving the pointer out resumes from the remaining time. Collapsing or hiding the section is owned by the official Session panel. A new commit result replaces only the previous commit countdown. Push and merge-and-delete each own a separate success/failure notice and timer; a new result for one operation never restarts or clears another operation's timer. Horizontal dividers exist only between visible result notices. Switching the active repository clears follow-up notices, and late responses are scoped to their original view epoch.
