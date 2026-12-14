declare const EMPTY = "UNBORN";
export declare function git(cwd: string, args: string[], options?: {
    env?: NodeJS.ProcessEnv;
    maxBuffer?: number;
    timeout?: number;
}): Promise<string>;
export declare function repoRoot(cwd: unknown): Promise<string>;
/** Return null for an existing directory outside a Git working tree. Other errors are real failures. */
export declare function repoRootOrNull(cwd: unknown): Promise<string | null>;
/** Summarize a Git failure for the panel. execFile's first message line hides Git's own explanation in stderr. */
export declare function gitFailure(error: unknown): {
    reason: string;
    kind?: 'unsafe_directory';
};
export declare function headSha(root: string): Promise<string>;
export declare function branchName(root: string): Promise<string>;
export declare function parseNumstat(raw: string): {
    additions: number;
    deletions: number;
    binary: number;
};
export declare function defaultBranch(root: string): Promise<string | null>;
export declare function visibleStatus(cwd: string, exclude?: string[], onReadFailure?: (error: unknown, count: number) => Promise<void>): Promise<{
    root: string;
    repo: string;
    branch: string;
    head: string;
    defaultBranch: string | null;
    canMergeAndDelete: boolean;
    hasChanges: boolean;
    additions: number;
    deletions: number;
    binary: number;
    untracked: number;
    unknownUntrackedLines: number;
    stagedFiles: number;
}>;
/** The existing real index is never modified by building a preview. */
export declare function preparedSnapshot(root: string, mode: 'all' | 'staged', checkSelection?: (selection: {
    head: string;
    tree: string;
}) => void): Promise<{
    mode: "staged" | "all";
    additions: number;
    deletions: number;
    binary: number;
    root: string;
    head: string;
    tree: string;
    paths: string[];
    diff: string;
    clipped: boolean;
}>;
/** Exclude the exact repository entry (e.g. a gitlink) and all its descendants. */
export declare function worktreeExclusionPathspecs(path: string): string[];
/** Git reports untracked embedded worktrees as directory entries (a trailing slash). */
export declare function untrackedWorktreeExclusions(root: string): Promise<string[]>;
export declare function plannedMode(root: string): Promise<"staged" | "all">;
/** Apply the already selected tree, without doing any fallible result readback. */
export declare function writePreparedCommit(snapshot: GitSnapshot, message: string, signal?: AbortSignal): Promise<void>;
/** Read back a Git commit that has already succeeded; safe to repeat without mutating Git. */
export declare function readCommitResult(snapshot: GitSnapshot, message: string, onFallback?: (error: unknown) => Promise<void>): Promise<{
    success: boolean;
    status: "success";
    scope: "staged" | "all";
    additions: number;
    deletions: number;
    message: string;
    hash: string;
    fullHash: string;
}>;
export declare function commitPrepared(snapshot: GitSnapshot, message: string): Promise<{
    success: boolean;
    status: "success";
    scope: "staged" | "all";
    additions: number;
    deletions: number;
    message: string;
    hash: string;
    fullHash: string;
}>;
export { EMPTY as UNBORN_HEAD };
export type GitSnapshot = Awaited<ReturnType<typeof preparedSnapshot>>;
//# sourceMappingURL=git.d.ts.map