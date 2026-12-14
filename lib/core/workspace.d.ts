import type { GitRepositoryEntry, GitScanErrorKind } from '../protocol.js';
export declare function childPath(directory: string, target: string): string | null;
export interface WorkspaceScan {
    children: GitRepositoryEntry[];
    /** Non-selectable worktrees and pruned directories that grouped staging must not cross. */
    boundaries: string[];
    error?: string;
    /** Recognized cause and path of `error`, so clients can show a localized hint. */
    errorKind?: GitScanErrorKind;
    errorPath?: string;
}
/** A directory walk anchored at the real cwd. Git confirms each .git candidate. */
export declare function scanWorkspace(directory: string, ignoredDirs: readonly string[], onError?: (firstError: unknown, count: number) => Promise<void>): Promise<WorkspaceScan>;
export declare function nestedPathspecs(root: string, boundaries: string[]): string[];
//# sourceMappingURL=workspace.d.ts.map