# Install, upgrade and troubleshoot

## Install this fork

For Desktop, launch the app once to create its profile, then fully quit it. Use Desktop's installed `dsh` command (Desktop menu **Manage dsh Command…**). For a separate web profile, use its compatible DSH CLI:

```sh
# Quit Desktop completely before CLI changes.
dsh plugin --profile desktop add "git+https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git"
# Web profile instead:
dsh plugin --profile web add "git+https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git"
```

The package declares its `dsh.bundle.patch` to activate the Host and Client. Select **Enable** if it is not already enabled, and restart Desktop after changing the plugin set. Node **^24.22.3 || >=26.13.1** is required by the plugin.

For source-based installs, Plugins → Add plugin → third-party plugin also accepts `https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git`. Both source and published npm versions provide the same `gitCommit` Cordis service.

## Upgrading from Git installs / v0.1.x

The old package was named `dsh-git-commit` without a scope. The published package is **`@ibobbyts/dsh-git-commit`**. Remove the old package/bundle, then install the scoped package so both do not register the same DSH IDs and endpoint. The persisted settings file is left intact by normal uninstall.

```sh
dsh plugin --profile desktop remove dsh-git-commit
dsh plugin --profile desktop add "git+https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git"
```

For later updates, check the installed source and revision in the Plugins UI. Keep one copy of the scoped bundle. If DSH reports `ambiguous-install`, remove the old entry before adding the new build.

## Missing Session panel section

The commit UI is a custom section of DSH's official Session panel. It appears only in the Chat view while that panel is open, and the sheet shows **Git commit** / **Git 提交**; the Trajectory view and other views do not show it. If the plugin is enabled but the section is absent, confirm the panel is open from the header toggle and check whether the current folder is non-Git with auto-hide enabled. In Desktop DevTools inspect:

```js
window.__DSH_BOOT__?.entries?.find(row => row.id === '@ibobbyts/dsh-git-commit')
document.querySelector('style[data-dsh-git-commit="true"]')
document.querySelector('[data-session-panel-section="git-commit"] .dgc-panel')
```

A missing boot-graph entry suggests the bundle is disabled or installed to another profile; a missing style tag suggests the Client did not activate. A `loaded without registering "@ibobbyts/dsh-git-commit"` error indicates an outdated Client bundle with the incorrect unscoped module identity (fixed in v0.2.1). Inspect the Desktop console for runtime errors. Width, scrolling, collapsing, ordering and placement belong to DSH's Session panel; the plugin has no position setting or reset button.
