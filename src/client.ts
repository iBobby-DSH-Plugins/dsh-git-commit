import type {
  GitCommitApi,
  GitCommitRequest,
  GitCommitResult,
  GitCommitSettings,
  GitActionResult,
  GitCommitLlmMetrics,
  GitWorkspace,
  GitRepositoryEntry,
} from './protocol.js'
import {
  DEFAULT_IGNORED_SUBREPOSITORY_DIRS, DEFAULT_MODEL_CONCURRENCY, DEFAULT_RETRY_COUNT,
  modelConcurrencyKey, normalizeIgnoredDirectoryName,
} from './protocol.js'
type Stop = () => void
type TextError = string | { key: string; reason?: string }
type Translator = (key: string, params?: object) => string
type Position = { right: number; top: number | null; bottom?: number }
type RepoStatus = Awaited<ReturnType<GitCommitApi['status']>>
type WorkspaceSelection = Pick<GitCommitSettings, 'includeSubrepositories' | 'excludedSubrepositoryPaths' | 'ignoredSubrepositoryDirs'>
type WorkspaceUpdate = { cwd: string } & ({ selection: WorkspaceSelection; rescan: boolean } | { preview: GitWorkspace })

const sameDirectoryNames = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((name, i) => name === b[i])

function sameWorkspace(a: GitWorkspace, b: GitWorkspace, compareInclusion = true) {
  return a.directory === b.directory && a.root === b.root && a.scanError === b.scanError &&
    a.scanErrorKind === b.scanErrorKind && a.scanErrorPath === b.scanErrorPath &&
    (!compareInclusion || a.includeSubrepositories === b.includeSubrepositories) &&
    sameDirectoryNames(a.ignoredSubrepositoryDirs, b.ignoredSubrepositoryDirs) &&
    a.children.length === b.children.length && a.children.every((child, i) => {
      const other = b.children[i]
      return child.root === other.root && child.relativePath === other.relativePath && child.name === other.name
    })
}

function repositoryHasChanges(status: RepoStatus | null | undefined) {
  if (!status?.isRepository) return false
  // A refreshed Client can still be connected to a Host running the previous bundle.
  return status.hasChanges ?? !!(status.additions || status.deletions || status.stagedFiles || status.untracked || status.binary)
}

function sameStatus(a: RepoStatus, b: RepoStatus) {
  return Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && Reflect.get(b, key) === value) &&
    Object.keys(a).length === Object.keys(b).length
}
type ModelSelection = { provider: string; model: string }
type Catalog = Awaited<ReturnType<GitCommitApi['models']>>
type TimerState = {
  id: number
  paused: boolean
  remainingMs: number
  expiresAt: number
}
type ActionFeedback = Partial<GitActionResult> & {
  success: boolean
} & TimerState
type CommitFeedback = TimerState & {
  hash: string | null
  additions: number
  deletions: number
  subject: string
  llm: GitCommitLlmMetrics | null
}
interface ClientContext {
  locale: {
    bind(ns: string): Translator
    subscribe(fn: Stop): Stop
    getSnapshot(): unknown
    register(ns: string, dictionaries: object): Stop
  }
  connection: {
    rpc: {
      call(
        channel: string,
        endpoint: string,
        request: object,
        signal?: AbortSignal,
      ): Promise<{
        ok: boolean
        value: unknown
        error?: string | { message: string }
      }>
    }
  }
  sidebarRight: {
    mounted: { subscribe(fn: Stop): Stop; getSnapshot(): string | undefined }
    openTab(kind: string): unknown
  }
  sidebarRightTabs: { register(spec: object): Stop }
  slots: {
    inject(name: string, fn: () => unknown): unknown
    register(spec: object, component: React.ComponentType<never>): Stop
  }
  effect(fn: () => unknown, label: string): unknown
}
function errorMessage(error: unknown): string {
  return error !== null && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : String(error)
}

