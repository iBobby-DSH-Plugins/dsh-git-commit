import { details } from './errors.js'
/** Git operations; no shell interpolation and no inherited Git repository overrides. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const execute = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024
const EMPTY = 'UNBORN'
const disallowedEnv =
  /^(?:GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CEILING_DIRECTORIES|NAMESPACE|CONFIG(?:_COUNT|_KEY_\d+|_VALUE_\d+)?|ENVIRONMENT|OPTIONAL_LOCKS)|GIT_TRACE.*)$/

export async function git(
  cwd: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv
    maxBuffer?: number
    timeout?: number
  } = {},
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !disallowedEnv.test(key)),
  )
  Object.assign(env, options.env ?? {})
  const { stdout } = await execute('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: options.maxBuffer ?? MAX_BUFFER,
    timeout: options.timeout ?? 60000,
    env,
    windowsHide: true,
  })
  return stdout
}

export async function repoRoot(cwd: unknown) {
  if (typeof cwd !== 'string' || !cwd.trim())
    throw new Error('A repository directory is required')
  const candidate = await realpath(resolve(cwd))
  return (await git(candidate, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')
}

/** Return null for an existing directory outside a Git working tree. Other errors are real failures. */
export async function repoRootOrNull(cwd: unknown) {
  if (typeof cwd !== 'string' || !cwd.trim()) return null
  try {
    return await repoRoot(cwd)
  } catch (error) {
    const detail = `${details(error).stderr ?? ''} ${details(error).message ?? ''}`
    if (/not a git repository/i.test(detail)) return null
    throw error
  }
}

/** Summarize a Git failure for the panel. execFile's first message line hides Git's own explanation in stderr. */
export function gitFailure(error: unknown): { reason: string; kind?: 'unsafe_directory' } {
  const { stderr, message } = details(error)
  const lines = (stderr ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (/detected dubious ownership/i.test(stderr ?? ''))
    return { kind: 'unsafe_directory', reason: 'Git refused the directory (dubious ownership; see safe.directory)' }
  const first = (prefix: string) => lines.find((line) => line.startsWith(prefix))
  return {
    reason: first('fatal:') ?? first('error:') ?? first('warning:') ?? lines[0] ?? String(message ?? error).split('\n')[0],
  }
}

export async function headSha(root: string) {
  try {
    return (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim()
  } catch {
    return EMPTY
  }
}

export async function branchName(root: string) {
  try {
    return (
      await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    ).trim()
  } catch {
    return `detached@${(await headSha(root)).slice(0, 7)}`
  }
}

export function parseNumstat(raw: string) {
  let additions = 0,
    deletions = 0,
    binary = 0
  const entries = raw.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i]
    if (!item) continue
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(item)
    if (!match) continue
    if (match[3] === '') i += 2 // -z rename/copy: old and new paths follow separately
    if (match[1] === '-' || match[2] === '-') {
      binary++
      continue
    }
    additions += Number(match[1])
    deletions += Number(match[2])
  }
  return { additions, deletions, binary }
}

async function untrackedStats(root: string, paths: string[], onFailure?: (error: unknown, count: number) => Promise<void>) {
  const names = (
    await git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...paths])
  )
    .split('\0')
    .filter(Boolean)
  let additions = 0,
    unknown = 0
  let readFailures = 0
  let firstError: unknown
  for (const name of names) {
    try {
      const data = await readFile(join(root, name))
      if (data.byteLength > 4 * 1024 * 1024 || data.includes(0)) {
        unknown++
        continue
      }
      if (data.length)
        additions +=
          data.toString('utf8').split('\n').length -
          (data[data.length - 1] === 10 ? 1 : 0)
    } catch (error) {
      if (readFailures++ === 0) firstError = error
      unknown++
    }
  }
  if (readFailures) await onFailure?.(firstError, readFailures)
  return { additions, untracked: names.length, unknown }
}

export async function defaultBranch(root: string) {
  try {
    const ref = (
      await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
    ).trim()
    return ref.startsWith('origin/') ? ref.slice('origin/'.length) : null
  } catch {
    return null
  }
}

export async function visibleStatus(
  cwd: string, exclude: string[] = [], onReadFailure?: (error: unknown, count: number) => Promise<void>,
) {
  const root = await repoRoot(cwd)
  const paths = exclude.length ? ['--', '.', ...exclude] : []
  const head = await headSha(root)
  let trackedDiff: string
  if (head === EMPTY) {
    const [staged, unstaged] = await Promise.all([
      git(root, ['diff', '--cached', '--numstat', '-z']),
      git(root, ['diff', '--numstat', '-z', ...paths]),
    ])
    trackedDiff = staged + unstaged
  } else {
    trackedDiff = await git(root, ['diff', 'HEAD', '--numstat', '-z', ...paths])
  }
  // Explicitly staged paths remain part of a staged-only commit, even if normally excluded.
  if (paths.length && head !== EMPTY) {
    const staged = await git(root, ['diff', '--cached', '--numstat', '-z'])
    if (staged) trackedDiff = staged
  }
  const tracked = parseNumstat(trackedDiff)
  const untracked = await untrackedStats(root, paths, onReadFailure)
  const staged = (await git(root, ['diff', '--cached', '--name-only', '-z']))
    .split('\0')
    .filter(Boolean).length
  const branch = await branchName(root),
    target = await defaultBranch(root)
  const attached = await git(root, ['symbolic-ref', '--quiet', 'HEAD']).then(
    () => true,
    () => false,
  )
  return {
    root,
    repo: basename(root),
    branch,
    head,
    defaultBranch: target,
    canMergeAndDelete:
      attached && !!target && branch !== target && branch !== 'main',
    // A file-mode change or an empty file can be committable with zero changed lines.
    hasChanges: !!(trackedDiff || untracked.untracked || staged),
    additions: tracked.additions + untracked.additions,
    deletions: tracked.deletions,
    binary: tracked.binary,
    untracked: untracked.untracked,
    unknownUntrackedLines: untracked.unknown,
    stagedFiles: staged,
  }
}

