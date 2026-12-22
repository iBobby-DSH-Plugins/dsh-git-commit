# dsh-git-commit

A draggable **Git status + AI commit** panel for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It shows the current Session's repository, generates commit messages using a configured DSH model, and offers explicit Push and Merge-and-delete actions.

## Compatibility

Verified with DSH 0.3.0-rc.2 through source review, automated tests and isolated Web loading.

Verified with DSH 0.3.0-rc.1 through source review, automated checks and an isolated Web session. The Desktop panel was visible after startup. No live Git operations or online model requests were performed.

## Install

For Desktop CLI installation, launch the app once to create its profile, fully quit it, and use the app-provided DSH CLI (Desktop menu **Manage dsh Command…**). Install into the profile you use:

```sh
dsh plugin --profile desktop add "git+https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git"
# For CLI web, use --profile web instead.
```

Or use **Plugins → Add plugin → Git repository** with:

```text
https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git
```

Requires Node **^24.22.3 || >=26.13.1**. Restart the corresponding DSH Host after installation; Desktop requires a full quit and reopen. Remove an old unscoped `dsh-git-commit` installation first to avoid duplicate registration. See [installation and troubleshooting](docs/INSTALLATION.md).

## Use

Open a conversation in a Git worktree or a directory containing repositories. **Include subrepositories** is on by default in Repository settings, and each discovered repository is checked by default. The floating panel shows checked subrepositories with their branches, changed-line counts, and commit actions even when the directory itself is not a Git worktree. The main repository appears only when present, and **Commit all repositories** includes all checked subrepositories. Models share a configurable concurrency limit across repositories (default 4).

If changes are already staged, Commit uses only that index. Otherwise it stages all non-ignored worktree changes **before** generating the message; a generation failure leaves them staged for inspection or retry. Git hooks run normally. Commit never pushes automatically. Push and Merge-and-delete are separate user actions; merging switches to the existing local default branch and safely deletes the local source branch. Conflicts are preserved for inspection.

A successful commit can notify the requesting Session's model at the next accepted step with messages, without waking an idle Agent or adding a user Chat message.

## Documentation

- [Settings and panel behavior](docs/CONFIGURATION.md)
- [Architecture and Git side effects](docs/ARCHITECTURE.md)
- [Host service API](docs/API.md)
- [Development](docs/DEVELOPMENT.md) · [Release procedure](docs/RELEASING.md)
- [Development rules](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/AGENTS.md) · [Third-party licenses](THIRD_PARTY.md)

[MITNC-1.0](LICENSE).
