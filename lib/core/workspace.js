import { basename, isAbsolute, join, relative, sep } from "node:path";
import { git, gitFailure, repoRoot, worktreeExclusionPathspecs } from "./git.js";
import { readdir, realpath } from "node:fs/promises";
// src/core/workspace.ts
function childPath(directory, target) {
	const path = relative(directory, target);
	return path && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path) ? path.split(sep).join("/") : null;
}
/** A directory walk anchored at the real cwd. Git confirms each .git candidate. */
async function scanWorkspace(directory, ignoredDirs, onError) {
	const ignored = new Set(ignoredDirs);
	const children = [];
	const boundaries = [];
	const pending = [directory];
	let firstError;
	let firstKind;
	let firstPath;
	let firstCause;
	let failures = 0;
	const fail = (path, error) => {
		if (failures++ !== 0) return;
		const failure = gitFailure(error);
		firstCause = error;
		firstKind = failure.kind;
		firstPath = childPath(directory, path) ?? ".";
		firstError = firstPath + ": " + failure.reason;
	};
	while (pending.length) {
		const path = pending.pop();
		try {
			const entries = await readdir(path, { withFileTypes: true });
			const marker = path !== directory && entries.find((entry) => entry.name === ".git");
			if (marker) {
				boundaries.push(path);
				if (!(marker.isFile() || marker.isDirectory())) continue;
				const root = await realpath(await repoRoot(path));
				if (root !== path) continue;
				const [gitDir, commonDir, superproject] = await Promise.all([
					git(path, ["rev-parse", "--absolute-git-dir"]),
					git(path, [
						"rev-parse",
						"--path-format=absolute",
						"--git-common-dir"
					]),
					git(path, ["rev-parse", "--show-superproject-working-tree"])
				]);
				if (gitDir !== commonDir || superproject.trim()) continue;
				children.push({
					root,
					name: basename(root),
					relativePath: childPath(directory, root)
				});
			}
			for (const entry of entries) {
				if (entry.name === ".git" || !entry.isDirectory()) continue;
				const child = join(path, entry.name);
				if (ignored.has(entry.name)) boundaries.push(child);
				else pending.push(child);
			}
		} catch (error) {
			fail(path, error);
		}
	}
	if (failures) await onError?.(firstCause, failures);
	children.sort((a, b) => a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0);
	return {
		children,
		boundaries,
		...firstError === void 0 ? {} : {
			error: failures > 1 ? firstError + " (+" + (failures - 1) + ")" : firstError,
			...firstKind ? {
				errorKind: firstKind,
				errorPath: firstPath
			} : {}
		}
	};
}
function nestedPathspecs(root, boundaries) {
	const paths = new Set(boundaries.map((target) => childPath(root, target)));
	paths.delete(null);
	return Array.from(paths).flatMap((path) => {
		if (!path) return [];
		for (let index = path.indexOf("/"); index !== -1; index = path.indexOf("/", index + 1)) if (paths.has(path.slice(0, index))) return [];
		return worktreeExclusionPathspecs(path);
	});
}
export { childPath, nestedPathspecs, scanWorkspace };

//# sourceMappingURL=workspace.js.map