/** The existing real index is never modified by building a preview. */
export async function preparedSnapshot(
  root: string,
  mode: 'all' | 'staged',
  checkSelection?: (selection: { head: string; tree: string }) => void,
) {
  const head = await headSha(root)
  let temp
  let env = {}
  try {
    if (mode === 'all') {
      temp = await mkdtemp(join(tmpdir(), 'dsh-git-commit-'))
      env = { GIT_INDEX_FILE: join(temp, 'index') }
      await git(
        root,
        head === EMPTY ? ['read-tree', '--empty'] : ['read-tree', 'HEAD'],
        { env },
      )
      await git(root, ['add', '-A', '--', '.'], { env, timeout: 180000 })
    }
    const tree = (await git(root, ['write-tree'], { env })).trim()
    checkSelection?.({ head, tree })
    const [pathsRaw, numstatRaw] = await Promise.all([
      git(root, ['diff', '--cached', '--name-only', '-z'], { env }),
      git(root, ['diff', '--cached', '--numstat', '-z'], { env }),
    ])
    const paths = pathsRaw.split('\0').filter(Boolean)
    const stats = parseNumstat(numstatRaw)
    let diff
    try {
      diff = await git(
        root,
        ['diff', '--cached', '--no-ext-diff', '--no-color', '--unified=1'],
        { env },
      )
    } catch (error) {
      if (!/maxBuffer|stdout maxBuffer/i.test(String(error))) throw error
      throw new Error(
        'Git patch exceeds the 64 MiB capture limit; refusing an incomplete commit-message context',
      )
    }
    return { root, head, tree, paths, diff, clipped: false, ...stats, mode }
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true })
  }
}

/** Exclude the exact repository entry (e.g. a gitlink) and all its descendants. */
export function worktreeExclusionPathspecs(path: string) {
  const escaped = path.replace(/[*?\[\]\\]/g, '\\$&')
  // A literal prefix makes git add inspect ignored ancestors of even a negative
  // pathspec: it can stage other files and then fail. An escaped first character
  // forces glob matching from the root without widening this literal boundary.
  const pattern = ':(top,exclude,glob)' + (escaped.startsWith('\\') ? escaped : '\\' + escaped)
  return [pattern, pattern + '/**']
}

/** Git reports untracked embedded worktrees as directory entries (a trailing slash). */
export async function untrackedWorktreeExclusions(root: string) {
  const raw = await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
  return raw.split('\0').filter((name) => name.endsWith('/'))
    .flatMap((name) => worktreeExclusionPathspecs(name.slice(0, -1)))
}

export async function plannedMode(root: string) {
  const names = await git(root, ['diff', '--cached', '--name-only', '-z'])
  return names.length ? 'staged' : 'all'
}

/** Apply the already selected tree, without doing any fallible result readback. */
export async function writePreparedCommit(snapshot: GitSnapshot, message: string, signal?: AbortSignal) {
  const { root, mode, tree, head } = snapshot
  if ((await headSha(root)) !== head)
    throw new Error('HEAD moved while the commit message was generated')
  if (mode === 'all') {
    if ((await plannedMode(root)) !== 'all')
      throw new Error('Files were staged while the commit was being prepared')
    const current = await preparedSnapshot(root, 'all')
    if (current.tree !== tree)
      throw new Error(
        'Working tree changed while the commit message was generated',
      )
    await git(root, ['add', '-A', '--', '.'], { timeout: 180000 })
  }
  const currentTree = (await git(root, ['write-tree'])).trim()
  if (currentTree !== tree)
    throw new Error('Git index changed while the commit was being prepared')
  if ((await headSha(root)) !== head)
    throw new Error('HEAD moved before committing')
  signal?.throwIfAborted()
  await git(root, ['commit', '-m', message], { timeout: 180000 })
}

/** Read back a Git commit that has already succeeded; safe to repeat without mutating Git. */
export async function readCommitResult(snapshot: GitSnapshot, message: string, onFallback?: (error: unknown) => Promise<void>) {
  const { root, mode } = snapshot
  const hash = (await git(root, ['rev-parse', 'HEAD'])).trim()
  const actualMessage = (
    await git(root, ['log', '-1', '--format=%B', hash]).catch(async (error) => { await onFallback?.(error); return message })
  ).trim()
  const rawStats = await git(root, [
    'show',
    '--root',
    '--numstat',
    '-z',
    '--format=',
    hash,
  ]).catch(async (error) => { await onFallback?.(error); return null })
  const stats =
    rawStats === null
      ? { additions: snapshot.additions, deletions: snapshot.deletions }
      : parseNumstat(rawStats)
  return {
    success: true,
    status: 'success' as const,
    scope: mode,
    additions: stats.additions,
    deletions: stats.deletions,
    message: actualMessage,
    hash: hash.slice(0, 7),
    fullHash: hash,
  }
}

export async function commitPrepared(snapshot: GitSnapshot, message: string) {
  await writePreparedCommit(snapshot, message)
  return readCommitResult(snapshot, message)
}

export { EMPTY as UNBORN_HEAD }

export type GitSnapshot = Awaited<ReturnType<typeof preparedSnapshot>>
