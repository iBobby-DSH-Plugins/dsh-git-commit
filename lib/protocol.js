// src/protocol.ts
const DEFAULT_MODEL_CONCURRENCY = 4;
const DEFAULT_RETRY_COUNT = 1;
const DEFAULT_IGNORED_SUBREPOSITORY_DIRS = [
	".agent-work",
	"node_modules",
	".pnpm-store",
	".venv",
	".uv-cache",
	"__pycache__",
	".svelte-kit",
	".wrangler",
	".cache",
	"target",
	".build",
	"build",
	"dist",
	"out",
	"vendor",
	"git-worktree",
	"worktrees",
	".worktrees"
];
function normalizeIgnoredDirectoryName(value) {
	if (typeof value !== "string") return void 0;
	const name = value.trim();
	return name && name !== "." && name !== ".." && !/[/\\\x00]/.test(name) ? name : void 0;
}
const modelConcurrencyKey = ({ provider, model }) => JSON.stringify([provider, model]);
export { DEFAULT_IGNORED_SUBREPOSITORY_DIRS, DEFAULT_MODEL_CONCURRENCY, DEFAULT_RETRY_COUNT, modelConcurrencyKey, normalizeIgnoredDirectoryName };

//# sourceMappingURL=protocol.js.map