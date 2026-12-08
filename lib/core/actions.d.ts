import type { GitActionResult } from '../protocol.js';
export declare function pushBranch(root: string, onFailure?: (error: unknown) => void): Promise<GitActionResult>;
export declare function mergeAndDeleteBranch(root: string, onFailure?: (error: unknown) => void): Promise<GitActionResult>;
//# sourceMappingURL=actions.d.ts.map