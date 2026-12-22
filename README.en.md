# Git Commit Panel

[简体中文](README.md) · English

Review changes across repositories and generate commit messages with a DSH model from a section in the DSH Session panel.

DSH 0.3.0-rc.4 verified by source review, automated checks and isolated Web loading. Desktop testing on this version is pending.

Plugin Node.js range `>=22.22.1`

## Install and use

In DSH Desktop, open Plugins → Add plugin → Git repository and paste this URL. Quit and reopen DSH after installation.

```text
https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git
```

Open a Git project or a folder containing repositories, switch to the Chat view and open the Session panel from the top-right header. The plugin appears as the **Git commit** section, which you can fold or drag to reorder beside the other sections. Check branches and line counts, then commit individually or in bulk.

## What gets committed?

- Subrepositories are selected by default. **Commit all repositories** includes every checked subrepository.
- Existing staged changes take precedence. Otherwise the panel stages all non-ignored changes outside excluded subpaths before the configured model generates a message. If generation fails, the changes stay staged.
- **Committing never pushes automatically.** Push and Merge and delete are separate actions. The latter merges into the local default branch and deletes the local source branch on success.

[Panel settings](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/docs/CONFIGURATION.md) · [Troubleshooting](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/docs/INSTALLATION.md) · [Git operations](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/docs/ARCHITECTURE.md)

## Sources and licensing

Original code and documentation by iBobby use [MITNC-1.0](LICENSE). [References and dependency licenses](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/THIRD_PARTY.md)
