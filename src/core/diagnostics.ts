import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ContentBlock, FinishReason, TokenUsage } from '@deepseek-ai/dsh-llm'
import { details } from './errors.js'
import { createRedactor } from './message.js'

export interface ModelResponse {
  finish?: FinishReason
  usage?: TokenUsage
  blocks: () => ContentBlock[]
}

export interface DiagnosticEvent {
  operation: string
  stage: string
  reason: string
  error?: unknown
  cwd?: unknown
  sessionId?: unknown
  commitId?: number
  attempt?: number
  willRetry?: boolean
  status?: number
  count?: number
  merged?: boolean
  deleted?: boolean
  provider?: string
  model?: string
  elapsedMs?: number
  maxTokens?: number
  response?: ModelResponse
}

const identity = (value: unknown) => typeof value === 'string' && value
  ? createHash('sha256').update(value).digest('hex').slice(0, 16)
  : undefined
const code = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value)
  ? value : typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : undefined
const httpStatus = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
  ? value : undefined
const named = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_./:@-]{1,200}$/.test(value) && !value.includes('://')
  ? value : undefined

export function diagnosticReason(error: unknown, otherwise: string) {
  const { code: kind, message } = details(error)
  if (kind === 'INVALID_RESPONSE' || /\b(?:model produced an invalid response|invalid commit message)\b/i.test(message ?? ''))
    return 'invalid_response'
  if (/Commit or stash all staged, unstaged and untracked changes before merging/.test(message ?? ''))
    return 'dirty_worktree'
  if (/Finish the ongoing Git operation first/.test(message ?? '')) return 'git_operation_in_progress'
  if (/origin\/HEAD is unavailable/.test(message ?? '')) return 'default_branch_unavailable'
  if (/detached HEAD is not supported/.test(message ?? '')) return 'detached_head'
  if (/non-fast-forward/.test(message ?? '')) return 'non_fast_forward'
  if (error instanceof Error && error.name === 'AbortError') return 'aborted'
  return otherwise
}

const MAX_SEGMENT_BYTES = 8 * 1024 * 1024

/** Private, profile-local JSONL. One full diagnostic is never truncated to fit a segment. */
export class DiagnosticLog {
  private pending = Promise.resolve()
  private readonly runId = randomUUID()
  private redactor?: ReturnType<typeof createRedactor>
  private warned = false

  constructor(readonly path: string, private onWriteError: (error: unknown) => void, private maxBytes = MAX_SEGMENT_BYTES) {}

  record(event: DiagnosticEvent) {
    const time = new Date().toISOString()
    const write = this.pending.then(async () => {
      const { error, cwd, sessionId, response, provider, model, ...fields } = event
      const errorData = details(error)
      const finish = response?.finish
      const failure = finish?.kind === 'error' || finish?.kind === 'aborted' ? finish.failure : undefined
      let modelResponse
      if (response) {
        const usage = response.usage
        const facts = {
          finish: finish?.kind ?? null,
          code: code(failure?.code ?? errorData.code),
          status: httpStatus(failure?.status ?? (error as { status?: unknown } | undefined)?.status),
          providerRequestId: named(failure?.requestId),
          usage: usage && Object.fromEntries(Object.entries(usage).filter(([, value]) => typeof value === 'number' && Number.isFinite(value))),
        }
        try {
          const redact = await (this.redactor ??= createRedactor())
          const text = (value: unknown) => typeof value === 'string' ? redact(value) : undefined
          const blocks = response.blocks().map((block) => {
            switch (block.type) {
              case 'text': case 'reasoning': return { type: block.type, text: text(block.text) }
              case 'tool-call': return { type: block.type, id: named(block.id), name: text(block.name), arguments: text(block.arguments) }
              // Do not write attachments, file paths or provider-private replay data.
              default: return { type: block.type }
            }
          })
          modelResponse = { ...facts, errorMessage: text(failure?.message ?? (error === undefined ? undefined : errorData.message)), blocks }
        } catch {
          // Preserve the incident, but never fall back to unsanitized model data.
          this.redactor = undefined
          modelResponse = { ...facts, captureError: 'safe_response_capture_failed' }
        }
      }
      const line = JSON.stringify({
        time, runId: this.runId, ...fields, repositoryKey: identity(cwd), sessionKey: identity(sessionId),
        errorCode: code(errorData.code), provider: named(provider), model: named(model), modelResponse,
      }) + '\n'
      await this.append(line)
      this.warned = false
    })
    this.pending = write.catch((error) => {
      if (this.warned) return
      this.warned = true
      // Diagnostics are advisory. A full disk must not change the Git result.
      try { this.onWriteError(error) } catch { /* Host logging is also advisory. */ }
    })
    return this.pending
  }

  drain() { return this.pending }

  private async append(line: string) {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    const current = await lstat(this.path).catch((error: unknown) => {
      if (details(error).code !== 'ENOENT') throw error
    })
    if (current && !current.isFile()) throw new Error('Diagnostics path is not a regular file')
    if (current && current.size > 0 && current.size + Buffer.byteLength(line) > this.maxBytes)
      await rename(this.path, this.path + '.1')
    const file = await open(this.path, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    try {
      await file.chmod(0o600)
      await file.appendFile(line, 'utf8')
    } finally {
      await file.close()
    }
  }
}
