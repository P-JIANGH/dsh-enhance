/**
 * Memory scope resolution (design-memory §5.1): Profile vs Project, storage
 * locations, workspace/profile keys, and the effective working directory.
 *
 * All filesystem work is synchronous on purpose: tools, commands and prompt
 * registration read scope synchronously and must not start background
 * subprocesses. Everything here is pure/injectable enough to test without a
 * live DSH host.
 *
 * @module dsh-enhance/features/memory/scope
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { realPath } from '../../shared/path.js'

/** Minimal structural shape of the host's `workingDirectory` service. */
export interface WorkingDirectoryLike {
  get(session: unknown): string
  host?(session: unknown): { readonly id: string; readonly cwd: string } | undefined
}

/** Session shape this module needs (the host's Session is structurally compatible). */
export interface SessionLike {
  readonly header?: {
    readonly cwd?: string | null
  }
}

/** Result of resolving the session's effective working directory. */
export type EffectiveDirectory =
  | { readonly available: true; readonly cwd: string }
  | { readonly available: false; readonly reason: EffectiveDirectoryUnavailable }

/** Why Project Memory has no effective directory for this session. */
export type EffectiveDirectoryUnavailable =
  | 'no-original-cwd'
  | 'non-local-host'
  | 'unresolved'
  | 'service-error'

/** Result of resolving a Project scope. */
export type ProjectScope =
  | {
    readonly available: true
    /** `git` stores under the git common dir; `workspace` under $DSH_HOME data. */
    readonly kind: 'git' | 'workspace'
    /** Effective working directory used for this scope. */
    readonly cwd: string
    /** Canonical root the workspace key is derived from. */
    readonly root: string
    /** git common dir (only for `git` scopes). */
    readonly commonDir?: string
    /** Stable digest key used in markers and storage. */
    readonly workspaceKey: string
    /** Absolute path of the scope's JSON ledger. */
    readonly memoryFile: string
  }
  | { readonly available: false; readonly reason: string }

/** Result of resolving a Profile scope. */
export type ProfileScope =
  | {
    readonly available: true
    /** Original profile name from `ctx.profileContext.name`. */
    readonly profileId: string
    /** base64url(UTF-8) of the profile name; safe file component. */
    readonly profileKey: string
    /** Absolute path of the profile's JSON ledger. */
    readonly memoryFile: string
  }
  | { readonly available: false; readonly reason: string }

/** Result of locating the git common dir for a working directory. */
export type GitCommonDir =
  | { readonly status: 'found'; readonly commonDir: string }
  | { readonly status: 'none' }
  | { readonly status: 'error'; readonly reason: string }

/** Resolve the DSH home with the host's `dsh-home-paths` precedence. */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.DSH_HOME
  const selected = typeof raw === 'string' && raw.trim().length > 0 ? raw : path.join(homedir(), '.dsh')
  return path.resolve(expandHome(selected))
}

function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(homedir(), value.slice(2))
  return value
}

/** Stable lowercase SHA-256 hex of a normalized path/key string. */
function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Workspace key for a canonical git common dir or canonical non-git cwd. */
export function workspaceKeyOf(canonicalRoot: string): string {
  return sha256(canonicalRoot)
}

/**
 * Filename-safe profile key: base64url of the exact UTF-8 profile name. It only
 * contains `A-Za-z0-9_-`, so names with `../`, drive letters or dots cannot
 * traverse directories. The original name is kept as `profileId` inside.
 */
export function profileKeyOf(profileName: string): string {
  return Buffer.from(profileName, 'utf8').toString('base64url')
}

/** Path of a Profile ledger under $DSH_HOME's data category. */
export function profileMemoryFile(dshHome: string, profileKey: string): string {
  return path.join(dshHome, 'data', 'dsh-enhance', 'memory', 'profiles', `${profileKey}.json`)
}

/** Path of a non-git workspace ledger under $DSH_HOME's data category. */
export function workspaceMemoryFile(dshHome: string, workspaceKey: string): string {
  return path.join(dshHome, 'data', 'dsh-enhance', 'memory', 'workspaces', `${workspaceKey}.json`)
}

/** Path of a git Project ledger inside the repository's git common dir. */
export function gitMemoryFile(commonDir: string): string {
  return path.join(commonDir, 'dsh-enhance', 'memory.json')
}

function readGitDirFile(dotGitFile: string, ownerDir: string): { ok: true; gitDir: string } | { ok: false; reason: string } {
  let text: string
  try {
    text = readFileSync(dotGitFile, 'utf8')
  } catch {
    return { ok: false, reason: 'gitdir-file-unreadable' }
  }
  const trimmed = text.trim()
  if (!trimmed.toLowerCase().startsWith('gitdir:')) return { ok: false, reason: 'gitdir-file-invalid' }
  const target = trimmed.slice('gitdir:'.length).trim()
  if (!target) return { ok: false, reason: 'gitdir-target-empty' }
  const gitDir = path.resolve(ownerDir, target)
  try {
    if (!statSync(gitDir).isDirectory()) return { ok: false, reason: 'gitdir-not-directory' }
  } catch {
    return { ok: false, reason: 'gitdir-missing' }
  }
  return { ok: true, gitDir }
}

