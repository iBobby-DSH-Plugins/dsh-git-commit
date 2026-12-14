import { readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, basename } from 'node:path'
import type { GitRepositoryEntry, GitScanErrorKind } from '../protocol.js'
import { git, repoRoot, worktreeExclusionPathspecs, gitFailure } from './git.js'

export function childPath(directory: string, target: string) {
  const path = relative(directory, target)
  return path && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
    ? path.split(sep).join('/')
    : null
}

export interface WorkspaceScan {
  children: GitRepositoryEntry[]
  /** Non-selectable worktrees and pruned directories that grouped staging must not cross. */
  boundaries: string[]
  error?: string
  /** Recognized cause and path of `error`, so clients can show a localized hint. */
  errorKind?: GitScanErrorKind
  errorPath?: string
}

/** A directory walk anchored at the real cwd. Git confirms each .git candidate. */
export async function scanWorkspace(
  directory: string, ignoredDirs: readonly string[], onError?: (firstError: unknown, count: number) => Promise<void>,
): Promise<WorkspaceScan> {
  const ignored = new Set(ignoredDirs)
  const children: GitRepositoryEntry[] = []
  const boundaries: string[] = []
  const pending = [directory]
  let firstError: string | undefined
  let firstKind: GitScanErrorKind | undefined
  let firstPath: string | undefined
  let firstCause: unknown
  let failures = 0
  const fail = (path: string, error: unknown) => {
    if (failures++ !== 0) return
    const failure = gitFailure(error)
    firstCause = error
    firstKind = failure.kind
    firstPath = childPath(directory, path) ?? '.'
    firstError = firstPath + ': ' + failure.reason
  }
  while (pending.length) {
    const path = pending.pop()!
    try {
      const entries = await readdir(path, { withFileTypes: true })
      const marker = path !== directory && entries.find((entry) => entry.name === '.git')
      if (marker) {
        boundaries.push(path)
        if (!(marker.isFile() || marker.isDirectory())) continue
        const root = await realpath(await repoRoot(path))
        if (root !== path) continue
        const [gitDir, commonDir, superproject] = await Promise.all([
          git(path, ['rev-parse', '--absolute-git-dir']),
          git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
          git(path, ['rev-parse', '--show-superproject-working-tree']),
        ])
        if (gitDir !== commonDir || superproject.trim()) continue
        children.push({ root, name: basename(root), relativePath: childPath(directory, root)! })
      }
      for (const entry of entries) {
        if (entry.name === '.git' || !entry.isDirectory()) continue
        const child = join(path, entry.name)
        if (ignored.has(entry.name)) boundaries.push(child)
        else pending.push(child)
      }
    } catch (error) {
      fail(path, error)
    }
  }
  if (failures) await onError?.(firstCause, failures)
  children.sort((a, b) => a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0)
  const failure = firstError === undefined ? {} : {
    error: failures > 1 ? firstError + ' (+' + (failures - 1) + ')' : firstError,
    ...(firstKind ? { errorKind: firstKind, errorPath: firstPath } : {}),
  }
  return {
    children,
    boundaries,
    ...failure,
  }
}

export function nestedPathspecs(root: string, boundaries: string[]) {
  const paths = new Set(boundaries.map((target) => childPath(root, target)))
  paths.delete(null)
  return Array.from(paths).flatMap((path) => {
    if (!path) return []
    for (let index = path.indexOf('/'); index !== -1; index = path.indexOf('/', index + 1))
      if (paths.has(path.slice(0, index))) return [] // A parent exclusion already covers it.
    return worktreeExclusionPathspecs(path)
  })
}
