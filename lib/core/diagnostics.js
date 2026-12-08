import { details } from "./errors.js";
import { dirname } from "node:path";
import { constants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename } from "node:fs/promises";
import { createRedactor } from "./message.js";
// src/core/diagnostics.ts
const identity = (value) => typeof value === "string" && value ? createHash("sha256").update(value).digest("hex").slice(0, 16) : void 0;
const code = (value) => typeof value === "number" && Number.isSafeInteger(value) ? value : typeof value === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : void 0;
const httpStatus = (value) => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : void 0;
const named = (value) => typeof value === "string" && /^[a-zA-Z0-9_./:@-]{1,200}$/.test(value) && !value.includes("://") ? value : void 0;
function diagnosticReason(error, otherwise) {
	const { code: kind, message } = details(error);
	if (kind === "INVALID_RESPONSE" || /\b(?:model produced an invalid response|invalid commit message)\b/i.test(message ?? "")) return "invalid_response";
	if (/Commit or stash all staged, unstaged and untracked changes before merging/.test(message ?? "")) return "dirty_worktree";
	if (/Finish the ongoing Git operation first/.test(message ?? "")) return "git_operation_in_progress";
	if (/origin\/HEAD is unavailable/.test(message ?? "")) return "default_branch_unavailable";
	if (/detached HEAD is not supported/.test(message ?? "")) return "detached_head";
	if (/non-fast-forward/.test(message ?? "")) return "non_fast_forward";
	if (error instanceof Error && error.name === "AbortError") return "aborted";
	return otherwise;
}
const MAX_SEGMENT_BYTES = 8388608;
/** Private, profile-local JSONL. One full diagnostic is never truncated to fit a segment. */
var DiagnosticLog = class {
	path;
	onWriteError;
	maxBytes;
	pending = Promise.resolve();
	runId = randomUUID();
	redactor;
	warned = false;
	constructor(path, onWriteError, maxBytes = MAX_SEGMENT_BYTES) {
		this.path = path;
		this.onWriteError = onWriteError;
		this.maxBytes = maxBytes;
	}
	record(event) {
		const time = (/* @__PURE__ */ new Date()).toISOString();
		const write = this.pending.then(async () => {
			const { error, cwd, sessionId, response, provider, model, ...fields } = event;
			const errorData = details(error);
			const finish = response?.finish;
			const failure = finish?.kind === "error" || finish?.kind === "aborted" ? finish.failure : void 0;
			let modelResponse;
			if (response) {
				const usage = response.usage;
				const facts = {
					finish: finish?.kind ?? null,
					code: code(failure?.code ?? errorData.code),
					status: httpStatus(failure?.status ?? error?.status),
					providerRequestId: named(failure?.requestId),
					usage: usage && Object.fromEntries(Object.entries(usage).filter(([, value]) => typeof value === "number" && Number.isFinite(value)))
				};
				try {
					const redact = await (this.redactor ??= createRedactor());
					const text = (value) => typeof value === "string" ? redact(value) : void 0;
					const blocks = response.blocks().map((block) => {
						switch (block.type) {
							case "text":
							case "reasoning": return {
								type: block.type,
								text: text(block.text)
							};
							case "tool-call": return {
								type: block.type,
								id: named(block.id),
								name: text(block.name),
								arguments: text(block.arguments)
							};
							default: return { type: block.type };
						}
					});
					modelResponse = {
						...facts,
						errorMessage: text(failure?.message ?? (error === void 0 ? void 0 : errorData.message)),
						blocks
					};
				} catch {
					this.redactor = void 0;
					modelResponse = {
						...facts,
						captureError: "safe_response_capture_failed"
					};
				}
			}
			const line = JSON.stringify({
				time,
				runId: this.runId,
				...fields,
				repositoryKey: identity(cwd),
				sessionKey: identity(sessionId),
				errorCode: code(errorData.code),
				provider: named(provider),
				model: named(model),
				modelResponse
			}) + "\n";
			await this.append(line);
			this.warned = false;
		});
		this.pending = write.catch((error) => {
			if (this.warned) return;
			this.warned = true;
			try {
				this.onWriteError(error);
			} catch {}
		});
		return this.pending;
	}
	drain() {
		return this.pending;
	}
	async append(line) {
		await mkdir(dirname(this.path), {
			recursive: true,
			mode: 448
		});
		const current = await lstat(this.path).catch((error) => {
			if (details(error).code !== "ENOENT") throw error;
		});
		if (current && !current.isFile()) throw new Error("Diagnostics path is not a regular file");
		if (current && current.size > 0 && current.size + Buffer.byteLength(line) > this.maxBytes) await rename(this.path, this.path + ".1");
		const file = await open(this.path, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 384);
		try {
			await file.chmod(384);
			await file.appendFile(line, "utf8");
		} finally {
			await file.close();
		}
	}
};
export { DiagnosticLog, diagnosticReason };

//# sourceMappingURL=diagnostics.js.map