import type { FSWatcher } from 'node:fs';
export declare class RepoWatcher {
    private onError?;
    repos: Map<string, {
        token: number;
        handles: FSWatcher[];
        timer: ReturnType<typeof setTimeout> | null;
        first: number;
    }>;
    seed: number;
    constructor(onError?: ((root: string, stage: string, error: unknown) => Promise<void>) | undefined);
    token(root: string): Promise<number>;
    close(): void;
}
//# sourceMappingURL=watcher.d.ts.map