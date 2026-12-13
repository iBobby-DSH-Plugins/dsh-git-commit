import { dirname, join } from "node:path";
import { git } from "./git.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
// src/core/notice.ts
/** Source kind of the injected context; also the Chat row's producer label. */
const NOTICE_KIND = "git-commit";
/** A pending notice older than this is dropped rather than replayed. */
const NOTICE_MAX_AGE_MS = 6048e5;
/** Upper bound on remembered Sessions so an abandoned replay cannot grow the file. */
const NOTICE_LIMIT = 100;
/** Bound on the collapsed Chat row's one-line account. */
const SUMMARY_MAX_CHARS = 120;
const SUBJECT_MAX_CHARS = 200;
const HOME = () => process.env.DSH_HOME || join(homedir(), ".dsh");
/** Pending commit notices keyed by Session, kept beside the settings file. */
const noticePath = () => join(HOME(), "dsh-git-commit-notices.json");
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const bound = (value, limit) => value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
/** First line of the commit message, which is what a notice can afford to show. */
function subjectOf(message) {
	const [first = ""] = String(message ?? "").split("\n");
	return bound(first.trim(), SUBJECT_MAX_CHARS);
}
/**
* Build the model-facing text and the collapsed Chat summary for one commit.
* @param {{hash: string, message: string}} commit - The resulting commit.
* @returns {{text: string, summary: string}} Model content plus its one-line account.
*/
function noticeContent({ hash, message }) {
	const subject = subjectOf(message) || "(no subject)";
	return {
		text: `Git commit ${hash} was created in this repository: "${subject}"\nThose working-tree changes are now committed. Do not commit the same changes again, and do not amend or reset this commit unless the user asks.`,
		summary: bound(`Committed ${hash} · ${subject}`, SUMMARY_MAX_CHARS)
	};
}
/** One durable pending notice; `messageId` matches the next delivery attempt. */
const readEntry = (value) => {
	if (!plain(value)) return null;
	const { messageId, hash, text, summary, cwd, at } = value;
	if (typeof messageId !== "string" || !messageId) return null;
	if (typeof hash !== "string" || !hash) return null;
	if (typeof text !== "string" || !text) return null;
	if (typeof summary !== "string" || !summary) return null;
	if (typeof at !== "number" || !Number.isFinite(at)) return null;
	return {
		messageId,
		hash,
		text,
		summary,
		cwd: typeof cwd === "string" && cwd ? cwd : null,
		at
	};
};
/**
* Atomic JSON store of undelivered commit notices.
*
* Mutations are serialized through one promise chain so a delivery that lands
* between a record and its disk write cannot resurrect a cleared entry. Reads
* through {@link PendingNoticeStore.peek} are synchronous because the delivery
* feed is a fire-and-forget emit.
*/
var PendingNoticeStore = class {
	constructor(path = noticePath(), { now = () => Date.now() } = {}) {
		this.path = path;
		this.now = now;
		this.entries = /* @__PURE__ */ new Map();
		this.loading = null;
		this.writes = Promise.resolve();
	}
	/** Load once; a missing or unreadable file is treated as empty. */
	ready() {
		this.loading ??= this.load();
		return this.loading;
	}
	async load() {
		let data;
		try {
			data = JSON.parse(await readFile(this.path, "utf8"));
		} catch {
			return;
		}
		const sessions = plain(data) && data.version === 1 && plain(data.sessions) ? data.sessions : {};
		for (const [sessionId, raw] of Object.entries(sessions)) {
			const entry = readEntry(raw);
			if (entry !== null && this.now() - entry.at < 6048e5) this.entries.set(sessionId, entry);
		}
		this.prune();
	}
	/** Synchronous lookup used by the delivery feed, which cannot await. */
	peek(sessionId) {
		return this.entries.get(sessionId);
	}
	/** Record (or replace) the Session's pending notice, then persist it. */
	put(sessionId, entry) {
		return this.enqueue(() => {
			this.entries.set(sessionId, entry);
			this.prune();
			return this.flush();
		});
	}
	/** Attach a delivery ID only if the checked commit is still pending. */
	reserve(sessionId, expected, messageId, signal) {
		return this.enqueue(async () => {
			if (signal.aborted || this.peek(sessionId) !== expected) return false;
			this.entries.set(sessionId, {
				...expected,
				messageId
			});
			await this.flush();
			return true;
		});
	}
	/** Forget the Session's pending notice. */
	clear(sessionId) {
		return this.enqueue(() => this.entries.delete(sessionId) ? this.flush() : false);
	}
	/** Forget the notice only while it still refers to `messageId`. */
	clearIf(sessionId, messageId) {
		return this.enqueue(() => {
			const entry = this.entries.get(sessionId);
			if (entry === void 0 || entry.messageId !== messageId) return false;
			this.entries.delete(sessionId);
			return this.flush().then(() => true);
		});
	}
	/** Drop expired entries and cap the file at {@link NOTICE_LIMIT} Sessions. */
	prune() {
		const now = this.now();
		for (const [sessionId, entry] of this.entries) if (now - entry.at >= 6048e5) this.entries.delete(sessionId);
		if (this.entries.size <= 100) return;
		const oldestFirst = [...this.entries].sort((left, right) => left[1].at - right[1].at);
		for (const [sessionId] of oldestFirst.slice(0, this.entries.size - 100)) this.entries.delete(sessionId);
	}
	enqueue(task) {
		const run = this.writes.then(async () => {
			await this.ready();
			return task();
		});
		this.writes = run.then(() => void 0, () => void 0);
		return run;
	}
	async flush() {
		const sessions = Object.fromEntries(this.entries);
		await mkdir(dirname(this.path), { recursive: true });
		const tmp = `${this.path}.${randomUUID()}.tmp`;
		try {
			await writeFile(tmp, `${JSON.stringify({
				version: 1,
				sessions
			}, null, 2)}\n`, {
				mode: 384,
				flag: "wx"
			});
			await rename(tmp, this.path);
		} finally {
			await rm(tmp, { force: true });
		}
	}
};
/** Whether the repository still points at the notice's commit. */
async function headMatches(cwd, hash) {
	if (typeof cwd !== "string" || !cwd) return false;
	try {
		return (await git(cwd, [
			"rev-parse",
			"--verify",
			"HEAD"
		], { timeout: 5e3 })).trim().startsWith(hash);
	} catch {
		return false;
	}
}
async function createNoticeMessage({ text, summary }) {
	const { createUserMessage } = await import("@deepseek-ai/dsh-llm");
	return createUserMessage({
		content: [{
			type: "text",
			text
		}],
		source: {
			kind: NOTICE_KIND,
			form: "notice",
			summary
		}
	});
}
/** Keep advisory context out of the task queues inspected by Desktop on quit. */
var CommitNotifier = class {
	diagnostics;
	constructor(ctx, options = {}) {
		this.ctx = ctx;
		this.diagnostics = options.diagnostics;
		this.store = options.store ?? new PendingNoticeStore();
		this.headMatches = options.headMatches ?? headMatches;
		this.createMessage = options.createMessage ?? createNoticeMessage;
		this.now = options.now ?? (() => Date.now());
	}
	warn(action, error) {
		if (this.diagnostics) return this.diagnostics.record({
			operation: "notice",
			stage: action,
			reason: "notice_failed",
			error
		});
		try {
			this.ctx.logger?.warn?.(`dsh-git-commit: could not ${action} the commit notice`);
		} catch {}
	}
	/**
	* Announce a successful commit to the Session that requested it.
	* @param {string | undefined} sessionId - Requesting Session; no Session means no inbox.
	* @param {{hash: string, message: string, cwd?: string}} commit - The resulting commit.
	*/
	async announce(sessionId, commit) {
		if (typeof sessionId !== "string" || !sessionId || typeof commit.hash !== "string" || !commit.hash) return;
		try {
			await this.store.put(sessionId, {
				messageId: randomUUID(),
				hash: commit.hash,
				...noticeContent(commit),
				cwd: commit.cwd || null,
				at: this.now()
			});
		} catch (error) {
			this.warn("deliver", error);
		}
	}
	/** A crash can leave an earlier version's notice in the restored inbox. */
	async detachQueuedNotice(agent) {
		try {
			await this.store.ready();
			const entry = this.store.peek(agent.session.id);
			if (!entry) return;
			const queued = agent.inbox.nextStep.find((message) => message.id === entry.messageId && message.source.kind === "git-commit");
			if (queued) agent.inbox.remove(queued.id);
		} catch (error) {
			this.warn("detach", error);
		}
	}
	/** Only enrich work already admitted by DSH. Never create a step or wake an Agent. */
	async prepare(agent, decision, signal) {
		if (decision.kind !== "enter" || !decision.messages.length || signal.aborted) return decision;
		const sessionId = agent.session.id;
		try {
			await this.store.ready();
			const entry = this.store.peek(sessionId);
			if (!entry || decision.messages.some((message) => message.id === entry.messageId)) return decision;
			if (this.now() - entry.at >= 6048e5 || !await this.headMatches(entry.cwd, entry.hash)) {
				await this.store.clearIf(sessionId, entry.messageId);
				return decision;
			}
			const message = await this.createMessage(entry);
			if (await this.store.reserve(sessionId, entry, message.id, signal) && !signal.aborted) return {
				...decision,
				messages: [message, ...decision.messages]
			};
		} catch (error) {
			this.warn("prepare", error);
		}
		return decision;
	}
	/**
	* Retire the notice once the model has actually been given it.
	*
	* The `user/message` append — not the inbox claim — is the delivery proof: a
	* claimed batch can still be rejected or cancelled before it enters a request.
	* @param {{id: string}} session - Session that committed the event.
	* @param {{type: string, data?: {id?: string}}} event - One appended Session event.
	* @returns {Promise<boolean>} Whether a pending record was cleared.
	*/
	delivered(session, event) {
		if (event?.type !== "user/message") return Promise.resolve(false);
		return this.retire(session?.id, event.data?.id);
	}
	/** Forget the record only while it still refers to `messageId`. */
	retire(sessionId, messageId) {
		if (typeof sessionId !== "string" || !sessionId) return Promise.resolve(false);
		if (typeof messageId !== "string" || !messageId) return Promise.resolve(false);
		const entry = this.store.peek(sessionId);
		if (entry === void 0 || entry.messageId !== messageId) return Promise.resolve(false);
		const clearing = this.store.clearIf(sessionId, messageId);
		clearing.catch((error) => this.warn("clear", error));
		return clearing;
	}
};
export { CommitNotifier, NOTICE_KIND, NOTICE_LIMIT, NOTICE_MAX_AGE_MS, PendingNoticeStore, noticeContent, noticePath };

//# sourceMappingURL=notice.js.map