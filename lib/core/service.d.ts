import type { HostContext } from '../host-contract.js';
import type { GitCommitRequest, GitCommitResult, GitActionResult, GitCommitApi, GitWorkspace } from '../protocol.js';
import type { ModelPrompt } from './message.js';
import type { CallRecord } from './metrics.js';
import type { ReasoningEffortId, TokenUsage } from '@deepseek-ai/dsh-llm';
type Selection = {
    provider: string;
    model: string;
    reasoningEffort?: ReasoningEffortId;
    decisionReasoningEffort?: ReasoningEffortId;
    contextWindow?: number;
};
type Request = GitCommitRequest & {
    patch?: Parameters<GitCommitApi['saveSettings']>[0]['patch'];
    discover?: boolean;
};
interface ServiceOptions {
    store?: InstructionStore;
    watcher?: RepoWatcher;
    callModel?: (options: ModelPrompt & {
        selection: Selection;
        signal?: AbortSignal;
    }) => Promise<string | {
        text: string;
        firstTokenMs?: number;
        usage?: TokenUsage;
    }>;
    generator?: typeof generateMessage;
    notifier?: CommitNotifier | null;
    diagnostics?: DiagnosticLog;
}
import { InstructionStore } from './store.js';
import { RepoWatcher } from './watcher.js';
import { generateMessage } from './message.js';
import { CommitNotifier } from './notice.js';
import { type DiagnosticEvent, type DiagnosticLog, type ModelResponse } from './diagnostics.js';
export declare class GitCommitService {
    ctx: HostContext;
    store: InstructionStore;
    watcher: RepoWatcher;
    callModel: ServiceOptions['callModel'];
    generator: typeof generateMessage;
    notifier: CommitNotifier | null;
    readonly diagnostics?: DiagnosticLog;
    inflight: Map<string, Promise<GitCommitResult | GitActionResult>>;
    operationKinds: Map<string, string>;
    commitStates: Map<string, {
        id: number;
        working: boolean;
        result: GitCommitResult | null;
    }>;
    commitSequence: number;
    private readonly modelSlots;
    private readonly scans;
    constructor(ctx: HostContext, options?: ServiceOptions);
    /**
     * Effective working directory of one Session. DSH's workingDirectory service
     * carries committed changes, including a worktree entered through the chat UI
     * or the create_worktree tool; the Session header only records the original
     * project and stays the fallback for hosts without that service.
     */
    private sessionCwd;
    resolveCwd(request?: Request): string;
    private settingsScope;
    report(event: DiagnosticEvent, request?: Request): Promise<void>;
    private observe;
    private workspaceScan;
    workspaceRepositories(request: Request): Promise<GitWorkspace>;
    private operationScope;
    status(request?: Request): Promise<{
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
        isRepository: boolean;
    } | {
        isRepository: boolean;
        root: null;
    }>;
    changeToken(request?: Request): Promise<{
        token: number | null;
        commitState: {
            id: number;
            working: boolean;
            result: GitCommitResult | null;
        } | null;
    }>;
    settings(request?: Request): Promise<{
        isRepository: boolean;
        root: string | null;
        model: {
            provider: string;
            model: string;
        } | null;
        globalInstruction: string;
        repositoryInstruction: string;
        inheritGlobal: boolean;
        repositoryModel: {
            provider: string;
            model: string;
        } | null;
        autoHideNonGit: boolean;
        showTokenDetails: boolean;
        countdownColor: string;
        floatingPosition: {
            right: number;
            top: number;
        } | null;
        includeSubrepositories: boolean;
        retryCount: number;
        modelConcurrency: Record<string, number>;
        excludedSubrepositoryPaths: string[];
        ignoredSubrepositoryDirs: string[];
    }>;
    saveSettings(request?: Request): Promise<{
        isRepository: boolean;
        root: string | null;
        model: {
            provider: string;
            model: string;
        } | null;
        globalInstruction: string;
        repositoryInstruction: string;
        inheritGlobal: boolean;
        repositoryModel: {
            provider: string;
            model: string;
        } | null;
        autoHideNonGit: boolean;
        showTokenDetails: boolean;
        countdownColor: string;
        floatingPosition: {
            right: number;
            top: number;
        } | null;
        includeSubrepositories: boolean;
        retryCount: number;
        modelConcurrency: Record<string, number>;
        excludedSubrepositoryPaths: string[];
        ignoredSubrepositoryDirs: string[];
    }>;
    models(): Promise<{
        models: {
            provider: string;
            providerName: string;
            model: string;
            name: string;
        }[];
        defaultModel: {
            provider: string;
            model: string;
        } | null;
    }>;
    chosenModel(settings: Awaited<ReturnType<InstructionStore['get']>>): Promise<{
        provider: string;
        model: string;
        reasoningEffort: any;
        decisionReasoningEffort: any;
        contextWindow: number | undefined;
    }>;
    ask({ system, prompt, maxTokens, reasoningEffort, purpose, sessionId, }: ModelPrompt, selection: Selection, signal?: AbortSignal, callRecords?: CallRecord[], onResponse?: (response: ModelResponse) => void): Promise<string>;
    commit(request?: Request): Promise<GitCommitResult | GitActionResult>;
    followUp(kind: string, request: Request, operation: (root: string, onFailure: (error: unknown) => void) => Promise<GitActionResult>): Promise<GitCommitResult | GitActionResult>;
    push(request?: Request): Promise<GitCommitResult | GitActionResult>;
    mergeAndDelete(request?: Request): Promise<GitCommitResult | GitActionResult>;
    private generateCommitMessage;
    private commitOnce;
    close(): void;
}
export {};
//# sourceMappingURL=service.d.ts.map