function resolveCommonDir(gitDir: string): { ok: true; commonDir: string } | { ok: false; reason: string } {
  const commonFile = path.join(gitDir, 'commondir')
  let target = gitDir
  if (existsSync(commonFile)) {
    let raw: string
    try {
      raw = readFileSync(commonFile, 'utf8').trim()
    } catch {
      return { ok: false, reason: 'commondir-unreadable' }
    }
    if (!raw) return { ok: false, reason: 'commondir-empty' }
    target = path.resolve(gitDir, raw)
  }
  try {
    if (!statSync(target).isDirectory()) return { ok: false, reason: 'commondir-not-directory' }
    return { ok: true, commonDir: realPath(target) }
  } catch {
    return { ok: false, reason: 'commondir-missing' }
  }
}

/**
 * Locate the git common dir for `startCwd` by walking up to the first `.git`
 * directory/file. No subprocess is spawned; linked worktrees are handled via
 * the `commondir` file inside their per-worktree git dir.
 *
 * A present-but-broken `.git` is an explicit `error` (caller must disable
 * Project Memory) rather than being mistaken for a non-git directory.
 */
export function findGitCommonDir(startCwd: string): GitCommonDir {
  let cwd: string
  try {
    if (!statSync(startCwd).isDirectory()) return { status: 'error', reason: 'cwd-not-directory' }
    cwd = realPath(startCwd)
  } catch {
    return { status: 'error', reason: 'cwd-unavailable' }
  }
  let current = cwd
  for (;;) {
    const dotGit = path.join(current, '.git')
    let stat
    try {
      stat = statSync(dotGit)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        const parent = path.dirname(current)
        if (parent === current) return { status: 'none' }
        current = parent
        continue
      }
      return { status: 'error', reason: 'git-marker-unreadable' }
    }
    if (stat.isDirectory()) {
      const resolved = resolveCommonDir(dotGit)
      return resolved.ok ? { status: 'found', commonDir: resolved.commonDir } : { status: 'error', reason: resolved.reason }
    }
    if (stat.isFile()) {
      const parsed = readGitDirFile(dotGit, current)
      if (!parsed.ok) return { status: 'error', reason: parsed.reason }
      const resolved = resolveCommonDir(parsed.gitDir)
      return resolved.ok ? { status: 'found', commonDir: resolved.commonDir } : { status: 'error', reason: resolved.reason }
    }
    return { status: 'error', reason: 'git-marker-invalid' }
  }
}

/**
 * Resolve the directory memory should use for this session.
 *
 * A session without its original project (`header.cwd` absent) never binds to
 * the host's deployment `defaultDirectory`; that directory is usually the
 * launch directory, not a project. A non-local execution host disables Project
 * Memory for the session.
 */
export function resolveEffectiveDirectory(
  session: SessionLike | undefined,
  workingDirectory?: WorkingDirectoryLike,
): EffectiveDirectory {
  const headerCwd = typeof session?.header?.cwd === 'string' ? session.header.cwd.trim() : ''
  if (!headerCwd) return { available: false, reason: 'no-original-cwd' }
  if (!workingDirectory) return { available: true, cwd: headerCwd }
  try {
    if (typeof workingDirectory.get !== 'function') return { available: false, reason: 'service-error' }
    if (typeof workingDirectory.host === 'function' && workingDirectory.host(session) !== undefined) {
      return { available: false, reason: 'non-local-host' }
    }
    const cwd = workingDirectory.get(session)
    if (typeof cwd !== 'string' || cwd.trim().length === 0) return { available: false, reason: 'unresolved' }
    return { available: true, cwd }
  } catch {
    return { available: false, reason: 'service-error' }
  }
}

/** Resolve a Profile scope from the host's `profileContext` and $DSH_HOME. */
export function resolveProfileScope(
  profileContext: { readonly name?: unknown } | undefined,
  dshHome: string = resolveDshHome(),
): ProfileScope {
  const name = profileContext?.name
  if (typeof name !== 'string' || name.trim().length === 0) {
    return { available: false, reason: 'no-profile-context' }
  }
  const profileKey = profileKeyOf(name)
  return {
    available: true,
    profileId: name,
    profileKey,
    memoryFile: profileMemoryFile(dshHome, profileKey),
  }
}

/** Options for Project scope resolution (tests inject a synthetic home). */
export interface ProjectScopeOptions {
  readonly workingDirectory?: WorkingDirectoryLike
  readonly dshHome?: string
}

/**
 * Resolve the Project scope for a session's effective working directory.
 * Git repos live under `<gitCommonDir>/dsh-enhance/memory.json`; non-git
 * directories under `$DSH_HOME/data/.../workspaces/<key>.json`; a broken git
 * marker disables Project Memory rather than falling back to the worktree.
 */
export function resolveProjectScope(session: SessionLike | undefined, options: ProjectScopeOptions = {}): ProjectScope {
  const dir = resolveEffectiveDirectory(session, options.workingDirectory)
  if (!dir.available) return { available: false, reason: dir.reason }
  const git = findGitCommonDir(dir.cwd)
  if (git.status === 'error') return { available: false, reason: `git-common-dir:${git.reason}` }
  if (git.status === 'found') {
    return {
      available: true,
      kind: 'git',
      cwd: dir.cwd,
      root: git.commonDir,
      commonDir: git.commonDir,
      workspaceKey: workspaceKeyOf(git.commonDir),
      memoryFile: gitMemoryFile(git.commonDir),
    }
  }
  const dshHome = options.dshHome ?? resolveDshHome()
  const canonicalCwd = realPath(dir.cwd)
  const workspaceKey = workspaceKeyOf(canonicalCwd)
  return {
    available: true,
    kind: 'workspace',
    cwd: canonicalCwd,
    root: canonicalCwd,
    workspaceKey,
    memoryFile: workspaceMemoryFile(dshHome, workspaceKey),
  }
}
