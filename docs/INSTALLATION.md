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

## Missing floating panel

The panel is displayed only for a mounted Conversation Session, not the global Plugins screen. If the Client module is present but the overlay is absent, open Desktop DevTools and inspect:

```js
window.__DSH_BOOT__?.entries?.find(row => row.id === '@ibobbyts/dsh-git-commit')
document.querySelector('style[data-dsh-git-commit="true"]')
document.querySelector('.dgc-root')
```

A missing boot-graph entry suggests the bundle is disabled or installed to another profile; a missing style tag suggests the Client did not activate. A `loaded without registering "@ibobbyts/dsh-git-commit"` error indicates an outdated Client bundle with the incorrect unscoped module identity (fixed in v0.2.1). Inspect the Desktop console for runtime errors. If the panel is outside its containing viewport, use **Git commit settings → Reset floating window position**; window resizing will also clamp it back into bounds.

Do not alter or remove `$DSH_HOME/dsh-git-commit.json` to fix position unless intentionally resetting all plugin preferences.
