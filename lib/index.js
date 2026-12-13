import { GitCommitService } from "./core/service.js";
import { CommitNotifier } from "./core/notice.js";
import { DiagnosticLog } from "./core/diagnostics.js";
import { InstructionStore } from "./core/store.js";
import { details } from "./core/errors.js";
import { dirname, join } from "node:path";
// src/index.ts
/**
* DSH Host plugin. Register a feature endpoint on Connection's already-authenticated
* /api transport, NOT a new webServer route. Connection's own host context does
* not inject webServer and ctx.connection.rpc.handle() can trigger Cordis's
* "cannot get property webServer without inject" on that shadow context.
*
* Browser/desktop clients use the public connection.rpc.call('/api', 'git-commit', ...)
* protocol. Other host plugins use the in-process ctx.gitCommit service.
*/
const name = "dsh-git-commit";
const inject = ["connection", "llm"];
const ROUTE = "/api/git-commit";
const ENDPOINT = "git-commit";
const COMMANDS = /* @__PURE__ */ new Set([
	"status",
	"changeToken",
	"settings",
	"workspaceRepositories",
	"saveSettings",
	"models",
	"commit",
	"push",
	"mergeAndDelete"
]);
const MAX_REQUEST_CHARS = 262144;
const HEADERS = {
	"cache-control": "no-store",
	"x-content-type-options": "nosniff"
};
function record(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function response(rpcId, result) {
	return Response.json({
		type: "server-response",
		rpcId,
		result
	}, { headers: HEADERS });
}
function failure(code, error) {
	return {
		ok: false,
		error: {
			code,
			message: error instanceof Error ? error.message : String(error),
			details: {}
		}
	};
}
/**
* The DSH Connection bridge has already authenticated the caller and enforces
* an owner principal for exact Fetch routes. We only validate application input
* and return the standard Connection RPC response envelope here.
*/
function createHandler(service) {
	return async function serve(request) {
		const reject = async (status, reason, message) => {
			await service.report({
				operation: "rpc",
				stage: "validation",
				reason,
				status
			});
			return new Response(message, {
				status,
				headers: HEADERS
			});
		};
		const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
		if (request.method !== "POST") return reject(405, "method_not_allowed", "Method not allowed");
		if (contentType !== "application/json") return reject(415, "json_required", "JSON required");
		let input;
		try {
			const text = await request.text();
			if (text.length > MAX_REQUEST_CHARS) return reject(413, "request_too_large", "Request too large");
			input = JSON.parse(text);
		} catch {
			return reject(400, "invalid_json", "Invalid JSON");
		}
		if (!record(input) || input.type !== "client-request" || input.method !== ENDPOINT || typeof input.rpcId !== "string" || input.rpcId.length === 0 || input.rpcId.length > 256 || !record(input.payload) || typeof input.payload.method !== "string") return reject(400, "invalid_envelope", "Invalid Connection request");
		const { method, payload } = input.payload;
		if (!COMMANDS.has(method)) {
			await service.report({
				operation: "rpc",
				stage: "validation",
				reason: "unknown_method"
			});
			return response(input.rpcId, failure("NOT_FOUND", "Unknown method"));
		}
		const args = record(payload) ? payload : {};
		try {
			const value = await service[method](method === "commit" ? {
				...args,
				signal: request.signal
			} : args);
			return response(input.rpcId, {
				ok: true,
				value
			});
		} catch (error) {
			return response(input.rpcId, failure("GIT_COMMIT_ERROR", error));
		}
	};
}
function apply(ctx, config) {
	const store = new InstructionStore();
	const diagnostics = new DiagnosticLog(join(dirname(store.path), "dsh-git-commit-errors.jsonl"), (error) => {
		const fsCode = details(error).code;
		ctx.logger?.warn?.("dsh-git-commit: could not persist diagnostics%s", typeof fsCode === "string" && /^E[A-Z0-9_]{1,40}$/.test(fsCode) ? " (" + fsCode + ")" : "");
	});
	const notifier = config?.notifyModel === false ? null : new CommitNotifier(ctx, { diagnostics });
	const service = new GitCommitService(ctx, {
		notifier,
		store,
		diagnostics
	});
	const release = ctx.reflect.provide("gitCommit", service);
	ctx.effect(() => async () => {
		service.close();
		try {
			await release();
		} finally {
			await diagnostics.drain();
		}
	}, "dsh-git-commit: service cleanup");
	if (notifier) {
		ctx.on("agent/created", async ({ agent }) => {
			await notifier.detachQueuedNotice(agent);
		});
		ctx.on("agent/pre-step", async ({ agent, signal }, next) => notifier.prepare(agent, await next(), signal));
		ctx.on("session/event", (session, event) => {
			notifier.delivered(session, event);
		});
	}
	ctx.effect(() => ctx.connection.fetch.register({
		path: ROUTE,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: createHandler(service)
	}), "dsh-git-commit: authenticated API route");
}
export { ROUTE, apply, createHandler, inject, name };

//# sourceMappingURL=index.js.map