import * as React from 'react'
const h = React.createElement
const TAB_ID = 'dsh-git-commit/settings'
const TAB_KIND = 'gitCommitSettings'
const CHANNEL = '/api'
const ENDPOINT = 'git-commit'
const LOCALE_NS = 'dshGitCommit'
// DSH maps Simplified Chinese to 'zh'; unprovided locales fall back to 'en'.
const translations = {
  zh: {
    gitCommit: 'Git 提交',
    settingsTitle: 'Git 提交设置',
    settingsScope: 'Git 提交设置范围',
    notRepository: '当前目录不是 Git 仓库',
    statusUnavailable: 'Git 状态不可用',
    statusRefreshFailed: '未能刷新 Git 状态：{reason}',
    collapse: '折叠 Git 提交浮窗',
    committing: '正在提交更改',
    committingTitle: '正在提交更改…',
    stagedOnly: '仅提交已暂存的更改',
    stageAll: '暂存并提交所有更改',
    commitSettings: '提交设置',
    commitAll: '提交所有',
    includeSubrepositories: '包含子仓库',
    ignoreSubpaths: '忽略子路径',
    ignoreSubpathsHint: '扫描时跳过任意层级同名目录。不扫描、也不自动暂存这些目录中的内容。',
    ignoreSubpathsEmpty: '没有忽略的目录。',
    ignoredDirectoryName: '目录名（如 .agent-work）',
    invalidIgnoredDirectoryName: '请输入目录名，不要输入路径。',
    addIgnoredDirectory: '添加',
    removeIgnoredDirectory: '移除 {name}',
    resetIgnoredDirectories: '恢复默认',
    subrepositories: '子仓库相对路径',
    noSubrepositories: '没有发现子仓库',
    scanFailed: '未能完整扫描子仓库：{reason}',
    scanUnsafeDirectory: '子仓库 {reason} 的目录所有者与当前用户不同，Git 拒绝访问（需加入 safe.directory）',
    modelConcurrency: '并发数',
    retryCount: '重试次数',
    invalidRetryCount: '请输入大于或等于 0 的整数',
    invalidConcurrency: '请输入大于或等于 1 的整数',
    operationBusy: '另一个 Git 操作正在进行',
    completed: '提交完成',
    committed: '已提交 {hash}',
    countdown: '提交提示倒计时',
    push: '推送提交',
    pushing: '正在推送…',
    pushed: '推送成功',
    pushFailed: '推送失败：{reason}',
    pushUpToDate: '已是最新，无需推送',
    pushCountdown: '推送提示倒计时',
    mergeAndDelete: '合并并删除分支',
    merging: '正在合并并删除…',
    mergedAndDeleted: '已将 {source} 合并到 {target} 并删除本地分支',
    mergeFailed: '合并并删除失败：{reason}',
    mergeCountdown: '合并提示倒计时',
    repository: '仓库',
    global: '全局',
    model: '模型',
    repositoryModel: '仓库模型',
    globalModel: '全局模型',
    inheritGlobal: '继承全局设置 ({model})',
    inheritInstruction: '继承全局指令',
    repositoryInstruction: '仓库提交指令',
    repositoryPlaceholder: '当前仓库专属的提交约定',
    dshDefault: 'DSH 默认',
    dshDefaultNamed: 'DSH 默认 ({model})',
    globalInstruction: '全局提交指令',
    globalPlaceholder: '适用于所有仓库的提交约定',
    autoHide: '在非 Git 项目中自动隐藏浮窗',
    showTokens: '显示 Token 详情',
    countdownColor: '倒计时颜色',
    resetPosition: '恢复浮窗默认位置',
    loading: '正在加载…',
    notConfigured: '未配置',
    saveFailed: '保存设置失败：{reason}',
    positionFailed: '保存浮窗位置失败：{reason}',
    commitFailed: '提交失败：{reason}',
    requestFailed: '请求失败',
  },
  en: {
    gitCommit: 'Git commit',
    settingsTitle: 'Git commit settings',
    settingsScope: 'Git commit settings scope',
    notRepository: 'Not a git repository',
    statusUnavailable: 'Git status unavailable',
    statusRefreshFailed: 'Could not refresh Git status: {reason}',
    collapse: 'Collapse Git commit',
    committing: 'Committing changes',
    committingTitle: 'Committing changes…',
    stagedOnly: 'Commit staged changes only',
    stageAll: 'Stage and commit all changes',
    commitSettings: 'Commit settings',
    commitAll: 'Commit all repositories',
    includeSubrepositories: 'Include subrepositories',
    ignoreSubpaths: 'Ignore subpaths',
    ignoreSubpathsHint: 'Skip exact directory names at any depth. Skipped directories are neither scanned nor automatically staged in this group.',
    ignoreSubpathsEmpty: 'No ignored directories.',
    ignoredDirectoryName: 'Directory name (e.g. .agent-work)',
    invalidIgnoredDirectoryName: 'Enter a directory name, not a path.',
    addIgnoredDirectory: 'Add',
    removeIgnoredDirectory: 'Remove {name}',
    resetIgnoredDirectories: 'Restore defaults',
    subrepositories: 'Relative subrepository paths',
    noSubrepositories: 'No subrepositories found',
    scanFailed: 'Could not complete the subrepository scan: {reason}',
    scanUnsafeDirectory: 'Subrepository {reason} is owned by a different account, so Git refused it (add it to safe.directory)',
    modelConcurrency: 'Concurrency',
    retryCount: 'Retry count',
    invalidRetryCount: 'Enter a whole number of at least 0',
    invalidConcurrency: 'Enter a whole number of at least 1',
    operationBusy: 'Another Git operation is in progress',
    completed: 'Commit completed',
    committed: 'Committed {hash}',
    countdown: 'Commit notification countdown',
    push: 'Push commits',
    pushing: 'Pushing…',
    pushed: 'Push succeeded',
    pushFailed: 'Push failed: {reason}',
    pushUpToDate: 'Already up to date',
    pushCountdown: 'Push notification countdown',
    mergeAndDelete: 'Merge and delete branch',
    merging: 'Merging and deleting…',
    mergedAndDeleted:
      'Merged {source} into {target} and deleted the local branch',
    mergeFailed: 'Merge and delete failed: {reason}',
    mergeCountdown: 'Merge notification countdown',
    repository: 'Repository',
    global: 'Global',
    model: 'Model',
    repositoryModel: 'Repository model',
    globalModel: 'Global model',
    inheritGlobal: 'Inherit Global ({model})',
    inheritInstruction: 'Inherit global instruction',
    repositoryInstruction: 'Repository commit instruction',
    repositoryPlaceholder: 'Repository-specific commit conventions',
    dshDefault: 'DSH default',
    dshDefaultNamed: 'DSH default ({model})',
    globalInstruction: 'Global commit instruction',
    globalPlaceholder: 'Shared conventions for every repository',
    autoHide: 'Automatically hide floating window in non-git projects',
    showTokens: 'Show token details',
    countdownColor: 'Countdown color',
    resetPosition: 'Reset floating window position',
    loading: 'Loading…',
    notConfigured: 'Not configured',
    saveFailed: 'Failed to save settings: {reason}',
    positionFailed: 'Failed to save floating window position: {reason}',
    commitFailed: 'Commit failed: {reason}',
    requestFailed: 'Request failed',
  },
}
const CSS = `
      .dgc-root{position:absolute;z-index:24;pointer-events:none;color:var(--dsw-alias-label-primary);font-size:12px}
      .dgc-card{pointer-events:auto;width:max-content;min-width:102px;max-width:none;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;box-shadow:0 8px 26px #0004;padding:10px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px}
      .dgc-line{display:flex;align-items:center;gap:8px;min-width:0}.dgc-branch{font-weight:600;font-family:ui-monospace,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;max-width:128px}
      .dgc-card:not(.dgc-card-collapsed){cursor:grab;touch-action:none}
      .dgc-card:not(.dgc-card-collapsed):active{cursor:grabbing}
      .dgc-card [data-dgc-panel-text]{cursor:text;user-select:text}
      .dgc-numbers{font:600 13px ui-monospace,Menlo,monospace;display:flex;align-items:baseline;gap:15px;white-space:nowrap;width:max-content;max-width:100%;min-width:0;overflow:hidden}.dgc-add{color:var(--dsw-alias-state-success-primary)}.dgc-del{color:var(--dsw-alias-state-error-primary)}
      .dgc-button{font:inherit;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:6px 9px;cursor:pointer;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
      .dgc-button:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
      .dgc-button:disabled{opacity:.55;cursor:default}
      .dgc-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dgc-loading-icon{width:19px;height:19px;display:block;animation:dgc-spin 0.9s linear infinite}
      @keyframes dgc-spin{to{transform:rotate(360deg)}}
      .dgc-primary{background:var(--dsw-alias-brand-primary);color:white;border-color:transparent;flex:1;font-weight:600}
      .dgc-actions{gap:8px;justify-content:flex-start}
      .dgc-icon-button{display:inline-flex;align-items:center;justify-content:center;height:36px;min-width:44px;padding:0;line-height:1}
      .dgc-icon-button svg{width:19px;height:19px;display:block;flex-shrink:0}
      .dgc-actions .dgc-primary,.dgc-actions .dgc-secondary{width:36px;height:36px;min-width:36px;flex:0 0 36px;padding:0}
      .dgc-actions .dgc-merge-delete{width:56px;min-width:56px;flex:0 0 56px;gap:3px}
      /* Keep vertical touch scrolling for the scrollable repository list. */
      .dgc-card.dgc-card-multi{max-height:min(75vh, calc(100dvh - 12px));overflow:auto;touch-action:pan-y}
      .dgc-repository,.dgc-repository-row,.dgc-repository-list,.dgc-batch-bar{display:flex;flex-direction:column;gap:8px;min-width:0}
      .dgc-repository-list[hidden],.dgc-repository-list:empty{display:none}
      .dgc-repository-name{font-weight:600;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dgc-repository-divider{width:100%;border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:0}
      .dgc-icon-button.dgc-batch{flex:none;padding:0 8px;gap:6px}
      .dgc-path-list{margin:0;padding-inline-start:18px;list-style:none}
      .dgc-feedback-divider{width:100%;border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:0 0 8px}
      .dgc-action-feedback>.dgc-result-subject,.dgc-action-feedback>.dgc-notice{max-width:320px;overflow-wrap:anywhere}
      .dgc-action-feedback>.dgc-notice{white-space:pre-wrap}
      .dgc-fold{display:inline-flex;align-items:center;justify-content:center;margin-left:auto;width:24px;height:24px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:6px;cursor:pointer;flex-shrink:0;padding:0}
      .dgc-fold:hover{background:rgba(128,136,150,.15);color:var(--dsw-alias-label-primary)}
      .dgc-fold svg{width:16px;height:16px}
      .dgc-fold:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dgc-card-collapsed{width:44px;height:44px;min-width:44px;max-width:44px;padding:0;gap:0}
      .dgc-collapsed-trigger{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;border:0;background:transparent;color:var(--dsw-alias-label-primary);cursor:grab;touch-action:none;user-select:none;border-radius:11px}
      .dgc-collapsed-trigger:hover{background:rgba(128,136,150,.14)}.dgc-collapsed-trigger:active{cursor:grabbing}
      .dgc-collapsed-trigger svg{width:22px;height:22px}
      .dgc-collapsed-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-4px}
      .dgc-card-no-repo{width:max-content;min-width:0;max-width:216px;padding:10px 12px}
      .dgc-no-repo{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;color:var(--dsw-alias-label-primary)}
      .dgc-git-cross{position:absolute;top:5px;right:5px;width:14px;height:14px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:var(--dsw-alias-bg-layer-1);color:#ef4444;pointer-events:none}
      .dgc-git-cross svg{width:12px;height:12px;stroke-width:2.8}
      /* DSH expresses the resolved theme on body, not [data-theme] or the OS media query. */
      body[data-ds-dark-theme] .dgc-card{background:#2b3038;border-color:#48505b;box-shadow:0 12px 32px rgba(0,0,0,.48),0 2px 8px rgba(0,0,0,.23)}
      body[data-ds-dark-theme] .dgc-card .dgc-repository-divider{border-top-color:#596271}
      body[data-ds-dark-theme] .dgc-root{color:#f4f6f9}
      body[data-ds-dark-theme] .dgc-primary{background:#101216;color:#f5f7fa;border-color:#414852}
      body[data-ds-dark-theme] .dgc-primary:hover:not(:disabled){background:#191d24;border-color:#66707e}
      body[data-ds-dark-theme] .dgc-secondary{background:#383e47;color:#f3f5f8;border-color:#4c5560}
      body[data-ds-dark-theme] .dgc-secondary:hover:not(:disabled){background:#454c56;border-color:#758090}
      body[data-ds-dark-theme] .dgc-icon-button:focus-visible{outline-color:#a7b4cc}
      body[data-ds-dark-theme] .dgc-no-repo{color:#f4f6f9}
      .dgc-notice{font-size:11px;line-height:1.45;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}.dgc-error{color:var(--dsw-alias-state-error-primary)}
      .dgc-settings{padding:16px;height:100%;box-sizing:border-box;overflow:auto;display:flex;flex-direction:column;gap:13px;color:var(--dsw-alias-label-primary)}.dgc-settings h3{font-size:15px;margin:0 0 4px}
      .dgc-field{display:flex;flex-direction:column;gap:6px;font-size:12px}.dgc-field textarea,.dgc-field select, .dgc-field input[type=number],.dgc-field input[type=text]{width:100%;box-sizing:border-box;min-height:34px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:7px;color:var(--dsw-alias-label-primary);padding:8px;font:inherit}.dgc-field textarea{min-height:92px;resize:vertical}
      .dgc-check{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px}.dgc-check input{accent-color:var(--dsw-alias-brand-primary)}.dgc-subtle{color:var(--dsw-alias-label-secondary);font-size:11px;overflow-wrap:anywhere}
      .dgc-ignore-editor{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0}
      .dgc-ignore-body{align-self:stretch;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px}
      .dgc-ignore-chips,.dgc-ignore-add{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .dgc-ignore-chip{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%;padding:2px 5px 2px 8px;border-radius:12px;background:var(--dsw-alias-bg-layer-1);font-size:11px}
      .dgc-ignore-add input[type=text]{flex:1 1 140px;width:0;min-width:0}
      .dgc-ignore-button{min-height:28px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
      .dgc-ignore-button:disabled{opacity:.5;cursor:default}
      .dgc-ignore-button:hover:not(:disabled),.dgc-ignore-button[aria-expanded=true]{background:var(--dsw-alias-bg-layer-2)}
      .dgc-ignore-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
      .dgc-ignore-chip .dgc-ignore-button{min-height:20px;padding:0 5px;border-color:transparent;background:transparent}
      .dgc-settings-divider{width:100%;border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:2px 0}
      .dgc-repo-path{display:block;font:11px ui-monospace,Menlo,monospace;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;word-break:break-all}
      .dgc-save-error{color:var(--dsw-alias-state-error-primary)}
      .dgc-tabs{display:flex;gap:4px;padding:3px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
      .dgc-tab{flex:1;min-width:0;padding:8px 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;line-height:1.25;font-family:inherit;cursor:pointer}
      .dgc-tab[aria-selected="true"]{background:var(--dsw-alias-bg-overlay);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary)}
      .dgc-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
      .dgc-tab-panel{display:flex;flex-direction:column;gap:13px;min-width:0}
      body[data-ds-dark-theme] .dgc-tab[aria-selected="true"]{background:#383e47;border-color:#596271;color:#f3f5f8}
      .dgc-plugin-config{width:100%;max-width:100%;box-sizing:border-box;padding:8px 0 14px;display:flex;flex-direction:column;gap:10px}
      .dgc-reset-position{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:34px;width:max-content;max-width:100%;padding:7px 14px;font:inherit;cursor:pointer;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
      .dgc-reset-position:hover{background:var(--dsw-alias-bg-layer-2)}
      .dgc-reset-position:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dgc-countdown-color{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12px}
      .dgc-countdown-color input{width:42px;height:30px;padding:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-base);cursor:pointer}
      .dgc-countdown-color input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dgc-feedback{display:flex;flex-direction:column;gap:4px;min-width:0;box-sizing:border-box}
      .dgc-result-head{font:600 10.5px/1.4 ui-monospace,Menlo,monospace;letter-spacing:-.15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dgc-result-subject{font:12px/1.4 var(--dsh-font-family-text,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dgc-result-subject-wrap{white-space:normal;overflow:visible;text-overflow:clip}
      .dgc-result-metrics{font:10.5px/1.5 ui-monospace,Menlo,monospace;white-space:nowrap;width:max-content;max-width:none;overflow:visible;text-overflow:clip}
      .dgc-countdown-track{width:100%;height:3px;overflow:hidden;border-radius:99px;background:rgba(128,136,150,.18);margin-top:3px}
      .dgc-countdown-fill{width:100%;height:100%;background-color:#f59e0b;transform-origin:left center;animation:dgc-countdown 10s linear forwards}
      @keyframes dgc-countdown{from{transform:scaleX(1)}to{transform:scaleX(0)}}
    `
