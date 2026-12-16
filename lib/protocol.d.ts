/** Public host-facing API for DSH plugins. */
export interface GitCommitRequest {
    /** Working directory inside the repository. Prefer an explicit cwd from another plugin. */
    cwd?: string;
    repositoryPath?: string;
    /** Requesting Session id; also forwarded as model routing metadata, so Session-keyed provider routes keep working.
     * Without cwd/repositoryPath, the Session's effective working directory is resolved (worktree-aware through DSH's
     * workingDirectory service, else its original project directory). */
    sessionId?: string;
    /** Optional caller-supplied message; skips AI generation but preserves scope/snapshot validation. */
    message?: string;
    signal?: AbortSignal;
    /** The including workspace's directory. The target cwd must be one of its enabled exact Git roots. */
    workspaceCwd?: string;
    /** For an explicit batch action; a clean target is returned as skipped. */
    batch?: boolean;
}
export interface GitModelSelection {
    provider: string;
    model: string;
}
export interface GitRepositoryEntry {
    root: string;
    relativePath: string;
    name: string;
}
/** A subrepository scan failure Git explained in a recognized way. */
export type GitScanErrorKind = 'unsafe_directory';
export interface GitWorkspace {
    directory: string;
    root: string | null;
    includeSubrepositories: boolean;
    /** Directory-name rules used by this inventory. */
    ignoredSubrepositoryDirs: string[];
    /** Selected children for the panel; all discovered children for a settings preview. */
    children: GitRepositoryEntry[];
    /** First directory Git could not confirm, as `path: reason`, with a count when more failed. */
    scanError?: string;
    /** Set when the first failure is a recognized Git refusal; `scanErrorPath` is that directory. */
    scanErrorKind?: GitScanErrorKind;
    scanErrorPath?: string;
}
export declare const DEFAULT_MODEL_CONCURRENCY = 4;
export declare const DEFAULT_RETRY_COUNT = 1;
export declare const DEFAULT_IGNORED_SUBREPOSITORY_DIRS: readonly [".agent-work", "node_modules", ".pnpm-store", ".venv", ".uv-cache", "__pycache__", ".svelte-kit", ".wrangler", ".cache", "target", ".build", "build", "dist", "out", "vendor", "git-worktree", "worktrees", ".worktrees"];
export declare function normalizeIgnoredDirectoryName(value: unknown): string | undefined;
export declare const modelConcurrencyKey: ({ provider, model }: GitModelSelection) => string;
/** Provider usage totals and local monotonic timings across at most two LLM calls. */
export interface GitCommitLlmMetrics {
    calls: number;
    /** Total input including uncached, cache-read, and cache-write tokens. Null if usage unavailable. */
    inputTokens: number | null;
    outputTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    reasoningTokens: number | null;
    /** Earliest content token across calls, relative to first request's start. */
    latencyMs: number | null;
    /** LLM phase elapsed wall-clock time. */
    durationMs: number;
    /** Total output tokens / sum of per-call decoding times. Null if data incomplete. */
    outputSpeedTps: number | null;
}
export interface GitCommitResult {
    success: boolean;
    status: 'success' | 'failure' | 'skipped';
    scope: 'staged' | 'all' | null;
    additions: number;
    deletions: number;
    message: string;
    /** Exactly the first seven characters of the resulting commit OID, or null upon failure. */
    hash: string | null;
    fullHash?: string;
    /** Present when an LLM was invoked; caller-supplied messages omit this. */
    llm?: GitCommitLlmMetrics;
    totalDurationMs?: number;
    error?: string;
}
export interface GitCommitSettings {
    globalInstruction: string;
    repositoryInstruction: string;
    inheritGlobal: boolean;
    /** Global preference, defaults to false; affects floating panel only. */
    autoHideNonGit: boolean;
    /** Global setting; defaults to false. */
    showTokenDetails: boolean;
    /** Progress bar color in #rrggbb form; defaults to orange (#f59e0b). */
    countdownColor: string;
    /** Null means default lower-right anchor. Otherwise saved top/right coordinates in CSS pixels. */
    floatingPosition: {
        right: number;
        top: number;
    } | null;
    /** Global model selection, null means use the DSH default. */
    model: {
        provider: string;
        model: string;
    } | null;
    /** Repository-only override; null means inherit the global model selection (fixed UI option value). */
    repositoryModel: {
        provider: string;
        model: string;
    } | null;
    /** Shared limits keyed by the provider/model pair. Missing entries default to 4. */
    modelConcurrency: Record<string, number>;
    /** Additional attempts on commit errors; 0 disables retries. */
    retryCount: number;
    /** Inclusion for the current workspace directory, not inherited. */
    includeSubrepositories: boolean;
    /** Unchecked workspace-relative paths; missing paths are selected by default. */
    excludedSubrepositoryPaths: string[];
    /** Literal directory names pruned at any depth in the current workspace. */
    ignoredSubrepositoryDirs: string[];
    /** True for a Git working tree; false for global-only settings in ordinary directories. */
    isRepository: boolean;
    /** Canonical Git root, or null outside a repository. */
    root: string | null;
}
export interface GitActionResult {
    success: boolean;
    status: 'success' | 'failure';
    error?: string;
    message?: string;
    branch?: string;
    /** Successful push where every reported remote ref was already current. */
    upToDate?: boolean;
    source?: string | null;
    target?: string | null;
    stage?: 'preflight' | 'switch' | 'merge' | 'delete' | 'done';
    merged?: boolean;
    deleted?: boolean;
}
export interface GitCommitApi {
    /** Normal push; a new branch establishes origin/<same-name> as upstream. Never force pushes. */
    push(request: GitCommitRequest): Promise<GitActionResult>;
    /** Switch to the local origin/HEAD default, merge, then safely delete the local source. */
    mergeAndDelete(request: GitCommitRequest): Promise<GitActionResult>;
    commit(request: GitCommitRequest): Promise<GitCommitResult>;
    status(request: GitCommitRequest): Promise<{
        isRepository: false;
        root: null;
    } | {
        isRepository: true;
        root: string;
        repo: string;
        branch: string;
        head: string;
        defaultBranch: string | null;
        canMergeAndDelete: boolean;
        /** Absent on Hosts running the previous plugin bundle. */
        hasChanges?: boolean;
        additions: number;
        deletions: number;
        binary: number;
        untracked: number;
        unknownUntrackedLines: number;
        stagedFiles: number;
    }>;
    changeToken(request: GitCommitRequest): Promise<{
        token: number | null;
        commitState: {
            id: number;
            working: boolean;
            result: GitCommitResult | null;
        } | null;
    }>;
    /** Report the selected group; discover=true previews all children even when inclusion is disabled. */
    workspaceRepositories(request: GitCommitRequest & {
        discover?: boolean;
    }): Promise<GitWorkspace>;
    settings(request?: GitCommitRequest): Promise<GitCommitSettings>;
    saveSettings(request: GitCommitRequest & {
        patch: Partial<Pick<GitCommitSettings, 'globalInstruction' | 'repositoryInstruction' | 'inheritGlobal' | 'model' | 'repositoryModel' | 'autoHideNonGit' | 'showTokenDetails' | 'countdownColor' | 'floatingPosition' | 'includeSubrepositories' | 'retryCount'>> & {
            modelConcurrency?: Record<string, number>;
            /** Changed workspace-relative paths only; true selects a child, false excludes it. */
            subrepositorySelection?: Record<string, boolean>;
            /** Replace the workspace's ignored directory names, or null to restore defaults. */
            ignoredSubrepositoryDirs?: string[] | null;
        };
    }): Promise<GitCommitSettings>;
    models(): Promise<{
        models: Array<{
            provider: string;
            providerName: string;
            model: string;
            name: string;
        }>;
        defaultModel: {
            provider: string;
            model: string;
        } | null;
    }>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        gitCommit: GitCommitApi;
    }
}
declare module '@deepseek-ai/dsh-llm' {
    interface LlmRequestPurposeMap {
        'git-commit.classify': {};
        'git-commit.generate': {};
    }
    interface MessageSourceMap {
        plugin: {
            kind: 'plugin';
            plugin: string;
        };
        /** Commit notice injected into the requesting Session's inbox; never user speech. */
        'git-commit': {
            kind: 'git-commit';
            form: 'notice';
            summary: string;
        };
    }
}
//# sourceMappingURL=protocol.d.ts.map