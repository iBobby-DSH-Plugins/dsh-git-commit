# Development

This is a TypeScript Cordis Host/Client plugin. Edit `src/`; `pnpm build:runtime` generates committed `lib/` JS, maps and declarations. The Client uses DSH's `window.__ModuleLoader__`; installation needs no compiler. Node **22.22.1+** is required.

Edit static model instructions in `prompts/*.md`. Run `pnpm prompts:format` to wrap prose at 80 columns, then `pnpm build:runtime` to inline the compiled text. Blank lines and lists are preserved; a trailing backslash marks a required line break. User-provided instructions never go through this formatter.

```sh
pnpm install --frozen-lockfile
pnpm check
npm pack --dry-run
```

The tests cover the Host authenticated route, Git snapshot isolation, Diff routing, commit results, settings persistence, Client registry/Session initialization, Session panel section registration/rendering and scoped Session props, LLM metrics, recursive repository discovery, nested staging isolation, grouped setting inheritance, shared model limits, and independent batch outcomes. The Client test harness is a lightweight React-hook simulation, not a real Electron/Desktop renderer. Always test a new release in DSH Desktop as well.

Package identity: the DSH Client module registration ID passed to `window.__ModuleLoader__.load()` **must equal** `package.json.name` (`@ibobbyts/dsh-git-commit`), because the boot graph uses npm package names. The Host-side `cordis.patch.yml` row key remains `dsh-git-commit`, and the injected Cordis service remains `gitCommit`. Changing the npm package scope without updating the Client registration makes the entire UI fail to load; a test asserts their equality.

Use the official GitHub repository as source of truth. See [Architecture](ARCHITECTURE.md), [Configuration](CONFIGURATION.md), [Release guide](RELEASING.md) and [MITNC-1.0 license](../LICENSE).

## Build and distribution checks

Use Node 24.22.3 and the `packageManager` pnpm version for maintenance. `pnpm install --frozen-lockfile` prepares development dependencies. `pnpm typecheck` checks Host and Client separately; `pnpm build:runtime` refreshes generated `lib/`; `pnpm test` builds an isolated candidate before testing; `pnpm check:dist` independently rebuilds and compares all artifacts, then packs and tests clean tarball/Git installation. `pnpm check` combines these with one candidate build. Installation uses prebuilt JS; it runs no plugin compiler lifecycle hook.

Verified with DSH 0.3.0-rc.2 through source review, automated checks and an isolated Web session.

The development SDK and its peer dependencies target DSH 0.3.0-rc.2. Keep Host and Client declarations aligned with the published packages.