/** All icons inherit theme text color, with accessible text on their buttons. */
function actionIcon(kind: string) {
  const props = {
    width: 19,
    height: 19,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: 'false',
  }
  if (kind === 'loading')
    return h(
      'svg',
      { ...props, className: 'dgc-loading-icon' },
      h('path', { d: 'M12 3a9 9 0 1 1-9 9' }),
    )
  if (kind === 'commit')
    return h(
      'svg',
      props,
      h('path', { d: 'M2.5 12h5' }),
      h('circle', { cx: 12, cy: 12, r: 4.5 }),
      h('path', { d: 'M16.5 12h5' }),
    )
  if (kind === 'push')
    return h(
      'svg',
      props,
      h('path', { d: 'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5' }),
    )
  if (kind === 'merge')
    return h(
      'svg',
      props,
      h('circle', { cx: 6, cy: 4, r: 2 }),
      h('circle', { cx: 6, cy: 20, r: 2 }),
      h('circle', { cx: 18, cy: 4, r: 2 }),
      h('path', { d: 'M6 6v12M18 6c0 7-12 3-12 10' }),
    )
  if (kind === 'delete')
    return h(
      'svg',
      props,
      h('path', { d: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7' }),
    )
  if (kind === 'settings')
    return h(
      'svg',
      props,
      h('path', {
        d: 'M9.8 3h4.4l.5 2.05 1.33.55 1.82-1.09 3.11 3.11-1.09 1.82.55 1.33 2.05.5v4.4l-2.05.5-.55 1.33 1.09 1.82-3.11 3.11-1.82-1.09-1.33.55-.5 2.05H9.8l-.5-2.05-1.33-.55-1.82 1.09-3.11-3.11 1.09-1.82-.55-1.33-2.05-.5v-4.4l2.05-.5.55-1.33-1.09-1.82 3.11-3.11 1.82 1.09 1.33-.55.5-2.05Z',
      }),
      h('circle', { cx: 12, cy: 13.5, r: 3 }),
    )
  if (kind === 'collapse')
    return h('svg', props, h('path', { d: 'M6 10l6 6 6-6' }))
  if (kind === 'cross')
    return h('svg', props, h('path', { d: 'M5 5l14 14M19 5L5 19' }))
  return h(
    'svg',
    props,
    h('circle', { cx: 6, cy: 4, r: 2 }),
    h('path', { d: 'M6 6v8a5 5 0 0 0 5 5h7' }),
    h('circle', { cx: 18, cy: 19, r: 2 }),
  )
}

/** Merge changed settings only; serialize requests so older saves cannot overwrite newer edits. */
function createAutoSaver(
  send: (patch: Record<string, unknown>) => Promise<unknown>,
  onError: (error: TextError) => void,
) {
  let pending: Record<string, unknown> = {}
  let timer: ReturnType<typeof setTimeout> | null = null
  let active: Promise<void> | null = null
  const merge = (earlier: Record<string, unknown>, later: Record<string, unknown>) => {
    const merged = { ...earlier, ...later }
    for (const key of ['modelConcurrency', 'subrepositorySelection']) {
      if (earlier[key] && later[key]) merged[key] = { ...Object(earlier[key]), ...Object(later[key]) }
    }
    return merged
  }
  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (active) return active
    active = (async () => {
      while (Object.keys(pending).length) {
        const patch = pending
        pending = {}
        try {
          await send(patch)
          onError('')
        } catch (error) {
          // Keep unsaved edits, preserving newer values on conflicting fields.
          pending = merge(patch, pending)
          onError({ key: 'saveFailed', reason: errorMessage(error) })
          break
        }
      }
    })().finally(() => {
      active = null
    })
    return active
  }
  const update = (key: string, value: unknown, immediate = false) => {
    pending = merge(pending, { [key]: value })
    if (timer !== null) clearTimeout(timer)
    if (immediate) {
      void flush()
    } else
      timer = setTimeout(() => {
        timer = null
        void flush()
      }, 400)
  }
  return {
    update,
    flush,
    close: () => {
      void flush()
    },
  }
}
const colorOrDefault = (value: unknown) =>
  typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value.toLowerCase()
    : '#f59e0b'
const countText = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value).toLocaleString('en-US')
    : '—'
const secondsText = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? (value / 1000).toFixed(2)
    : '—'
const speedText = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value.toFixed(1)
    : '—'
function tokenLine(llm: GitCommitLlmMetrics | null) {
  return `↓ ${countText(llm?.inputTokens)} ↑ ${countText(llm?.outputTokens)} | ${secondsText(llm?.latencyMs)}s · ${speedText(llm?.outputSpeedTps)}t/s`
}
const workspace = {
  cwd: '',
  listeners: new Set<Stop>(),
  getSnapshot() {
    return workspace.cwd
  },
  subscribe(fn: Stop) {
    workspace.listeners.add(fn)
    return () => workspace.listeners.delete(fn)
  },
  set(cwd: string) {
    if (cwd !== workspace.cwd) {
      workspace.cwd = cwd
      workspace.listeners.forEach((fn) => fn())
    }
  },
}
// The setting is Host-owned, but the two Client panels share its current value.
const visibility = {
  value: {
    hide: false,
    showTokenDetails: false,
    countdownColor: '#f59e0b',
    ready: false,
  },
  version: 0,
  listeners: new Set<Stop>(),
  getSnapshot() {
    return visibility.value
  },
  subscribe(fn: Stop) {
    visibility.listeners.add(fn)
    return () => visibility.listeners.delete(fn)
  },
  /** Partial global setting patch, synchronized immediately between both Client surfaces. */
  set(patch: Partial<GitCommitSettings>) {
    const current = visibility.value
    const next = {
      hide: Object.hasOwn(patch, 'autoHideNonGit')
        ? patch.autoHideNonGit === true
        : current.hide,
      showTokenDetails: Object.hasOwn(patch, 'showTokenDetails')
        ? patch.showTokenDetails === true
        : current.showTokenDetails,
      countdownColor: Object.hasOwn(patch, 'countdownColor')
        ? colorOrDefault(patch.countdownColor)
        : current.countdownColor,
      ready: true,
    }
    if (
      !current.ready ||
      current.hide !== next.hide ||
      current.showTokenDetails !== next.showTokenDetails ||
      current.countdownColor !== next.countdownColor
    ) {
      visibility.value = next
      visibility.version++
      for (const fn of visibility.listeners) fn()
    }
  },
}
/** The default is lower-right anchored. Explicit moves are top/right anchored. */
const DEFAULT_POSITION: Position = Object.freeze({
  right: 24,
  bottom: 98,
  top: null,
})
const POSITION_MARGIN = 6
const isUsablePosition = (
  pos: unknown,
): pos is { right: number; top: number } =>
  pos !== null &&
  typeof pos === 'object' &&
  'right' in pos &&
  'top' in pos &&
  typeof pos.right === 'number' &&
  typeof pos.top === 'number' &&
  Number.isFinite(pos.right) &&
  pos.right >= 0 &&
  Number.isFinite(pos.top) &&
  pos.top >= 0
const samePosition = (a: Position, b: Position) =>
  a.right === b.right && a.top === b.top
/**
 * Shared between settings and overlay; one global saved position per Desktop profile.
 * A late settings response must never undo a local drag or reset.
 */
const floatingPosition = {
  value: DEFAULT_POSITION,
  loaded: false,
  localEdit: false,
  listeners: new Set<Stop>(),
  saveQueue: Promise.resolve() as Promise<unknown>,
  subscribe(fn: Stop) {
    floatingPosition.listeners.add(fn)
    return () => floatingPosition.listeners.delete(fn)
  },
  getSnapshot() {
    return floatingPosition.value
  },
  set(next: Position) {
    floatingPosition.localEdit = true
    if (!samePosition(floatingPosition.value, next)) {
      floatingPosition.value = next
      for (const fn of floatingPosition.listeners) fn()
    }
  },
  hydrate(saved: unknown) {
    if (floatingPosition.loaded) return
    floatingPosition.loaded = true
    if (floatingPosition.localEdit) return
    const next = isUsablePosition(saved)
      ? { right: saved.right, top: saved.top }
      : DEFAULT_POSITION
    if (!samePosition(floatingPosition.value, next)) {
      floatingPosition.value = next
      for (const fn of floatingPosition.listeners) fn()
    }
  },
}
const bounded = (number: number, min: number, max: number) =>
  Math.max(min, Math.min(Math.max(min, max), number))
/** Clamp to the visible intersection of the overlay's positioning container and viewport.
 * Use measured actual panel dimensions rather than arbitrary pixel limits.
 */
