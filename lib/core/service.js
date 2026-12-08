import { CommitNotifier } from "./notice.js";
import { diagnosticReason } from "./diagnostics.js";
import { InstructionStore } from "./store.js";
import { UNBORN_HEAD, git, headSha, plannedMode, preparedSnapshot, readCommitResult, repoRoot, repoRootOrNull, untrackedWorktreeExclusions, visibleStatus, writePreparedCommit } from "./git.js";
import { realpath } from "node:fs/promises";
import { cleanMessage, generateMessage, reasoningSelection } from "./message.js";
import { DEFAULT_MODEL_CONCURRENCY, DEFAULT_RETRY_COUNT, modelConcurrencyKey } from "../protocol.js";
import { RepoWatcher } from "./watcher.js";
import { summarizeLlmCalls } from "./metrics.js";
import { mergeAndDeleteBranch, pushBranch } from "./actions.js";
import { nestedPathspecs, scanWorkspace } from "./workspace.js";
import { ModelConcurrency } from "./model-concurrency.js";
// src/core/service.ts
/** Shared, in-process Git commit service for browser actions and other DSH plugins. */
const failure = (error, scope = null) => ({
	success: false,
	status: "failure",
	scope,
	additions: 0,
	deletions: 0,
	message: "",
	hash: null,
	error: error instanceof Error ? error.message : String(error)
});
/** Requesting Session id for Session-keyed routes; absent when no Session asked for the commit. */
function sessionRoutingId(sessionId) {
	if (typeof sessionId !== "string") return void 0;
	const trimmed = sessionId.trim();
	return trimmed.length ? trimmed : void 0;
}
var GitCommitService = class {
	diagnostics;
	modelSlots = new ModelConcurrency();
	scans = /* @__PURE__ */ new Map();
	constructor(ctx, options = {}) {
		this.ctx = ctx;
		this.diagnostics = options.diagnostics;
		this.store = options.store ?? new InstructionStore();
		this.watcher = options.watcher ?? new RepoWatcher((cwd, stage, error) => this.report({
			operation: "watcher",
			stage,
			reason: "watch_failed",
			error,
			cwd
		}));
		this.callModel = options.callModel;
		this.generator = options.generator ?? generateMessage;
		this.notifier = options.notifier === void 0 ? new CommitNotifier(ctx) : options.notifier;
		this.inflight = /* @__PURE__ */ new Map();
		this.operationKinds = /* @__PURE__ */ new Map();
		this.commitStates = /* @__PURE__ */ new Map();
		this.commitSequence = 0;
	}
	/**
	* Effective working directory of one Session. DSH's workingDirectory service
	* carries committed changes, including a worktree entered through the chat UI
	* or the create_worktree tool; the Session header only records the original
	* project and stays the fallback for hosts without that service.
	*/
	sessionCwd(sessionId) {
		const session = this.ctx.get("sessions")?.get(sessionId);
		if (!session) return void 0;
		const effective = this.ctx.get("workingDirectory")?.get?.(session);
		if (typeof effective === "string" && effective.trim()) return effective;
		const header = session.header?.cwd;
		return typeof header === "string" && header.trim() ? header : void 0;
	}
	resolveCwd(request) {
		const cwd = request?.cwd ?? request?.repositoryPath ?? (typeof request?.sessionId === "string" ? this.sessionCwd(request.sessionId) : void 0);
		if (typeof cwd !== "string" || !cwd.trim()) throw new Error("Missing cwd, repositoryPath, or a session with a working directory");
		return cwd;
	}
	async settingsScope(request) {
		const cwd = request?.cwd ?? request?.repositoryPath ?? (typeof request?.sessionId === "string" ? this.sessionCwd(request.sessionId) : void 0);
		const directory = typeof cwd === "string" && cwd.trim() ? await realpath(cwd) : null;
		return {
			directory,
			root: await repoRootOrNull(directory)
		};
	}
	async report(event, request) {
		await this.diagnostics?.record({
			cwd: request?.cwd,
			sessionId: request?.sessionId,
			...event
		});
	}
	async observe(operation, request, task) {
		try {
			return await task();
		} catch (error) {
			await this.report({
				operation,
				stage: "host",
				reason: "request_failed",
				error
			}, request);
			throw error;
		}
	}
	workspaceScan(directory, ignoredDirs, fresh = false) {
		const ruleKey = JSON.stringify(ignoredDirs);
		const existing = this.scans.get(directory);
		if (existing?.ruleKey === ruleKey && (existing.readyAt === null || !fresh && Date.now() - existing.readyAt < 4e3)) return existing.value;
		const entry = {
			ruleKey,
			value: scanWorkspace(directory, ignoredDirs, (error, count) => this.report({
				operation: "workspaceRepositories",
				stage: "discovery",
				reason: "scan_failed",
				cwd: directory,
				error,
				count
			})),
			readyAt: null
		};
		this.scans.set(directory, entry);
		for (const [path, scan] of this.scans) if (path !== directory && scan.readyAt !== null && (this.scans.size > 16 || Date.now() - scan.readyAt >= 4e3)) this.scans.delete(path);
		entry.value.then(() => {
			entry.readyAt = Date.now();
		}, () => {
			if (this.scans.get(directory) === entry) this.scans.delete(directory);
		});
		return entry.value;
	}
	async workspaceRepositories(request) {
		return this.observe("workspaceRepositories", request, async () => {
			const directory = await realpath(this.resolveCwd(request));
			const [root, settings] = await Promise.all([repoRootOrNull(directory), this.store.get(null, { directory })]);
			const { includeSubrepositories, ignoredSubrepositoryDirs } = settings;
			const scan = includeSubrepositories || request.discover === true ? await this.workspaceScan(directory, ignoredSubrepositoryDirs) : null;
			const discovered = scan?.children ?? [];
			const excluded = new Set(settings.excludedSubrepositoryPaths);
			return {
				directory,
				root,
				includeSubrepositories,
				ignoredSubrepositoryDirs,
				children: request.discover === true ? discovered : discovered.filter((child) => !excluded.has(child.relativePath)),
				...scan?.error ? { scanError: scan.error } : {}
			};
		});
	}
	async operationScope(request, fresh = true) {
		const cwd = this.resolveCwd(request);
		if (request.workspaceCwd === void 0) return {
			root: await repoRoot(cwd),
			parentRoot: null,
			exclude: null
		};
		if (typeof request.workspaceCwd !== "string" || !request.workspaceCwd.trim()) throw new Error("Invalid including workspace directory");
		const [directory, target] = await Promise.all([realpath(request.workspaceCwd), realpath(cwd)]);
		const [primary, settings] = await Promise.all([repoRootOrNull(directory), this.store.get(null, { directory })]);
		if (!settings.includeSubrepositories) throw new Error("Subrepositories are not enabled for this workspace");
		const primaryDirectory = primary === null ? null : await realpath(primary);
		const scan = await this.workspaceScan(directory, settings.ignoredSubrepositoryDirs, fresh);
		if (target !== primaryDirectory) {
			const child = scan.children.find((entry) => entry.root === target);
			if (!child) throw new Error("Target is no longer a repository in this workspace");
			if (settings.excludedSubrepositoryPaths.includes(child.relativePath)) throw new Error("Subrepository is not selected for this workspace");
		}
		const root = await repoRoot(target);
		if (await realpath(root) !== target) throw new Error("Target is no longer an exact Git root");
		return {
			root,
			parentRoot: target === primaryDirectory ? null : primary,
			exclude: nestedPathspecs(target, scan.boundaries)
		};
	}
	async status(request = {}) {
		return this.observe("status", request, async () => {
			const read = async (root, exclude = []) => visibleStatus(root, exclude, (error, count) => this.report({
				operation: "status",
				stage: "untracked_stats",
				reason: "untracked_read_failed",
				cwd: root,
				error,
				count
			}, request));
			if (request.workspaceCwd !== void 0) {
				const { root, exclude } = await this.operationScope(request, false);
				return {
					isRepository: true,
					...await read(root, exclude ?? [])
				};
			}
			const root = await repoRootOrNull(this.resolveCwd(request));
			if (root === null) return {
				isRepository: false,
				root: null
			};
			return {
				isRepository: true,
				...await read(root)
			};
		});
	}
	async changeToken(request) {
		return this.observe("changeToken", request, async () => {
			const root = await repoRootOrNull(this.resolveCwd(request));
			return {
				token: root === null ? null : await this.watcher.token(root),
				commitState: root === null ? null : this.commitStates.get(root) ?? null
			};
		});
	}
	async settings(request) {
		return this.observe("settings", request, async () => {
			const { root, directory } = await this.settingsScope(request);
			return {
				...await this.store.get(root, { directory }),
				isRepository: root !== null,
				root
			};
		});
	}
	async saveSettings(request) {
		return this.observe("saveSettings", request, async () => {
			const { root, directory } = await this.settingsScope(request);
			for (const key of ["model", "repositoryModel"]) if (request?.patch?.[key]) await this.ctx.llm.resolveModelInfo(request.patch[key].provider, request.patch[key].model);
			const settings = await this.store.save(root, request?.patch, directory);
			if (request?.patch?.modelConcurrency) for (const key of Object.keys(request.patch.modelConcurrency)) this.modelSlots.setLimit(key, settings.modelConcurrency[key]);
			return {
				...settings,
				isRepository: root !== null,
				root
			};
		});
	}
	async models() {
		return this.observe("models", void 0, async () => {
			const providers = this.ctx.llm.listProviders();
			const models = [];
			for (const provider of providers) try {
				for (const model of await this.ctx.llm.listModels(provider.id)) models.push({
					provider: provider.id,
					providerName: provider.name,
					model: model.id,
					name: model.name
				});
			} catch (error) {
				await this.report({
					operation: "models",
					stage: "listing",
					reason: "provider_list_failed",
					provider: provider.id,
					error
				});
			}
			let defaultModel = null;
			try {
				const selection = this.ctx.get("agentDefaultModel")?.currentSelection();
				if (selection?.provider && selection?.model) defaultModel = {
					provider: selection.provider,
					model: selection.model
				};
			} catch (error) {
				await this.report({
					operation: "models",
					stage: "selection",
					reason: "default_selection_failed",
					error
				});
			}
			return {
				models,
				defaultModel
			};
		});
	}
	async chosenModel(settings) {
		const selected = settings.repositoryModel ?? settings.model ?? (await this.models()).defaultModel ?? (await this.models()).models[0];
		if (!selected) throw new Error("No configured DSH model is available");
		const provider = selected.provider, model = selected.model;
		const info = await this.ctx.llm.resolveModelInfo(provider, model);
		return {
			provider,
			model,
			reasoningEffort: reasoningSelection(info, "generate"),
			decisionReasoningEffort: reasoningSelection(info, "decide"),
			contextWindow: info?.context?.contextWindow
		};
	}
	async ask({ system, prompt, maxTokens, reasoningEffort, purpose, sessionId }, selection, signal, callRecords, onResponse) {
		const effectiveSelection = {
			...selection,
			reasoningEffort: reasoningEffort ?? selection.reasoningEffort
		};
		if (this.callModel) {
			const startedAt = performance.now();
			const response = await this.callModel({
				system,
				prompt,
				maxTokens,
				selection: effectiveSelection,
				signal,
				purpose,
				sessionId
			});
			const endedAt = performance.now();
			const annotation = response !== null && typeof response === "object" ? response : null;
			callRecords?.push({
				startedAt,
				endedAt,
				firstTokenAt: Number.isFinite(annotation?.firstTokenMs) ? startedAt + annotation.firstTokenMs : null,
				usage: annotation?.usage ?? null
			});
			const text = annotation?.text ?? response;
			onResponse?.({
				blocks: () => [{
					type: "text",
					text
				}],
				usage: annotation?.usage
			});
			return text;
		}
		const { createUserMessage, BlockAssembler } = await import("@deepseek-ai/dsh-llm");
		const messages = [createUserMessage({
			content: [{
				type: "text",
				text: prompt
			}],
			source: {
				kind: "plugin",
				plugin: "dsh-git-commit"
			}
		})];
		const assembler = new BlockAssembler();
		const output = onResponse ? [] : void 0;
		let finish;
		const startedAt = performance.now();
		let firstTokenAt = null;
		try {
			for await (const chunk of this.ctx.llm.stream({
				provider: effectiveSelection.provider,
				model: effectiveSelection.model,
				...effectiveSelection.reasoningEffort === void 0 ? {} : { reasoningEffort: effectiveSelection.reasoningEffort },
				messages,
				system,
				maxTokens,
				...signal ? { signal } : {},
				...purpose ? { purpose: `git-commit.${purpose}` } : {},
				...sessionId ? { sessionId } : {}
			})) {
				if (firstTokenAt === null && (chunk.type === "text-delta" || chunk.type === "reasoning-delta") && chunk.text.length > 0) firstTokenAt = performance.now();
				if (chunk.type === "finish") finish = chunk.reason;
				else if (chunk.type !== "usage") output?.push(chunk);
				assembler.push(chunk);
			}
		} finally {
			if (output && onResponse) onResponse({
				finish,
				usage: assembler.usage,
				blocks: () => {
					const capture = new BlockAssembler();
					try {
						for (const chunk of output) capture.push(chunk);
						return capture.blocks();
					} catch {
						return capture.interruptedBlocks();
					}
				}
			});
			callRecords?.push({
				startedAt,
				endedAt: performance.now(),
				firstTokenAt,
				usage: assembler.usage ?? null
			});
		}
		if (assembler.finish?.kind === "error" || assembler.finish?.kind === "aborted") throw new Error(assembler.finish.failure?.message ?? `LLM ${assembler.finish.kind}`);
		return assembler.blocks().filter((block) => block.type === "text").map((block) => block.text).join("");
	}
	async commit(request = {}) {
		let target;
		try {
			target = await this.operationScope(request);
		} catch (error) {
			await this.report({
				operation: "commit",
				stage: "admission",
				reason: "scope_rejected",
				error
			}, request);
			return failure(error);
		}
		const { root } = target;
		const current = this.inflight.get(root);
		if (current) {
			if (this.operationKinds.get(root) === "commit") return current;
			await this.report({
				operation: "commit",
				stage: "admission",
				reason: "operation_busy",
				cwd: root
			}, request);
			return failure("Another Git operation is in progress");
		}
		this.operationKinds.set(root, "commit");
		const id = ++this.commitSequence;
		this.commitStates.set(root, {
			id,
			working: true,
			result: null
		});
		const execute = Promise.resolve().then(() => this.commitOnce(target, request, id)).catch(async (error) => {
			await this.report({
				operation: "commit",
				stage: "execution",
				reason: "request_failed",
				error,
				cwd: root,
				commitId: id
			}, request);
			return failure(error);
		}).then((result) => {
			this.commitStates.set(root, {
				id,
				working: false,
				result
			});
			return result;
		}).finally(() => {
			if (this.inflight.get(root) === execute) {
				this.inflight.delete(root);
				this.operationKinds.delete(root);
			}
		});
		this.inflight.set(root, execute);
		return execute;
	}
	async followUp(kind, request, operation) {
		let root;
		try {
			root = (await this.operationScope(request)).root;
		} catch (error) {
			await this.report({
				operation: kind,
				stage: "admission",
				reason: "scope_rejected",
				error
			}, request);
			return failure(error);
		}
		const current = this.inflight.get(root);
		if (current) {
			if (this.operationKinds.get(root) === kind) return current;
			await this.report({
				operation: kind,
				stage: "admission",
				reason: "operation_busy",
				cwd: root
			}, request);
			return failure("Another Git operation is in progress");
		}
		this.operationKinds.set(root, kind);
		const execute = Promise.resolve().then(async () => {
			let result;
			let cause;
			try {
				result = await operation(root, (error) => {
					cause = error;
				});
			} catch (error) {
				await this.report({
					operation: kind,
					stage: "execution",
					reason: "git_failed",
					error,
					cwd: root
				}, request);
				return failure(error);
			}
			if (!result.success) await this.report({
				operation: kind,
				stage: result.stage ?? "execution",
				reason: diagnosticReason(result.error, "git_failed"),
				cwd: root,
				error: cause,
				merged: result.merged,
				deleted: result.deleted
			}, request);
			return result;
		}).finally(() => {
			if (this.inflight.get(root) === execute) {
				this.inflight.delete(root);
				this.operationKinds.delete(root);
			}
		});
		this.inflight.set(root, execute);
		return execute;
	}
	push(request = {}) {
		return this.followUp("push", request, pushBranch);
	}
	mergeAndDelete(request = {}) {
		return this.followUp("mergeAndDelete", request, mergeAndDeleteBranch);
	}
	async generateCommitMessage(snapshot, parentRoot, request, commitId, attempt) {
		const calls = [];
		const sessionId = sessionRoutingId(request.sessionId);
		const settings = await this.store.get(snapshot.root, { parentRoot });
		const selection = await this.chosenModel(settings);
		const recent = snapshot.head === UNBORN_HEAD ? "" : await git(snapshot.root, [
			"log",
			"-5",
			"--pretty=format:%s"
		]).catch(async (error) => {
			await this.report({
				operation: "commit",
				stage: "history",
				reason: "history_unavailable",
				error,
				cwd: snapshot.root,
				commitId,
				attempt
			}, request);
			return "";
		});
		const key = modelConcurrencyKey(selection);
		const limits = (await this.store.get(null)).modelConcurrency;
		let pending;
		const flush = async () => {
			if (pending?.reason) await this.report(pending, request);
			pending = void 0;
		};
		return {
			message: await this.modelSlots.run(key, limits[key] ?? DEFAULT_MODEL_CONCURRENCY, request.signal, async () => {
				try {
					return await this.generator(snapshot, settings, async (values) => {
						if (!this.diagnostics) return this.ask({
							...values,
							sessionId
						}, selection, request.signal, calls);
						await flush();
						const entry = {
							operation: "model",
							stage: values.purpose ?? "generate",
							reason: "",
							cwd: snapshot.root,
							commitId,
							attempt,
							provider: selection.provider,
							model: selection.model,
							maxTokens: values.maxTokens
						};
						pending = entry;
						const startedAt = performance.now();
						try {
							const text = await this.ask({
								...values,
								sessionId
							}, selection, request.signal, calls, (response) => {
								entry.response = response;
							});
							const finish = entry.response?.finish?.kind;
							if (finish === "max-tokens") entry.reason = "max_tokens";
							else if (finish === "tool-calls") entry.reason = "unexpected_tool_calls";
							else if (!finish && !this.callModel) entry.reason = "missing_finish";
							return text;
						} catch (error) {
							const finish = entry.response?.finish;
							entry.error = error;
							if (finish?.kind === "aborted" || request.signal?.aborted) entry.reason = "aborted";
							else entry.reason = diagnosticReason(finish?.kind === "error" ? finish.failure : error, "upstream_error");
							entry.response ??= { blocks: () => [] };
							throw error;
						} finally {
							entry.elapsedMs = Math.round(performance.now() - startedAt);
						}
					}, {
						history: recent.split("\n").filter(Boolean),
						decisionReasoningEffort: selection.decisionReasoningEffort,
						generationReasoningEffort: selection.reasoningEffort,
						contextWindow: selection.contextWindow,
						onResponseIssue: (reason) => {
							if (pending) pending.reason = reason;
						}
					});
				} finally {
					await flush();
				}
			}),
			calls
		};
	}
	async commitOnce({ root, parentRoot, exclude }, request, commitId) {
		const operationStartedAt = performance.now();
		const report = (stage, reason, error, attempt, willRetry) => this.report({
			operation: "commit",
			stage,
			reason,
			error,
			cwd: root,
			commitId,
			attempt,
			willRetry
		}, request);
		const retries = (await this.store.get(null).catch(async (error) => {
			await report("settings", "retry_policy_unavailable", error);
			return null;
		}))?.retryCount ?? DEFAULT_RETRY_COUNT;
		let scope = null;
		let originalHead;
		let originalTree;
		let stagingAttempted = false;
		let staged = false;
		let snapshot;
		let message;
		let calls = [];
		let committed = false;
		for (let attempt = 0;; attempt++) {
			let stage = "prepare";
			try {
				if (!committed) request.signal?.throwIfAborted();
				if ((attempt > 0 || exclude !== null) && await repoRoot(root) !== root) throw new Error("Target is no longer an exact Git root");
				originalHead ??= await headSha(root);
				scope ??= await plannedMode(root);
				if (scope === "all" && !staged) {
					if (stagingAttempted && (await headSha(root) !== originalHead || await plannedMode(root) !== "all")) throw new Error("HEAD or index changed after the staging attempt");
					const exclusions = exclude === null ? [] : Array.from(/* @__PURE__ */ new Set([...exclude, ...await untrackedWorktreeExclusions(root)]));
					request.signal?.throwIfAborted();
					stagingAttempted = true;
					stage = "stage";
					await git(root, [
						"add",
						"-A",
						"--",
						".",
						...exclusions
					], { timeout: 18e4 });
					staged = true;
					stage = "prepare";
				}
				snapshot ??= await preparedSnapshot(root, "staged", ({ head, tree }) => {
					if (head !== originalHead) throw new Error("HEAD moved while the commit was being prepared");
					if (originalTree !== void 0 && tree !== originalTree) throw new Error("Git index changed while the commit was being prepared");
					originalTree = tree;
				});
				if (!snapshot.paths.length) {
					const empty = failure("Nothing to commit", scope);
					if (request.batch === true) return {
						...empty,
						status: "skipped"
					};
					await report(stage, "nothing_to_commit", void 0, attempt + 1, false);
					return empty;
				}
				if (message === void 0) {
					stage = request.message !== void 0 ? "validate_message" : "generate_message";
					if (request.message !== void 0) message = cleanMessage(request.message);
					else ({message, calls} = await this.generateCommitMessage(snapshot, parentRoot, request, commitId, attempt + 1));
				}
				if (!committed) {
					stage = "write_commit";
					if (exclude !== null && await repoRoot(root) !== root) throw new Error("Target is no longer an exact Git root");
					await writePreparedCommit(snapshot, message, request.signal);
					committed = true;
				}
				stage = "readback";
				const result = await readCommitResult(snapshot, message, (error) => report(stage, "readback_fallback", error, attempt + 1));
				await this.notifier?.announce(request.sessionId, {
					hash: result.hash,
					message: result.message,
					cwd: root
				}).catch((error) => report("notice", "notice_failed", error, attempt + 1));
				return {
					...result,
					scope,
					...calls.length ? { llm: summarizeLlmCalls(calls) } : {},
					totalDurationMs: Math.max(0, performance.now() - operationStartedAt)
				};
			} catch (error) {
				const willRetry = attempt < retries && !request.signal?.aborted;
				await report(stage, request.signal?.aborted ? "aborted" : diagnosticReason(error, "attempt_failed"), error, attempt + 1, willRetry);
				if (!willRetry) return failure(error, scope);
			}
		}
	}
	close() {
		this.modelSlots.close();
		this.scans.clear();
		this.watcher.close();
	}
};
export { GitCommitService };

//# sourceMappingURL=service.js.map