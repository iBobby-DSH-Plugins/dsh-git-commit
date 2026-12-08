import type { ContentBlock, FinishReason, TokenUsage } from '@deepseek-ai/dsh-llm';
export interface ModelResponse {
    finish?: FinishReason;
    usage?: TokenUsage;
    blocks: () => ContentBlock[];
}
export interface DiagnosticEvent {
    operation: string;
    stage: string;
    reason: string;
    error?: unknown;
    cwd?: unknown;
    sessionId?: unknown;
    commitId?: number;
    attempt?: number;
    willRetry?: boolean;
    status?: number;
    count?: number;
    merged?: boolean;
    deleted?: boolean;
    provider?: string;
    model?: string;
    elapsedMs?: number;
    maxTokens?: number;
    response?: ModelResponse;
}
export declare function diagnosticReason(error: unknown, otherwise: string): string;
/** Private, profile-local JSONL. One full diagnostic is never truncated to fit a segment. */
export declare class DiagnosticLog {
    readonly path: string;
    private onWriteError;
    private maxBytes;
    private pending;
    private readonly runId;
    private redactor?;
    private warned;
    constructor(path: string, onWriteError: (error: unknown) => void, maxBytes?: number);
    record(event: DiagnosticEvent): Promise<void>;
    drain(): Promise<void>;
    private append;
}
//# sourceMappingURL=diagnostics.d.ts.map