import { details } from "./errors.js";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { DEFAULT_IGNORED_SUBREPOSITORY_DIRS, DEFAULT_RETRY_COUNT, modelConcurrencyKey, normalizeIgnoredDirectoryName } from "../protocol.js";
// src/core/store.ts
/** Host-owned settings. Global and repository scopes are stored outside Git. */
const HOME = () => process.env.DSH_HOME || join(homedir(), ".dsh");
/** Stable fallback for existing v1 settings files without presentation preferences. */
const DEFAULT_COUNTDOWN_COLOR = "#f59e0b";
const countdownColor = (value) => typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : DEFAULT_COUNTDOWN_COLOR;
const validFloatingPosition = (value) => value !== null && value !== void 0 && typeof value === "object" && !Array.isArray(value) && "right" in value && "top" in value && typeof value.right === "number" && typeof value.top === "number" && Number.isFinite(value.right) && Number.isFinite(value.top) && value.right >= 0 && value.top >= 0 && value.right <= 1e5 && value.top <= 1e5;
const defaults = () => ({
	version: 1,
	global: {
		instruction: "",
		model: null,
		retryCount: DEFAULT_RETRY_COUNT,
		autoHideNonGit: false,
		showTokenDetails: false,
		countdownColor: DEFAULT_COUNTDOWN_COLOR,
		floatingPosition: null
	},
	repositories: {},
	workspaces: {}
});
const plain = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isSubrepositoryPath = (value) => typeof value === "string" && !value.includes("\0") && value.split("/").every((part) => part && part !== "." && part !== "..");
function ignoredDirectoryNames(value, strict = false) {
	if (value === null || !strict && !Array.isArray(value)) return [...DEFAULT_IGNORED_SUBREPOSITORY_DIRS];
	if (!Array.isArray(value)) throw new Error("ignoredSubrepositoryDirs must be a list of directory names or null");
	const names = /* @__PURE__ */ new Set();
	for (const entry of value) {
		const name = normalizeIgnoredDirectoryName(entry);
		if (name) names.add(name);
		else if (strict) throw new Error("Each ignored subrepository directory must be a directory name, not a path");
	}
	return [...names];
}
const workspaceSettings = (value) => ({
	includeSubrepositories: value !== false && !(plain(value) && value.includeSubrepositories === false),
	excludedSubrepositoryPaths: plain(value) && Array.isArray(value.excludedSubrepositoryPaths) ? value.excludedSubrepositoryPaths.filter(isSubrepositoryPath) : [],
	ignoredSubrepositoryDirs: ignoredDirectoryNames(plain(value) ? value.ignoredSubrepositoryDirs : void 0)
});
const string = (value, field, limit = 12e3) => {
	if (typeof value !== "string" || value.length > limit) throw new Error(`${field} must be a string of at most ${limit} characters`);
	return value;
};
/** null is the fixed 'inherit global' marker for repository model selection. */
const storedModel = (value) => plain(value) && typeof value.provider === "string" && value.provider.length > 0 && typeof value.model === "string" && value.model.length > 0 ? {
	provider: value.provider,
	model: value.model
} : null;
const checkedModel = (value, key) => {
	if (value === null) return null;
	if (!plain(value) || typeof value.provider !== "string" || typeof value.model !== "string" || !value.provider || !value.model) throw new Error(`Invalid ${key} selection`);
	return {
		provider: string(value.provider, `${key}.provider`, 200),
		model: string(value.model, `${key}.model`, 400)
	};
};
function validRetryCount(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function validLimit(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}
function modelLimits(value, strict = false) {
	if (!plain(value)) {
		if (strict) throw new Error("modelConcurrency must be a provider/model limit map");
		return {};
	}
	const entries = [];
	for (const [key, limit] of Object.entries(value)) {
		let valid = false;
		try {
			const pair = JSON.parse(key);
			if (Array.isArray(pair) && pair.length === 2) {
				const selection = checkedModel({
					provider: pair[0],
					model: pair[1]
				}, "concurrency model");
				valid = selection !== null && modelConcurrencyKey(selection) === key;
			}
		} catch {}
		if (valid && validLimit(limit)) entries.push([key, limit]);
		else if (strict) throw new Error("Each model concurrency limit must be a positive safe integer for a provider/model pair");
	}
	return Object.fromEntries(entries);
}
var InstructionStore = class {
	constructor(path = join(HOME(), "dsh-git-commit.json")) {
		this.path = path;
		this.writes = Promise.resolve();
	}
	async read() {
		try {
			const data = JSON.parse(await readFile(this.path, "utf8"));
			if (!plain(data) || data.version !== 1) throw new Error("Unsupported commit settings version");
			return {
				version: 1,
				global: plain(data.global) ? data.global : defaults().global,
				repositories: plain(data.repositories) ? data.repositories : {},
				workspaces: plain(data.workspaces) ? data.workspaces : {}
			};
		} catch (error) {
			if (details(error).code === "ENOENT") return defaults();
			throw error;
		}
	}
	async get(root, { directory = root, parentRoot = null } = {}) {
		const data = await this.read();
		const repo = typeof root === "string" && plain(data.repositories[root]) ? data.repositories[root] : {};
		const parent = parentRoot !== null && plain(data.repositories[parentRoot]) ? data.repositories[parentRoot] : {};
		const model = storedModel(data.global?.model);
		const repositoryModel = storedModel(repo.model) ?? storedModel(parent.model);
		return {
			globalInstruction: typeof data.global?.instruction === "string" ? data.global.instruction : "",
			autoHideNonGit: data.global?.autoHideNonGit === true,
			showTokenDetails: data.global?.showTokenDetails === true,
			countdownColor: countdownColor(data.global?.countdownColor),
			floatingPosition: validFloatingPosition(data.global?.floatingPosition) ? {
				right: data.global.floatingPosition.right,
				top: data.global.floatingPosition.top
			} : null,
			repositoryInstruction: typeof repo.instruction === "string" && repo.instruction.trim() ? repo.instruction : typeof parent.instruction === "string" ? parent.instruction : "",
			inheritGlobal: typeof repo.inheritGlobal === "boolean" ? repo.inheritGlobal : parent.inheritGlobal !== false,
			model,
			repositoryModel,
			modelConcurrency: modelLimits(data.global.modelConcurrency),
			retryCount: validRetryCount(data.global.retryCount) ? data.global.retryCount : DEFAULT_RETRY_COUNT,
			...workspaceSettings(directory === null ? void 0 : data.workspaces[directory])
		};
	}
	async save(root, patch, directory = root) {
		const allowed = [
			"globalInstruction",
			"repositoryInstruction",
			"inheritGlobal",
			"model",
			"repositoryModel",
			"autoHideNonGit",
			"showTokenDetails",
			"countdownColor",
			"floatingPosition",
			"includeSubrepositories",
			"subrepositorySelection",
			"ignoredSubrepositoryDirs",
			"modelConcurrency",
			"retryCount"
		];
		if (!plain(patch) || Object.keys(patch).some((key) => !allowed.includes(key))) throw new Error("Unknown commit setting");
		if (root === null && ("repositoryInstruction" in patch || "inheritGlobal" in patch || "repositoryModel" in patch)) throw new Error("Repository-specific settings require a Git repository");
		if (root !== null && (typeof root !== "string" || !root)) throw new Error("Invalid repository scope");
		const apply = async () => {
			const data = await this.read();
			const global = plain(data.global) ? data.global : {};
			const current = root !== null && plain(data.repositories[root]) ? data.repositories[root] : {};
			if ("globalInstruction" in patch) global.instruction = string(patch.globalInstruction, "globalInstruction");
			if ("autoHideNonGit" in patch) {
				if (typeof patch.autoHideNonGit !== "boolean") throw new Error("autoHideNonGit must be a boolean");
				global.autoHideNonGit = patch.autoHideNonGit;
			}
			if ("showTokenDetails" in patch) {
				if (typeof patch.showTokenDetails !== "boolean") throw new Error("showTokenDetails must be a boolean");
				global.showTokenDetails = patch.showTokenDetails;
			}
			if ("countdownColor" in patch) {
				if (typeof patch.countdownColor !== "string" || !/^#[0-9a-fA-F]{6}$/.test(patch.countdownColor)) throw new Error("countdownColor must be a #RRGGBB color");
				global.countdownColor = patch.countdownColor.toLowerCase();
			}
			if ("floatingPosition" in patch) {
				if (patch.floatingPosition !== null && !validFloatingPosition(patch.floatingPosition)) throw new Error("floatingPosition must be null or finite nonnegative right/top coordinates");
				global.floatingPosition = patch.floatingPosition === null ? null : {
					right: patch.floatingPosition.right,
					top: patch.floatingPosition.top
				};
			}
			if ("repositoryInstruction" in patch) current.instruction = string(patch.repositoryInstruction, "repositoryInstruction");
			if ("inheritGlobal" in patch) {
				if (typeof patch.inheritGlobal !== "boolean") throw new Error("inheritGlobal must be a boolean");
				current.inheritGlobal = patch.inheritGlobal;
			}
			if ("includeSubrepositories" in patch || "subrepositorySelection" in patch || "ignoredSubrepositoryDirs" in patch) {
				if (!directory) throw new Error("Subrepository settings require a workspace directory");
				const workspace = workspaceSettings(data.workspaces[directory]);
				if ("includeSubrepositories" in patch) {
					if (typeof patch.includeSubrepositories !== "boolean") throw new Error("includeSubrepositories must be a boolean");
					workspace.includeSubrepositories = patch.includeSubrepositories;
				}
				if ("subrepositorySelection" in patch) {
					if (!plain(patch.subrepositorySelection)) throw new Error("subrepositorySelection must be a workspace-relative path to boolean map");
					const excluded = new Set(workspace.excludedSubrepositoryPaths);
					for (const [path, selected] of Object.entries(patch.subrepositorySelection)) {
						if (!isSubrepositoryPath(path) || typeof selected !== "boolean") throw new Error("Each subrepository selection requires a workspace-relative path and a boolean");
						if (selected) excluded.delete(path);
						else excluded.add(path);
					}
					workspace.excludedSubrepositoryPaths = [...excluded].sort();
				}
				if ("ignoredSubrepositoryDirs" in patch) workspace.ignoredSubrepositoryDirs = ignoredDirectoryNames(patch.ignoredSubrepositoryDirs, true);
				const { ignoredSubrepositoryDirs, ...selection } = workspace;
				if (!(ignoredSubrepositoryDirs.length === DEFAULT_IGNORED_SUBREPOSITORY_DIRS.length && ignoredSubrepositoryDirs.every((name, i) => name === DEFAULT_IGNORED_SUBREPOSITORY_DIRS[i]))) data.workspaces[directory] = workspace;
				else if (selection.excludedSubrepositoryPaths.length) data.workspaces[directory] = selection;
				else data.workspaces[directory] = selection.includeSubrepositories;
			}
			if ("retryCount" in patch) {
				if (!validRetryCount(patch.retryCount)) throw new Error("retryCount must be a nonnegative safe integer");
				global.retryCount = patch.retryCount;
			}
			if ("modelConcurrency" in patch) global.modelConcurrency = {
				...modelLimits(global.modelConcurrency),
				...modelLimits(patch.modelConcurrency, true)
			};
			if ("model" in patch) global.model = checkedModel(patch.model, "model");
			if ("repositoryModel" in patch) current.model = checkedModel(patch.repositoryModel, "repositoryModel");
			data.global = global;
			if (root !== null) data.repositories[root] = current;
			await mkdir(dirname(this.path), { recursive: true });
			const tmp = `${this.path}.${randomUUID()}.tmp`;
			try {
				await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", {
					mode: 384,
					flag: "wx"
				});
				await rename(tmp, this.path);
			} finally {
				await rm(tmp, { force: true });
			}
			return this.get(root, { directory });
		};
		const next = this.writes.then(apply);
		this.writes = next.catch(() => {});
		return next;
	}
};
export { DEFAULT_COUNTDOWN_COLOR, InstructionStore };

//# sourceMappingURL=store.js.map