function inBounds(position: Position, root: HTMLElement | null) {
  if (
    !root ||
    !Number.isFinite(root.offsetWidth) ||
    !Number.isFinite(root.offsetHeight)
  )
    return position
  const parent = root.offsetParent ?? root.parentElement
  const width = parent?.clientWidth ?? window.innerWidth
  const height = parent?.clientHeight ?? window.innerHeight
  if (!(width > 0 && height > 0)) return position
  const rect = parent?.getBoundingClientRect?.() ?? { left: 0, top: 0 }
  const viewW = Number.isFinite(window.innerWidth) ? window.innerWidth : width
  const viewH = Number.isFinite(window.innerHeight)
    ? window.innerHeight
    : height
  const visibleLeft = Math.max(0, -rect.left)
  const visibleRight = Math.min(width, viewW - rect.left)
  const visibleTop = Math.max(0, -rect.top)
  const visibleBottom = Math.min(height, viewH - rect.top)
  if (visibleRight <= visibleLeft || visibleBottom <= visibleTop)
    return position
  const left = bounded(
    width - position.right - root.offsetWidth,
    visibleLeft + POSITION_MARGIN,
    visibleRight - root.offsetWidth - POSITION_MARGIN,
  )
  const top = bounded(
    position.top == null ? root.offsetTop : position.top,
    visibleTop + POSITION_MARGIN,
    visibleBottom - root.offsetHeight - POSITION_MARGIN,
  )
  const right = width - left - root.offsetWidth
  if (
    position.top == null &&
    Math.abs(right - position.right) < 0.5 &&
    Math.abs(top - root.offsetTop) < 0.5
  )
    return position
  return { right, top }
}
function failureText(
  result: { error?: string | { message: string } },
  t: Translator,
) {
  return (
    (typeof result.error === 'object' ? result.error.message : result.error) ??
    t('requestFailed')
  )
}
function apply(ctx: ClientContext) {
  const t = ctx.locale.bind(LOCALE_NS)
  const subscribeLocale = (listener: Stop) => ctx.locale.subscribe(listener)
  const localeSnapshot = () => ctx.locale.getSnapshot()
  const errorText = (value: TextError) =>
    typeof value === 'object' ? t(value.key, { reason: value.reason }) : value
  // A descriptor, not translated text, so a language change re-renders it.
  const scanMessage = (workspace: GitWorkspace): TextError =>
    workspace.scanErrorKind === 'unsafe_directory' && workspace.scanErrorPath
      ? { key: 'scanUnsafeDirectory', reason: workspace.scanErrorPath }
      : workspace.scanError ? { key: 'scanFailed', reason: workspace.scanError } : ''
  ctx.effect(
    () => ctx.locale.register(LOCALE_NS, translations),
    'dsh-git-commit: locales',
  )
  const rpc = async <K extends keyof GitCommitApi>(
    method: K,
    payload: object = {},
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<GitCommitApi[K]>>> => {
    let result
    try {
      result = await ctx.connection.rpc.call(CHANNEL, ENDPOINT, { method, payload }, signal)
    } catch (error) {
      if (!signal?.aborted) {
        // If Connection rejects before returning a Host envelope, the Host may
        // be unreachable. Keep only safe metadata in this browser's storage.
        const message = error instanceof Error ? error.message : ''
        const status = /^transport failure for .*: HTTP ([45]\d\d)$/.exec(message)?.[1]
        const reason = status ? 'http_error' : /invalid server-response|rpcId mismatch/i.test(message)
          ? 'invalid_rpc_response' : 'transport_failed'
        try {
          const key = 'dsh-git-commit:transport-errors'
          const stored = window.localStorage.getItem(key)
          let previous: unknown
          try { previous = stored === null ? [] : JSON.parse(stored) } catch { previous = [] }
          const history = Array.isArray(previous) ? previous.slice(-99) : []
          history.push({ time: new Date().toISOString(), operation: method, reason, ...(status ? { status: Number(status) } : {}) })
          window.localStorage.setItem(key, JSON.stringify(history))
        } catch { /* Browser storage can be unavailable; preserve the original failure. */ }
      }
      throw error
    }
    if (!result.ok) throw new Error(failureText(result, t))
    return result.value as Awaited<ReturnType<GitCommitApi[K]>>
  }
  const workspaceUpdates = new Set<(update: WorkspaceUpdate) => void>()
  const publishWorkspaceUpdate = (update: WorkspaceUpdate) => {
    for (const listener of workspaceUpdates) listener(update)
  }
  /** Serialize position saves from dragging, resize correction, and the reset button. */
  const persistPosition = (
    position: Position,
    cwd: string | undefined,
    onError: (error: TextError) => void = () => {},
  ) => {
    const value =
      position.top == null ? null : { right: position.right, top: position.top }
    floatingPosition.saveQueue = floatingPosition.saveQueue
      .catch(() => {})
      .then(() =>
        rpc('saveSettings', { cwd, patch: { floatingPosition: value } }),
      )
      .catch((error) => {
        onError({ key: 'positionFailed', reason: errorMessage(error) })
      })
    return floatingPosition.saveQueue
  }
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.dshGitCommit = 'true'
    tag.textContent = CSS
    document.head.appendChild(tag)
    return () => tag.remove()
  }, 'dsh-git-commit: styles')

  /** Each operation owns its timer: replacing one never restarts a sibling. */
  function useActionFeedback(
    cwd: string | undefined,
    hovered: React.MutableRefObject<boolean>,
  ) {
    const [value, setValue] = React.useState<ActionFeedback | null>(null)
    const sequence = React.useRef(0)
    React.useEffect(() => {
      setValue(null)
    }, [cwd])
    React.useEffect(() => {
      if (!value || value.paused) return
      const timer = setTimeout(
        () => setValue((current) => (current === value ? null : current)),
        Math.max(0, value.expiresAt - Date.now()),
      )
      return () => clearTimeout(timer)
    }, [value])
    return {
      value,
      show(result: Partial<GitActionResult> & { success: boolean }) {
        setValue({
          ...result,
          id: ++sequence.current,
          paused: hovered.current,
          remainingMs: 10000,
          expiresAt: Date.now() + 10000,
        })
      },
      pause() {
        setValue((current) =>
          current && !current.paused
            ? {
                ...current,
                paused: true,
                remainingMs: Math.max(0, current.expiresAt - Date.now()),
              }
            : current,
        )
      },
      resume() {
        setValue((current) =>
          current?.paused
            ? {
                ...current,
                paused: false,
                expiresAt: Date.now() + current.remainingMs,
              }
            : current,
        )
      },
    }
  }
  function useRepository(
    cwd: string | undefined, sessionId: string | undefined, workspaceCwd: string | undefined,
    feedbackHovered: React.MutableRefObject<boolean>, workspaceIdentity = workspaceCwd, statusPolicy?: string,
  ) {
    const [statusEntry, setStatusEntry] = React.useState<{
      cwd: string
      data: RepoStatus
    } | null>(null)
    // Index status by cwd to avoid showing the previous Session's repository while switching.
    const data =
      statusEntry != null && statusEntry.cwd === cwd ? statusEntry.data : null
    const [problem, setProblem] = React.useState('')
    const [working, setWorking] = React.useState(false)
    const handledCommitId = React.useRef<number | null>(null)
    const activeCommitId = React.useRef<number | null>(null)
    const lastObservedCommitId = React.useRef<number | null>(null)
    const [notice, setNotice] = React.useState<TextError>('')
    const [feedback, setFeedback] = React.useState<CommitFeedback | null>(null)
    const feedbackSequence = React.useRef(0)
    const identity = JSON.stringify([sessionId, workspaceIdentity, cwd])
    const pushFeedback = useActionFeedback(identity, feedbackHovered)
    const mergeFeedback = useActionFeedback(identity, feedbackHovered)
    const [pushReady, setPushReady] = React.useState(false)
    const [actionWorking, setActionWorking] = React.useState<
      'push' | 'mergeAndDelete' | null
    >(null)
    const actionLock = React.useRef<string | null>(null)
    const viewEpoch = React.useRef({ cwd, sessionId, workspaceIdentity, active: true })
    if (viewEpoch.current.cwd !== cwd || viewEpoch.current.sessionId !== sessionId || viewEpoch.current.workspaceIdentity !== workspaceIdentity)
      viewEpoch.current = { cwd, sessionId, workspaceIdentity, active: true }
    const scope = { cwd, ...(workspaceCwd ? { workspaceCwd } : {}) }
    const latestScope = React.useRef({ request: scope, statusPolicy })
    if (scope.cwd !== latestScope.current.request.cwd || scope.workspaceCwd !== latestScope.current.request.workspaceCwd ||
      statusPolicy !== latestScope.current.statusPolicy)
      latestScope.current = { request: scope, statusPolicy }
    const statusRead = React.useRef(0)
    const readStatus = async (readScope = latestScope.current, forBatch = false) => {
      const epoch = viewEpoch.current
      const id = ++statusRead.current
      const inScope = () => epoch.active && viewEpoch.current === epoch && readScope === latestScope.current
      try {
        const status = await rpc('status', readScope.request)
        if (!inScope()) return null
        if (id !== statusRead.current) return forBatch ? { status } : null
        if (cwd) setStatusEntry((entry) => entry?.cwd === cwd && sameStatus(entry.data, status)
          ? entry : { cwd, data: status })
        setProblem('')
        return { status }
      } catch (error) {
        if (!inScope() || id !== statusRead.current) return null
        setProblem(errorMessage(error))
        return { status: null }
      }
    }
    const showCommitResult = (result: GitCommitResult, id: number | null) => {
      if (id != null && handledCommitId.current === id) return
      if (id != null) handledCommitId.current = id
      if (result.status === 'skipped') return // The repository became clean after preflight.
      if (result.success) {
        setPushReady(true)
        setFeedback({
          id: ++feedbackSequence.current,
          hash: result.hash,
          additions: result.additions,
          deletions: result.deletions,
          subject: String(result.message ?? '')
            .split(/\r?\n/, 1)[0]
            .trim(),
          llm: result.llm ?? null,
          paused: feedbackHovered.current,
          remainingMs: 10000,
          expiresAt: Date.now() + 10000,
        })
      } else setNotice({ key: 'commitFailed', reason: result.error })
    }
    React.useEffect(() => {
      const epoch = viewEpoch.current
      epoch.active = true
      handledCommitId.current = null
      activeCommitId.current = null
      lastObservedCommitId.current = null
      setWorking(false)
      setPushReady(false)
      setActionWorking(null)
      actionLock.current = null
      if (!cwd) {
        setStatusEntry(null)
        setProblem('')
        return
      }
      let cancelled = false,
        previousToken: number | null | undefined,
        lastScope: typeof latestScope.current | undefined,
        lastFull = -Infinity,
        pollingToken = false,
        readingScope: typeof latestScope.current | undefined,
        notRepo = false,
        retry = false
      const refresh = async (token = previousToken) => {
        const request = latestScope.current
        if (request === readingScope) return
        readingScope = request
        try {
          const result = await readStatus(request)
          // A superseded read never satisfies the new scope or consumes its token.
          if (!result || cancelled || request !== latestScope.current) return
          previousToken = token
          lastScope = request
          lastFull = Date.now()
          notRepo = result.status?.isRepository === false
          retry = result.status === null
        } finally {
          if (readingScope === request) readingScope = undefined
        }
      }
      const tick = async () => {
        if (cancelled || pollingToken) return
        // Without a Git repository no need to launch Git every 900ms.
        // A 30s probe also detects a later `git init` in the same directory.
        if (notRepo && lastScope === latestScope.current) {
          if (Date.now() - lastFull >= 30000) await refresh()
          return
        }
        pollingToken = true
        try {
          const { token, commitState } = await rpc('changeToken', { cwd })
            .finally(() => { pollingToken = false })
          if (cancelled) return
          if (commitState) {
            if (lastObservedCommitId.current === null)
              lastObservedCommitId.current = commitState.id
            const isNewResult = commitState.id > lastObservedCommitId.current
            if (commitState.working) {
              activeCommitId.current = commitState.id
              setWorking(true)
            } else {
              if (actionLock.current !== 'commit') setWorking(false)
              if (
                commitState.result &&
                (activeCommitId.current === commitState.id || isNewResult)
              ) {
                showCommitResult(commitState.result, commitState.id)
                activeCommitId.current = null
              }
            }
            lastObservedCommitId.current = Math.max(
              lastObservedCommitId.current,
              commitState.id,
            )
          } else if (actionLock.current !== 'commit') setWorking(false)
          if (lastScope !== latestScope.current || previousToken !== token ||
            Date.now() - lastFull >= (retry ? 5000 : 30000)) await refresh(token)
        } catch {
          if (!cancelled && (lastScope !== latestScope.current || Date.now() - lastFull >= 5000)) await refresh()
        }
      }
      setStatusEntry(null)
      setNotice('')
      setFeedback(null)
      setProblem('')
      void tick()
      const interval = setInterval(() => {
        void tick()
      }, 900)
      return () => {
        epoch.active = false
        cancelled = true
        clearInterval(interval)
      }
    }, [cwd, sessionId, workspaceIdentity])
    React.useEffect(() => {
      if (!feedback || feedback.paused) return
      // Paused notices have no active dismissal timer. Resuming schedules
      // exactly the remaining time, with cleanup guarding replacement.
      const remaining = Math.max(0, feedback.expiresAt - Date.now())
      if (remaining === 0) {
        setFeedback((current) => (current === feedback ? null : current))
        return
      }
      const timer = setTimeout(
        () => setFeedback((current) => (current === feedback ? null : current)),
        remaining,
      )
      return () => clearTimeout(timer)
    }, [feedback])
    const pauseFeedback = () => {
      pushFeedback.pause()
      mergeFeedback.pause()
      setFeedback((current) =>
        current && !current.paused
          ? {
              ...current,
              paused: true,
              remainingMs: Math.max(0, current.expiresAt - Date.now()),
            }
          : current,
      )
    }
    const resumeFeedback = () => {
      pushFeedback.resume()
      mergeFeedback.resume()
      setFeedback((current) =>
        current && current.paused
          ? {
              ...current,
              paused: false,
              expiresAt: Date.now() + current.remainingMs,
            }
          : current,
      )
    }
    const hasChanges = repositoryHasChanges(data)
    const onCommit = async (batch = false) => {
      if (!cwd || !viewEpoch.current.active) return
      const epoch = viewEpoch.current
      if (batch) {
        // Recheck each repository independently: the last poll may precede a user edit.
        const readScope = latestScope.current
        const status = (await readStatus(readScope, true))?.status
        if (!epoch.active || viewEpoch.current !== epoch || latestScope.current !== readScope ||
          !repositoryHasChanges(status) || actionLock.current === 'commit') return
        if (actionLock.current) {
          setNotice({ key: 'commitFailed', reason: t('operationBusy') })
          return
        }
      } else if (working || actionLock.current || !hasChanges) return
      actionLock.current = 'commit'
      setWorking(true)
      setNotice('')
      setFeedback(null)
      try {
        const result = await rpc('commit', { ...scope, sessionId, ...(batch ? { batch: true } : {}) })
        if (viewEpoch.current !== epoch || !epoch.active) return
        showCommitResult(result, activeCommitId.current)
        await readStatus()
      } catch (error) {
        if (viewEpoch.current === epoch && epoch.active)
          setNotice({ key: 'commitFailed', reason: errorMessage(error) })
      } finally {
        if (viewEpoch.current === epoch && epoch.active) {
          setWorking(false)
          actionLock.current = null
        }
      }
    }
    const onFollowUp = async (kind: 'push' | 'mergeAndDelete') => {
      if (!cwd || working || actionLock.current || data?.isRepository !== true) return
      const epoch = viewEpoch.current
      const targetFeedback = kind === 'push' ? pushFeedback : mergeFeedback
      actionLock.current = kind
      setActionWorking(kind)
      try {
        const result = await rpc(kind, scope)
        if (viewEpoch.current !== epoch || !epoch.active) return
        targetFeedback.show(result)
        if (kind === 'mergeAndDelete' && result.merged) setPushReady(true)
        // A status refresh failure must not turn a successful Git operation
        // into failure or replace its independent result notification.
        await readStatus()
      } catch (error) {
        if (viewEpoch.current === epoch && epoch.active)
          targetFeedback.show({ success: false, error: errorMessage(error) })
      } finally {
        if (viewEpoch.current === epoch && epoch.active) {
          actionLock.current = null
          setActionWorking(null)
        }
      }
    }
    return { data, problem, notice, feedback, pushFeedback, mergeFeedback, pushReady, working, actionWorking, hasChanges, onCommit, onFollowUp, pauseFeedback, resumeFeedback }
  }

  type RepositoryModel = ReturnType<typeof useRepository>
  type RepositoryRegistry = Map<string, React.MutableRefObject<RepositoryModel>>

  const settingsButton = (onClick: () => void) => h('button', {
    type: 'button', className: 'dgc-button dgc-icon-button dgc-secondary',
    title: t('commitSettings'), 'aria-label': t('commitSettings'), onClick,
  }, actionIcon('settings'))

  // Mark inline text, not its layout box: the empty space beside a label can still drag.
  const panelText = (text: string, className?: string) => h('span', { className, 'data-dgc-panel-text': '' }, text)

  function repositoryContent(model: RepositoryModel, floatingPreference: typeof visibility.value, {
    openSettings, blockCommit = false,
  }: { openSettings?: () => void; blockCommit?: boolean } = {}) {
    const { problem, notice, feedback, pushFeedback, mergeFeedback, pushReady, working, actionWorking, hasChanges, onCommit, onFollowUp } = model
    const data = model.data?.isRepository ? model.data : null
    const actionResult = (
      entry: ActionFeedback | null,
      kind: string,
      hasPrevious: boolean,
    ) => {
      if (!entry) return null
      const message = entry.success
        ? kind === 'push'
          ? t(entry.upToDate ? 'pushUpToDate' : 'pushed')
          : t('mergedAndDeleted', entry)
        : t(kind === 'push' ? 'pushFailed' : 'mergeFailed', {
            reason: entry.error,
          })
      return h(
        'div',
        { key: `${kind}-${entry.id}` },
        hasPrevious ? h('hr', { className: 'dgc-feedback-divider' }) : null,
        h(
          'div',
          {
            className: 'dgc-action-feedback',
            role: entry.success ? 'status' : 'alert',
          },
          h(
            'div',
            {
              className: entry.success
                ? `dgc-result-subject${kind === 'mergeAndDelete' ? ' dgc-result-subject-wrap' : ''}`
                : 'dgc-notice dgc-error',
              title: message,
            },
            panelText(message),
          ),
          h(
            'div',
            {
              className: 'dgc-countdown-track',
              role: 'progressbar',
              'aria-label': t(
                kind === 'push' ? 'pushCountdown' : 'mergeCountdown',
              ),
              'aria-valuemin': 0,
              'aria-valuemax': 10,
            },
            h('div', {
              className: 'dgc-countdown-fill',
              style: {
                backgroundColor: floatingPreference.countdownColor,
                animationPlayState: entry.paused ? 'paused' : 'running',
              },
            }),
          ),
        ),
      )
    }
    return [
        data ? h(
          'div',
          { className: 'dgc-numbers' },
          panelText(`+${data.additions}`, 'dgc-add'),
          // ASCII '-' shares the '+' font; U+2212 falls back to another face on Windows and shifts the baseline.
          panelText(`-${data.deletions}`, 'dgc-del'),
        ) : null,
        h(
          'div',
          { className: 'dgc-line dgc-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dgc-button dgc-icon-button dgc-primary',
              disabled: blockCommit || working || !!actionWorking || !hasChanges,
              onClick: () => onCommit(),
              title: working
                ? t('committingTitle')
                : data?.stagedFiles
                  ? t('stagedOnly')
                  : t('stageAll'),
              'aria-label': working
                ? t('committing')
                : data?.stagedFiles
                  ? t('stagedOnly')
                  : t('stageAll'),
            },
            actionIcon(working ? 'loading' : 'commit'),
          ),
          pushReady
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dgc-button dgc-icon-button dgc-secondary',
                  disabled: working || !!actionWorking,
                  title: t(actionWorking === 'push' ? 'pushing' : 'push'),
                  'aria-label': t(
                    actionWorking === 'push' ? 'pushing' : 'push',
                  ),
                  onClick: () => onFollowUp('push'),
                },
                actionIcon(actionWorking === 'push' ? 'loading' : 'push'),
              )
            : null,
          data?.canMergeAndDelete
            ? h(
                'button',
                {
                  type: 'button',
                  className:
                    'dgc-button dgc-icon-button dgc-secondary dgc-merge-delete',
                  disabled: working || !!actionWorking,
                  title: t(
                    actionWorking === 'mergeAndDelete'
                      ? 'merging'
                      : 'mergeAndDelete',
                  ),
                  'aria-label': t(
                    actionWorking === 'mergeAndDelete'
                      ? 'merging'
                      : 'mergeAndDelete',
                  ),
                  onClick: () => onFollowUp('mergeAndDelete'),
                },
                actionWorking === 'mergeAndDelete'
                  ? actionIcon('loading')
                  : h(
                      'span',
                      { style: { display: 'inline-flex', gap: 3 } },
                      actionIcon('merge'),
                      actionIcon('delete'),
                    ),
              )
            : null,
          openSettings ? settingsButton(openSettings) : null,
        ),
        problem
          ? h('div', { className: 'dgc-notice dgc-error', role: 'status' }, panelText(t('statusRefreshFailed', { reason: problem })))
          : null,
        notice
          ? h(
              'div',
              {
                className: 'dgc-notice dgc-error',
                role: 'alert',
                style: { whiteSpace: 'pre-wrap' },
              },
              panelText(errorText(notice)),
            )
          : null,
        feedback
          ? h(
              'div',
              {
                key: feedback.id,
                className: 'dgc-feedback',
                role: 'status',
                'aria-label': t('completed'),
              },
              h(
                'div',
                {
                  className: 'dgc-result-head',
                  title: `${t('committed', { hash: feedback.hash })} · +${feedback.additions} -${feedback.deletions}`,
                },
                panelText(`${t('committed', { hash: feedback.hash })} · `),
                panelText(`+${feedback.additions}`, 'dgc-add'),
                ' ',
                panelText(`-${feedback.deletions}`, 'dgc-del'),
              ),
              h(
                'div',
                { className: 'dgc-result-subject', title: feedback.subject },
                panelText(feedback.subject),
              ),
              floatingPreference.showTokenDetails
                ? h(
                    'div',
                    {
                      className: 'dgc-result-metrics',
                      title: tokenLine(feedback.llm),
                    },
                    panelText(tokenLine(feedback.llm)),
                  )
                : null,
              h(
                'div',
                {
                  className: 'dgc-countdown-track',
                  role: 'progressbar',
                  'aria-label': t('countdown'),
                  'aria-valuemin': 0,
                  'aria-valuemax': 10,
                },
                h('div', {
                  className: 'dgc-countdown-fill',
                  style: {
                    backgroundColor: floatingPreference.countdownColor,
                    // Keep the same CSS animation timeline across repeated hover
                    // transitions. Rewriting negative animationDelay while the
                    // animation runs can jump it to its already-finished frame.
                    animationPlayState: feedback.paused ? 'paused' : 'running',
                  },
                }),
              ),
            )
          : null,
        actionResult(pushFeedback.value, 'push', !!feedback),
        actionResult(
          mergeFeedback.value,
          'mergeAndDelete',
          !!feedback || !!pushFeedback.value,
        ),
    ]
  }

  function ChildRepository({ entry, label, workspaceCwd, sessionId, registry, feedbackHovered, floatingPreference, statusPolicy }: {
    entry: GitRepositoryEntry; label: string; workspaceCwd: string; sessionId: string; registry: RepositoryRegistry;
    feedbackHovered: React.MutableRefObject<boolean>; floatingPreference: typeof visibility.value; statusPolicy?: string
  }) {
    const repository = useRepository(entry.root, sessionId, workspaceCwd, feedbackHovered, workspaceCwd, statusPolicy)
    const latest = React.useRef(repository)
    latest.current = repository
    React.useLayoutEffect(() => {
      registry.set(entry.root, latest)
      return () => {
        if (registry.get(entry.root) === latest) registry.delete(entry.root)
      }
    }, [registry, entry.root])
    return h('div', { className: 'dgc-repository-row' },
      h('hr', { className: 'dgc-repository-divider' }),
      h('section', { className: 'dgc-repository', 'aria-label': entry.relativePath },
        h('div', { className: 'dgc-repository-name', title: entry.relativePath }, panelText(label)),
        h('div', { className: 'dgc-branch', title: repository.data?.isRepository ? repository.data.branch : undefined },
          panelText(repository.data?.isRepository ? repository.data.branch : t(repository.problem ? 'statusUnavailable' : 'loading'))),
        ...repositoryContent(repository, floatingPreference),
      ),
    )
  }

  function CommitPill(props: {
    useSessions: <T>(
      fn: (snapshot: {
        byId: Record<
          string,
          {
            cwd?: string
            /** Effective working directory; `cwd` alone stays the original project. */
            projectionValues?: { workingDirectory?: string | null }
          }
        >
      }) => T,
    ) => T
  }) {
    React.useSyncExternalStore(subscribeLocale, localeSnapshot, localeSnapshot)
    const sessionId = React.useSyncExternalStore(
      ctx.sidebarRight.mounted.subscribe,
      ctx.sidebarRight.mounted.getSnapshot,
      ctx.sidebarRight.mounted.getSnapshot,
    )
    // The live workingDirectory projection carries worktree entries (the chat
    // "new worktree" flow and the create_worktree tool) while the row's cwd
    // keeps DSH's immutable original project directory. Prefer the projection,
    // matching DSH's own working-directory precedence; older rows fall back.
    const cwd = props.useSessions((s) => {
      if (!sessionId) return undefined
      const row = s.byId[sessionId]
      const projected = row?.projectionValues?.workingDirectory
      return typeof projected === 'string' && projected.trim()
        ? projected
        : row?.cwd
    })
    const floatingPreference = React.useSyncExternalStore(
      visibility.subscribe,
      visibility.getSnapshot,
      visibility.getSnapshot,
    )
    const [groupEntry, setGroupEntry] = React.useState<{ cwd: string; group: GitWorkspace } | null>(null)
    const [groupError, setGroupError] = React.useState<TextError>('')
    const group = groupEntry && groupEntry.cwd === cwd ? groupEntry.group : null
    const children = group?.includeSubrepositories ? group.children : []
    const workspaceCwd = group?.includeSubrepositories ? group.directory : undefined
    const statusPolicy = workspaceCwd ? JSON.stringify(group?.ignoredSubrepositoryDirs) : undefined
    const feedbackHovered = React.useRef(false)
    const view = React.useRef({ cwd, sessionId, registry: new Map() as RepositoryRegistry, batching: false })
    if (view.current.cwd !== cwd || view.current.sessionId !== sessionId) {
      view.current = { cwd, sessionId, registry: new Map(), batching: false }
      feedbackHovered.current = false
    }
    const [batch, setBatch] = React.useState<typeof view.current | null>(null)
    const mounted = React.useRef(false)
    React.useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])
    const [windowNotice, setNotice] = React.useState<TextError>('')
    // Changing the group's action scope does not change the main repository's identity.
    const main = useRepository(group?.root ?? cwd, sessionId, group?.root ? workspaceCwd : undefined, feedbackHovered, cwd, statusPolicy)
    const data = main.data?.isRepository ? main.data : null
    const hasMain = group ? group.root !== null : !!data
    const isNonGit = !children.length && (group ? !hasMain : main.data?.isRepository === false)
    const hiddenNonGit = isNonGit && (!floatingPreference.ready || floatingPreference.hide)
    const { feedback, pushFeedback, mergeFeedback } = main
    React.useEffect(() => {
      if (!cwd) return
      let active = true
      let reading = false
      let revision = 0
      let rescanPending = false
      let currentRules: readonly string[] | undefined
      let discovery: GitWorkspace | undefined
      let awaitingPreview: WorkspaceSelection | undefined
      setGroupError('')
      setNotice('')
      const updateGroup = (group: GitWorkspace) => {
        setGroupEntry((current) => current?.cwd === cwd && sameWorkspace(current.group, group) ? current : { cwd, group })
        setGroupError(scanMessage(group))
      }
      const applySelection = ({ includeSubrepositories, excludedSubrepositoryPaths, ignoredSubrepositoryDirs }: WorkspaceSelection) => {
        const source = discovery
        if (!includeSubrepositories) setGroupError('')
        else if (source) setGroupError(scanMessage(source))
        setGroupEntry((current) => {
          const base = source ?? (current?.cwd === cwd ? current.group : undefined)
          if (!base) return current
          const excluded = new Set(excludedSubrepositoryPaths)
          const ignored = new Set(ignoredSubrepositoryDirs)
          const children = includeSubrepositories ? base.children.filter((child) =>
            !excluded.has(child.relativePath) && !child.relativePath.split('/').some((part) => ignored.has(part))) : []
          const matchesRules = sameDirectoryNames(base.ignoredSubrepositoryDirs, ignoredSubrepositoryDirs)
          const scanFailed = includeSubrepositories && matchesRules
          const group = { ...base, includeSubrepositories, ignoredSubrepositoryDirs, children,
            scanError: scanFailed ? base.scanError : undefined,
            scanErrorKind: scanFailed ? base.scanErrorKind : undefined,
            scanErrorPath: scanFailed ? base.scanErrorPath : undefined }
          return current?.cwd === cwd && sameWorkspace(current.group, group) ? current : { cwd, group }
        })
      }
      const refresh = async (rescan = false) => {
        if (reading) {
          rescanPending ||= rescan
          return
        }
        reading = true
        const startedAtRevision = revision
        try {
          const group = await rpc('workspaceRepositories', { cwd })
          if (active && revision === startedAtRevision) {
            awaitingPreview = undefined
            currentRules = group.ignoredSubrepositoryDirs
            if (discovery && !sameDirectoryNames(discovery.ignoredSubrepositoryDirs, currentRules)) discovery = undefined
            updateGroup(group)
          }
        } catch (error) {
          if (active && revision === startedAtRevision) setGroupError(errorMessage(error))
        } finally {
          reading = false
          if (active && rescanPending) {
            rescanPending = false
            void refresh()
          }
        }
      }
      const onWorkspaceUpdate = (update: WorkspaceUpdate) => {
        if (update.cwd !== cwd) return
        if ('preview' in update) {
          if (currentRules && !sameDirectoryNames(update.preview.ignoredSubrepositoryDirs, currentRules)) return
          discovery = update.preview
          if (!awaitingPreview) return
          applySelection(awaitingPreview)
          awaitingPreview = undefined
        } else {
          revision++
          currentRules = update.selection.ignoredSubrepositoryDirs
          if (update.rescan) {
            discovery = undefined
            setGroupError('')
          }
          awaitingPreview = update.selection.includeSubrepositories && !discovery ? update.selection : undefined
          applySelection(update.selection)
          if (update.rescan) void refresh(true)
        }
      }
      workspaceUpdates.add(onWorkspaceUpdate)
      void refresh()
      const interval = setInterval(() => { void refresh() }, 30000)
      return () => {
        active = false
        workspaceUpdates.delete(onWorkspaceUpdate)
        clearInterval(interval)
      }
    }, [cwd, sessionId])
    const pauseFeedback = () => {
      feedbackHovered.current = true
      main.pauseFeedback()
      for (const repo of view.current.registry.values()) repo.current.pauseFeedback()
    }
    const resumeFeedback = () => {
      feedbackHovered.current = false
      main.resumeFeedback()
      for (const repo of view.current.registry.values()) repo.current.resumeFeedback()
    }
    const commitAll = async () => {
      const epoch = view.current
      if (epoch.batching || !children.length) return
      epoch.batching = true
      setBatch(epoch)
      try {
        await Promise.allSettled([
          ...(hasMain ? [main.onCommit(true)] : []),
          ...children.map(({ root }) => epoch.registry.get(root)?.current.onCommit(true)),
        ])
      } finally {
        epoch.batching = false
        if (mounted.current && view.current === epoch) setBatch(null)
      }
    }
    const [collapsed, setCollapsed] = React.useState(false)
    const position = React.useSyncExternalStore(
      floatingPosition.subscribe,
      floatingPosition.getSnapshot,
      floatingPosition.getSnapshot,
    )
    const rootRef = React.useRef<HTMLDivElement>(null)
    const drag = React.useRef<{
      id: number
      x: number
      y: number
      right: number
      top: number
      moved: boolean
      root: HTMLElement | null
    } | null>(null)
    const suppressClick = React.useRef(false)
    React.useEffect(() => {
      workspace.set(typeof cwd === 'string' ? cwd : '')
    }, [cwd])
    React.useEffect(() => {
      if (!cwd) return
      let valid = true
      const revision = visibility.version
      void rpc('settings', { cwd }).then(
        (settings) => {
          if (valid) {
            floatingPosition.hydrate(settings.floatingPosition)
            if (visibility.version === revision) visibility.set(settings)
          }
        },
        () => {
          if (valid && visibility.version === revision)
            visibility.set({ autoHideNonGit: false })
        },
      )
      return () => {
        valid = false
      }
    }, [cwd])
    // Watch both the pane and the panel: window resizing, folding, or a new
    // commit feedback line may reduce available space or increase card height.
    React.useEffect(() => {
      const root = rootRef.current
      if (
        !root ||
        !sessionId ||
        !cwd ||
        hiddenNonGit ||
        !floatingPosition.loaded
      )
        return
      const check = () => {
        if (drag.current) return
        const checked = inBounds(floatingPosition.value, root)
        if (!samePosition(checked, floatingPosition.value)) {
          floatingPosition.set(checked)
          void persistPosition(checked, cwd, setNotice)
        }
      }
      check()
      const ResizeObserverClass = window.ResizeObserver
      const observer =
        typeof ResizeObserverClass === 'function'
          ? new ResizeObserverClass(check)
          : null
      if (observer) {
        observer.observe(root)
        if (root.offsetParent) observer.observe(root.offsetParent)
      }
      window.addEventListener?.('resize', check)
      return () => {
        observer?.disconnect()
        window.removeEventListener?.('resize', check)
      }
    }, [
      cwd,
      sessionId,
      collapsed,
      hiddenNonGit,
      !!feedback,
      !!pushFeedback.value,
      !!mergeFeedback.value,
      floatingPosition.loaded,
      position.top == null,
    ])
    if (!sessionId || !cwd) return null
    const location = {
      right: position.right,
      ...(position.top == null
        ? { bottom: position.bottom }
        : { top: position.top }),
    }
    // Do not flash a non-Git warning before persisted global visibility is known.
    if (hiddenNonGit) return null
    // The first collapse turns bottom-right placement into top-right placement.
    // Both compact and expanded cards thereafter share exactly the same top/right.
    const pinUpperRight = (event: React.MouseEvent<HTMLElement>) => {
      if (floatingPosition.value.top != null) return
      const root = event.currentTarget.closest<HTMLElement>('.dgc-root')
      if (root && Number.isFinite(root.offsetTop)) {
        const next = inBounds(
          { right: floatingPosition.value.right, top: root.offsetTop },
          root,
        )
        floatingPosition.set(next)
        void persistPosition(next, cwd, setNotice)
      }
    }
    const onDragStart = (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !event.isPrimary) return
      if (!collapsed) {
        const target = event.target as Element
        if (target.closest('button, a, input, label, select, textarea, [contenteditable], [data-dgc-panel-text]')) return
        // A blank-area drag should not start a native text selection.
        event.preventDefault()
      }
      const root = event.currentTarget.closest<HTMLElement>('.dgc-root')
      const top = floatingPosition.value.top ?? root?.offsetTop ?? 0
      drag.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        right: floatingPosition.value.right,
        top,
        moved: false,
        root,
      }
      suppressClick.current = false
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {}
    }
    const onDragMove = (event: React.PointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || d.id !== event.pointerId) return
      const dx = event.clientX - d.x,
        dy = event.clientY - d.y
      if (!d.moved && dx * dx + dy * dy < 16) return
      d.moved = true
      floatingPosition.set(
        inBounds({ right: d.right - dx, top: d.top + dy }, d.root),
      )
    }
    const onDragEnd = (event: React.PointerEvent<HTMLElement>) => {
      if (drag.current?.id !== event.pointerId) return
      if (drag.current.moved) {
        if (collapsed) suppressClick.current = true
        void persistPosition(floatingPosition.value, cwd, setNotice)
      }
      drag.current = null
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {}
    }
    const onDragCancel = (event: React.PointerEvent<HTMLElement>) => {
      if (drag.current?.id !== event.pointerId) return
      if (drag.current.moved)
        void persistPosition(floatingPosition.value, cwd, setNotice)
      drag.current = null
      suppressClick.current = false
    }
    const dragHandlers = {
      onPointerDown: onDragStart,
      onPointerMove: onDragMove,
      onPointerUp: onDragEnd,
      onPointerCancel: onDragCancel,
      onLostPointerCapture: onDragCancel,
    }
    const fold = (event: React.MouseEvent<HTMLElement>) => {
      resumeFeedback()
      pinUpperRight(event)
      setCollapsed(true)
    }
    const compact = collapsed ? h('button', {
      type: 'button', className: 'dgc-collapsed-trigger', title: t('gitCommit'), 'aria-label': t('gitCommit'), ...dragHandlers,
      onClick: () => {
        if (suppressClick.current) { suppressClick.current = false; return }
        setCollapsed(false)
      },
    }, actionIcon('git'), isNonGit ? h('span', { className: 'dgc-git-cross', 'aria-hidden': true }, actionIcon('cross')) : null) : null
    const openSettings = () => {
      try { ctx.sidebarRight.openTab(TAB_KIND) }
      catch (error) { setNotice(errorMessage(error)) }
    }
    const foldButton = h('button', {
      type: 'button', className: 'dgc-fold', title: t('collapse'),
      'aria-label': t('collapse'), onClick: fold,
    }, actionIcon('collapse'))
    const nameCounts = new Map<string, number>()
    for (const { name } of children) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
    const divider = () => h('hr', { className: 'dgc-repository-divider' })
    const branchTitle = data?.branch ?? t(main.problem ? 'statusUnavailable' : 'loading')
    return h('div', { className: 'dgc-root', style: location, ref: rootRef },
      h('div', {
        className: 'dgc-card' + (collapsed ? ' dgc-card-collapsed' : isNonGit ? ' dgc-card-no-repo' : children.length ? ' dgc-card-multi' : ''),
        ...(collapsed ? {} : { ...dragHandlers, onMouseEnter: pauseFeedback, onMouseLeave: resumeFeedback }),
        ...(isNonGit && !collapsed ? { role: 'status' } : {}),
      },
      compact,
      !collapsed && children.length > 0 ? h('div', { className: 'dgc-batch-bar' },
        h('div', { className: 'dgc-line' },
          h('button', {
            type: 'button', className: 'dgc-button dgc-icon-button dgc-primary dgc-batch',
            disabled: batch === view.current, 'aria-label': t('commitAll'), title: t('commitAll'), onClick: commitAll,
          }, actionIcon(batch === view.current ? 'loading' : 'commit'), t('commitAll')),
          settingsButton(openSettings),
          hasMain ? null : foldButton,
        ),
        hasMain ? divider() : null,
      ) : null,
      !collapsed && (hasMain || !children.length)
        ? isNonGit
          ? h('div', { className: 'dgc-line' },
            h('span', { className: 'dgc-no-repo' }, panelText(t('notRepository'))),
            settingsButton(openSettings), foldButton,
          )
          : h('div', { className: 'dgc-repository' },
            h('div', { className: 'dgc-line' }, h('span', { className: 'dgc-branch', title: branchTitle }, panelText(branchTitle)), foldButton),
            ...repositoryContent(main, floatingPreference, { openSettings: children.length ? undefined : openSettings, blockCommit: !group }),
          )
        : null,
      children.length && workspaceCwd ? h('div', { className: 'dgc-repository-list', hidden: collapsed },
        ...children.map((entry) => h(ChildRepository, {
          key: entry.root, entry, label: nameCounts.get(entry.name) === 1 ? entry.name : entry.relativePath,
          workspaceCwd, sessionId, registry: view.current.registry, feedbackHovered, floatingPreference, statusPolicy,
        })),
      ) : null,
      !collapsed && (groupError || windowNotice) ? h('div', { className: 'dgc-notice dgc-error', role: 'alert' },
        panelText(groupError ? errorText(groupError) : errorText(windowNotice)),
      ) : null,
      ),
    )
  }

  function IgnoreSubpaths({ names, save }: { names: string[]; save: (value: string[] | null) => void }) {
    const [open, setOpen] = React.useState(false)
    const [draft, setDraft] = React.useState('')
    const name = normalizeIgnoredDirectoryName(draft)
    const invalid = draft.trim() !== '' && !name
    const canAdd = !!name && !names.includes(name)
    const add = () => {
      if (!name || !canAdd) return
      save([...names, name])
      setDraft('')
    }
    const button = 'dgc-ignore-button'
    return h('div', { className: 'dgc-ignore-editor' },
      h('button', { type: 'button', className: button, 'aria-expanded': open, onClick: () => setOpen(!open) },
        `${t('ignoreSubpaths')} (${names.length})`),
      open ? h('div', { className: 'dgc-field dgc-ignore-body' },
        h('div', { className: 'dgc-subtle' }, t('ignoreSubpathsHint')),
        h('div', { className: 'dgc-ignore-chips' }, names.length ? names.map((dir) =>
          h('span', { key: dir, className: 'dgc-ignore-chip' }, h('code', { className: 'dgc-repo-path' }, dir),
            h('button', {
              type: 'button', className: button,
              title: t('removeIgnoredDirectory', { name: dir }), 'aria-label': t('removeIgnoredDirectory', { name: dir }),
              onClick: () => save(names.filter((entry) => entry !== dir)),
            }, '×')),
        ) : h('span', { className: 'dgc-subtle' }, t('ignoreSubpathsEmpty'))),
        h('div', { className: 'dgc-ignore-add' },
          h('input', {
            type: 'text', value: draft, placeholder: t('ignoredDirectoryName'),
            'aria-label': t('ignoredDirectoryName'), 'aria-invalid': invalid,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
            onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              add()
            },
          }),
          h('button', { type: 'button', className: button, disabled: !canAdd, onClick: add }, t('addIgnoredDirectory')),
          h('button', { type: 'button', className: button, onClick: () => save(null) }, t('resetIgnoredDirectories')),
        ),
        invalid ? h('span', { className: 'dgc-subtle', role: 'status' }, t('invalidIgnoredDirectoryName')) : null,
      ) : null,
    )
  }

  function CommitSettings() {
    React.useSyncExternalStore(subscribeLocale, localeSnapshot, localeSnapshot)
    const cwd = React.useSyncExternalStore(
      workspace.subscribe,
      workspace.getSnapshot,
      workspace.getSnapshot,
    )
    const [form, setForm] = React.useState<GitCommitSettings | null>(null)
    const [activeTab, setActiveTab] = React.useState('repository')
    const [models, setModels] = React.useState<Catalog['models']>([])
    const [defaultModel, setDefaultModel] =
      React.useState<ModelSelection | null>(null)
    const [preview, setPreview] = React.useState<{ cwd: string; value?: GitWorkspace; error?: string } | null>(null)
    const [previewRevision, rescanPreview] = React.useState(0)
    const [limitDraft, setLimitDraft] = React.useState<{ key: string; text: string } | null>(null)
    const [retryDraft, setRetryDraft] = React.useState<string | null>(null)
    const [loadError, setLoadError] = React.useState('')
    const [saveError, setSaveError] = React.useState<TextError>('')
    const saverRef = React.useRef<ReturnType<typeof createAutoSaver> | null>(
      null,
    )
    React.useEffect(() => {
      let active = true
      setForm(null)
      setLimitDraft(null)
      setRetryDraft(null)
      setLoadError('')
      setSaveError('')
      // Global settings remain readable even when cwd is outside a repository.
      void rpc('settings', { cwd }).then(
        (value) => {
          if (active) {
            setForm(value)
            visibility.set(value)
            floatingPosition.hydrate(value.floatingPosition)
          }
        },
        (error) => {
          if (active) setLoadError(errorMessage(error))
        },
      )
      void rpc('models').then(
        (catalog) => {
          if (!active) return
          setModels(catalog.models ?? [])
          setDefaultModel(catalog.defaultModel ?? null)
        },
        (error) => {
          if (active) setLoadError(errorMessage(error))
        },
      )
      return () => {
        active = false
      }
    }, [cwd])
    React.useEffect(() => {
      // A repository-less workspace still permits editing global preferences.
      if (form?.isRepository === false) setActiveTab('global')
    }, [form?.isRepository])
    React.useEffect(() => {
      if (!cwd || activeTab !== 'repository') return
      let active = true
      let reading = false
      const refresh = async () => {
        if (reading) return
        reading = true
        try {
          const value = await rpc('workspaceRepositories', { cwd, discover: true })
          if (active) {
            publishWorkspaceUpdate({ cwd, preview: value })
            setPreview((current) => current?.cwd === cwd && current.value && sameWorkspace(current.value, value, false)
              ? current : { cwd, value })
          }
        } catch (error) {
          if (active) {
            const message = errorMessage(error)
            setPreview((current) => current?.cwd === cwd && current.error === message ? current : { cwd, error: message })
          }
        } finally { reading = false }
      }
      void refresh()
      const interval = setInterval(() => { void refresh() }, 30000)
      return () => { active = false; clearInterval(interval) }
    }, [cwd, activeTab, previewRevision])
    React.useEffect(() => {
      let active = true
      const saver = createAutoSaver(
        async (patch) => {
          const value = await rpc('saveSettings', { cwd, patch })
          const rescan = Object.hasOwn(patch, 'ignoredSubrepositoryDirs')
          if (rescan || Object.hasOwn(patch, 'includeSubrepositories') || Object.hasOwn(patch, 'subrepositorySelection'))
            publishWorkspaceUpdate({ cwd, selection: value, rescan })
          if (active && rescan) rescanPreview((revision) => revision + 1)
          return value
        },
        (error) => {
          if (active) setSaveError(error)
        },
      )
      saverRef.current = saver
      return () => {
        active = false
        if (saverRef.current === saver) saverRef.current = null
        saver.close() // Flush the last unsubmitted keystrokes on closing the sidebar.
      }
    }, [cwd])
    const update = (
      key: keyof GitCommitSettings,
      value: unknown,
      immediate = false,
    ) => {
      if (
        key === 'autoHideNonGit' ||
        key === 'showTokenDetails' ||
        key === 'countdownColor'
      ) {
        visibility.set({ [key]: value })
      }
      setForm((current) => ({ ...current!, [key]: value }))
      setSaveError('')
      saverRef.current?.update(key, value, immediate)
    }
    const repository = form?.isRepository === true
    const selectedModelKey = (selection: ModelSelection | null) =>
      selection ? `${selection.provider}\t${selection.model}` : ''
    const modelChoices = (selected: ModelSelection | null) => {
      const entries = models.map((entry) =>
        h(
          'option',
          {
            key: `${entry.provider}/${entry.model}`,
            value: `${entry.provider}\t${entry.model}`,
          },
          `${entry.providerName} / ${entry.name}`,
        ),
      )
      if (
        selected &&
        !models.some(
          (entry) =>
            entry.provider === selected.provider &&
            entry.model === selected.model,
        )
      ) {
        entries.unshift(
          h(
            'option',
            { key: 'selected-unknown', value: selectedModelKey(selected) },
            `${selected.provider} / ${selected.model}`,
          ),
        )
      }
      return entries
    }
    // Always display the model currently inherited, even if the global selector
    // is set to DSH default (which can itself change independently).
    const effectiveGlobalModel =
      form?.model ?? defaultModel ?? models[0] ?? null
    const inheritedModelName = effectiveGlobalModel
      ? (() => {
          const entry = models.find(
            (item) =>
              item.provider === effectiveGlobalModel.provider &&
              item.model === effectiveGlobalModel.model,
          )
          return entry
            ? `${entry.providerName} / ${entry.name}`
            : `${effectiveGlobalModel.provider} / ${effectiveGlobalModel.model}`
        })()
      : t('notConfigured')
    const tabs = h(
      'div',
      {
        className: 'dgc-tabs',
        role: 'tablist',
        'aria-label': t('settingsScope'),
      },
      ...['repository', 'global'].map((tab) =>
        h(
          'button',
          {
            type: 'button',
            key: tab,
            role: 'tab',
            id: `dgc-tab-${tab}`,
            'aria-label': tab === 'repository' ? t('repository') : t('global'),
            'aria-selected': activeTab === tab,
            'aria-controls': `dgc-panel-${tab}`,
            tabIndex: activeTab === tab ? 0 : -1,
            className: 'dgc-tab',
            onClick: () => setActiveTab(tab),
            onKeyDown: (event) => {
              const next =
                event.key === 'ArrowLeft'
                  ? 'repository'
                  : event.key === 'ArrowRight'
                    ? 'global'
                    : event.key === 'Home'
                      ? 'repository'
                      : event.key === 'End'
                        ? 'global'
                        : null
              if (next) {
                event.preventDefault()
                setActiveTab(next)
                event.currentTarget.parentElement
                  ?.querySelector<HTMLElement>(`#dgc-tab-${next}`)
                  ?.focus?.()
              }
            },
          },
          tab === 'repository' ? t('repository') : t('global'),
        ),
      ),
    )
    const modelSelect = (
      key: string,
      value: string,
      onChange: React.ChangeEventHandler<HTMLSelectElement>,
      firstLabel: string,
      firstValue: string,
    ) =>
      h(
        'label',
        {
          className: 'dgc-field',
          key,
        },
        t('model'),
        h(
          'select',
          {
            'aria-label':
              activeTab === 'repository'
                ? t('repositoryModel')
                : t('globalModel'),
            value,
            onChange,
          },
          h('option', { value: firstValue }, firstLabel),
          ...modelChoices(
            activeTab === 'repository' ? form!.repositoryModel : form!.model,
          ),
        ),
      )
    const validConcurrency = (text: string) => {
      const value = Number(text)
      return Number.isSafeInteger(value) && value >= 1
    }
    const concurrencyField = (selection: ModelSelection | null) => {
      const key = selection ? modelConcurrencyKey(selection) : ''
      const text = limitDraft && limitDraft.key === key ? limitDraft.text
        : String(form?.modelConcurrency?.[key] ?? DEFAULT_MODEL_CONCURRENCY)
      const invalid = !!key && !validConcurrency(text)
      return h('label', { className: 'dgc-field', key: 'model-concurrency' },
        t('modelConcurrency'),
        h('input', {
          type: 'number', min: 1, step: 1, disabled: !selection, value: text,
          'aria-label': t('modelConcurrency'), 'aria-invalid': invalid,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
            const text = event.target.value
            setLimitDraft({ key, text })
            if (!validConcurrency(text)) return
            const patch = { [key]: Number(text) }
            setForm((current) => current && { ...current, modelConcurrency: { ...current.modelConcurrency, ...patch } })
            setSaveError('')
            saverRef.current?.update('modelConcurrency', patch)
          },
          onBlur: () => {
            setLimitDraft(null)
            void saverRef.current?.flush()
          },
        }),
        invalid ? h('span', { className: 'dgc-subtle', role: 'status' }, t('invalidConcurrency')) : null,
      )
    }
    const validRetryCount = (text: string) =>
      text.trim() !== '' && Number.isSafeInteger(Number(text)) && Number(text) >= 0
    const retryCountField = () => {
      const text = retryDraft ?? String(form?.retryCount ?? DEFAULT_RETRY_COUNT)
      const invalid = !validRetryCount(text)
      return h('label', { className: 'dgc-field', key: 'retry-count' },
        t('retryCount'),
        h('input', {
          type: 'number', min: 0, step: 1, value: text,
          'aria-label': t('retryCount'), 'aria-invalid': invalid,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
            const value = event.target.value
            setRetryDraft(value)
            if (validRetryCount(value)) update('retryCount', Number(value))
          },
          onBlur: () => {
            setRetryDraft(null)
            void saverRef.current?.flush()
          },
        }),
        invalid ? h('span', { className: 'dgc-subtle', role: 'status' }, t('invalidRetryCount')) : null,
      )
    }
    const selectSubrepository = (path: string, selected: boolean) => {
      setForm((current) => {
        if (!current) return current
        const excluded = new Set(current.excludedSubrepositoryPaths)
        if (selected) excluded.delete(path)
        else excluded.add(path)
        return { ...current, excludedSubrepositoryPaths: [...excluded] }
      })
      setSaveError('')
      saverRef.current?.update('subrepositorySelection', { [path]: selected }, true)
    }
    const saveIgnoredDirectories = (value: string[] | null) => {
      setForm((current) => current && { ...current, ignoredSubrepositoryDirs: value ?? [...DEFAULT_IGNORED_SUBREPOSITORY_DIRS] })
      setSaveError('')
      saverRef.current?.update('ignoredSubrepositoryDirs', value, true)
    }
    const visiblePreview = preview?.cwd === cwd && (!preview?.value || !form ||
      sameDirectoryNames(preview.value.ignoredSubrepositoryDirs, form.ignoredSubrepositoryDirs)) ? preview : null
    const excludedPaths = new Set(form?.excludedSubrepositoryPaths)
    const repositoryPaths = !form || !cwd ? [] : [
      h('code', { className: 'dgc-repo-path', key: 'path' }, form.root ?? visiblePreview?.value?.directory ?? cwd),
      h('label', { className: 'dgc-check', key: 'include-subrepositories' },
        h('input', {
          type: 'checkbox', checked: form.includeSubrepositories === true,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => update('includeSubrepositories', event.target.checked, true),
        }),
        t('includeSubrepositories'),
      ),
      h(IgnoreSubpaths, { key: `ignore-${cwd}`, names: form.ignoredSubrepositoryDirs, save: saveIgnoredDirectories }),
      visiblePreview?.value?.children.length ? h('ul', {
        key: 'subrepository-paths', className: 'dgc-path-list',
        'aria-label': t('subrepositories'), title: visiblePreview.value.directory,
      }, ...visiblePreview.value.children.map((child) =>
        h('li', { key: child.root }, h('label', { className: 'dgc-check' },
          h('input', {
            type: 'checkbox', checked: !excludedPaths.has(child.relativePath),
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => selectSubrepository(child.relativePath, event.target.checked),
          }),
          h('code', { className: 'dgc-repo-path' }, child.relativePath),
        )),
      )) : !visiblePreview?.error && !visiblePreview?.value?.scanError
        ? h('div', { key: 'no-subdirectories', className: 'dgc-subtle' }, t(visiblePreview ? 'noSubrepositories' : 'loading')) : null,
      visiblePreview?.error || visiblePreview?.value?.scanError ? h('div', {
        key: 'scan-error', className: 'dgc-notice dgc-error', role: 'alert',
      }, visiblePreview.error ?? errorText(scanMessage(visiblePreview.value!))) : null,
    ]
    const content = !form
      ? null
      : activeTab === 'repository'
        ? repository
          ? [
              modelSelect(
                'repository-model',
                form.repositoryModel
                  ? selectedModelKey(form.repositoryModel)
                  : 'inherit-global',
                (e) => {
                  setLimitDraft(null)
                  const choice = e.target.value
                  const selected = models.find(
                    (entry) => selectedModelKey(entry) === choice,
                  )
                  update(
                    'repositoryModel',
                    choice === 'inherit-global'
                      ? null
                      : selected
                        ? { provider: selected.provider, model: selected.model }
                        : form.repositoryModel,
                    true,
                  )
                },
                t('inheritGlobal', { model: inheritedModelName }),
                'inherit-global',
              ),
              form.repositoryModel ? concurrencyField(form.repositoryModel) : null,
              h('hr', {
                key: 'repository-divider',
                className: 'dgc-settings-divider',
              }),
              h(
                'label',
                { className: 'dgc-check', key: 'inherit' },
                h('input', {
                  type: 'checkbox',
                  checked: form.inheritGlobal,
                  onChange: (e) =>
                    update('inheritGlobal', e.target.checked, true),
                }),
                t('inheritInstruction'),
              ),
              h(
                'label',
                { className: 'dgc-field', key: 'repo' },
                t('repositoryInstruction'),
                h('textarea', {
                  value: form.repositoryInstruction,
                  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    update('repositoryInstruction', e.target.value),
                  onBlur: () => {
                    void saverRef.current?.flush()
                  },
                  placeholder: t('repositoryPlaceholder'),
                }),
              ),
              ...repositoryPaths,
            ]
          : [h('div', { className: 'dgc-subtle', key: 'no-repo' }, t('notRepository')), ...repositoryPaths]
        : [
            modelSelect(
              'global-model',
              selectedModelKey(form.model),
              (e) => {
                setLimitDraft(null)
                const choice = e.target.value
                const selected = models.find(
                  (entry) => selectedModelKey(entry) === choice,
                )
                update(
                  'model',
                  !choice
                    ? null
                    : selected
                      ? { provider: selected.provider, model: selected.model }
                      : form.model,
                  true,
                )
              },
              defaultModel
                ? t('dshDefaultNamed', {
                    model: `${defaultModel.provider}/${defaultModel.model}`,
                  })
                : t('dshDefault'),
              '',
            ),
            concurrencyField(effectiveGlobalModel),
            retryCountField(),
            h('hr', {
              key: 'global-divider',
              className: 'dgc-settings-divider',
            }),
            h(
              'label',
              { className: 'dgc-field', key: 'global' },
              t('globalInstruction'),
              h('textarea', {
                value: form.globalInstruction,
                onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
                  update('globalInstruction', e.target.value),
                onBlur: () => {
                  void saverRef.current?.flush()
                },
                placeholder: t('globalPlaceholder'),
              }),
            ),
            h(
              'label',
              { className: 'dgc-check', key: 'autoHideNonGit' },
              h('input', {
                type: 'checkbox',
                checked: form.autoHideNonGit === true,
                onChange: (e) =>
                  update('autoHideNonGit', e.target.checked, true),
              }),
              t('autoHide'),
            ),
            h(
              'label',
              { className: 'dgc-check', key: 'showTokenDetails' },
              h('input', {
                type: 'checkbox',
                checked: form.showTokenDetails === true,
                onChange: (e) =>
                  update('showTokenDetails', e.target.checked, true),
              }),
              t('showTokens'),
            ),
            h(
              'label',
              { className: 'dgc-countdown-color', key: 'countdownColor' },
              h('span', null, t('countdownColor')),
              h('input', {
                type: 'color',
                value: colorOrDefault(form.countdownColor),
                'aria-label': t('countdownColor'),
                title: t('countdownColor'),
                onChange: (e) => update('countdownColor', e.target.value, true),
              }),
            ),
          ]
    return h(
      'div',
      { className: 'dgc-settings' },
      h('h3', null, t('settingsTitle')),
      tabs,
      !form
        ? h('div', { className: 'dgc-subtle' }, loadError || t('loading'))
        : h(
            'div',
            {
              className: 'dgc-tab-panel',
              role: 'tabpanel',
              id: `dgc-panel-${activeTab}`,
              'aria-labelledby': `dgc-tab-${activeTab}`,
            },
            content,
          ),
      saveError
        ? h(
            'div',
            { className: 'dgc-notice dgc-save-error', role: 'alert' },
            errorText(saveError),
          )
        : null,
      form && loadError
        ? h(
            'div',
            { className: 'dgc-notice dgc-error', role: 'alert' },
            loadError,
          )
        : null,
    )
  }

  // This slot belongs to DSH's Plugins -> bundle detail page, not the
  // session's right sidebar. The key MUST equal package.json.name.
  function CommitBundleConfig(props: { view?: string }) {
    React.useSyncExternalStore(subscribeLocale, localeSnapshot, localeSnapshot)
    const [error, setError] = React.useState<TextError | null>(null)
    if (props?.view === 'summary') return null
    return h(
      'div',
      { className: 'dgc-plugin-config' },
      h(
        'button',
        {
          type: 'button',
          className: 'dgc-reset-position',
          'aria-label': t('resetPosition'),
          title: t('resetPosition'),
          onClick: () => {
            floatingPosition.set(DEFAULT_POSITION)
            setError(null)
            void persistPosition(DEFAULT_POSITION, undefined, setError)
          },
        },
        t('resetPosition'),
      ),
      error
        ? h(
            'div',
            { className: 'dgc-notice dgc-save-error', role: 'alert' },
            errorText(error),
          )
        : null,
    )
  }

  ctx.effect(
    () =>
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register(
          {
            name: 'plugins.bundle.config',
            key: '@ibobbyts/dsh-git-commit',
            label: () => t('gitCommit'),
            inject: () => ({}),
          },
          CommitBundleConfig,
        ),
      ),
    'dsh-git-commit: plugin page',
  )
  ctx.effect(
    () =>
      ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        title: () => t('settingsTitle'),
        priority: 'extension',
      }),
    'dsh-git-commit: settings tab',
  )
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID },
          CommitSettings,
        ),
      ),
    'dsh-git-commit: settings body',
  )
  ctx.effect(
    () =>
      ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register(
          {
            name: 'shell.overlay',
            id: 'dsh-git-commit',
            order: 45,
            label: t('gitCommit'),
          },
          CommitPill,
        ),
      ),
    'dsh-git-commit: floating pill',
  )
}
export const inject = [
  'slots',
  'connection',
  'locale',
  'sidebarRight',
  'sidebarRightTabs',
]
export { apply }
