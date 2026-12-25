/**
 * Read-only memory snapshot used by UI list/doctor/diagnostic surfaces and as
 * the scoped view source for overview/read: resolve Profile + Project scopes,
 * load each ledger fail-closed, enforce the per-scope budget, and render views
 * from a single consistent read.
 *
 * @module dsh-enhance/features/memory/snapshot
 */

import { SCOPE_BLOCK_MAX_CHARS, loadLedger, type MemoryLedger } from './store.js'
import {
  resolveProfileScope, resolveProjectScope,
  type ProjectScope, type ProfileScope, type SessionLike, type WorkingDirectoryLike,
} from './scope.js'
import { activeWorkIdAt, boulderRootOf } from './boulder-ref.js'
import {
  fitsScopeBudget, renderMemoryBlock, viewFitsScopeBudget,
  type RenderedMemoryBlock, type RenderMemoryInput, type ScopeViewStatus,
} from './render.js'

/** Error statuses a scope can carry in a snapshot. */
export type ScopeErrorStatus = Exclude<ScopeViewStatus, 'available' | 'empty'>

/** Why a scope is unavailable / failed closed. */
export interface ScopeError {
  status: ScopeErrorStatus
  reason: string
}

/** Profile half of a snapshot. */
export interface ProfileSnapshot {
  scope: ProfileScope
  ledger?: MemoryLedger
  error?: ScopeError
}

/** Project half of a snapshot. */
export interface ProjectSnapshot {
  scope: ProjectScope
  ledger?: MemoryLedger
  error?: ScopeError
  /** Active work id stream from the boulder root (header.cwd), if any. */
  activeStream?: string
}

/** One read-only snapshot used for one diagnostic/pull-view render. */
export interface MemorySnapshot {
  profile: ProfileSnapshot
  project: ProjectSnapshot
  block: RenderedMemoryBlock
  /** True when at least one scope rendered with available content. */
  hasContent: boolean
}

/** Inputs for {@link readMemorySnapshot}. */
export interface SnapshotOptions {
  session: SessionLike
  profileContext?: { readonly name?: unknown }
  workingDirectory?: WorkingDirectoryLike
  dshHome?: string
  now?: number
}

function mapLoadCode(code: 'corrupt' | 'unknown-schema' | 'invalid' | 'unreadable'): ScopeErrorStatus {
  if (code === 'corrupt') return 'corrupt'
  if (code === 'unknown-schema') return 'unknown-schema'
  if (code === 'invalid') return 'invalid'
  return 'unavailable'
}

/** Load both scopes and render the current memory block with fail-closed budgets. */
export function readMemorySnapshot(options: SnapshotOptions): MemorySnapshot {
  const now = options.now ?? Date.now()
  const profileScope = resolveProfileScope(options.profileContext, options.dshHome)
  const projectScope = resolveProjectScope(options.session, {
    workingDirectory: options.workingDirectory,
    dshHome: options.dshHome,
  })

  const profile: ProfileSnapshot = { scope: profileScope }
  const project: ProjectSnapshot = { scope: projectScope }

  if (!profileScope.available) {
    profile.error = { status: 'disabled', reason: profileScope.reason }
  } else {
    const loaded = loadLedger(profileScope.memoryFile, 'profile', { now, profileId: profileScope.profileId })
    if (loaded.ok) profile.ledger = loaded.ledger
    else profile.error = { status: mapLoadCode(loaded.code), reason: loaded.reason }
  }

  if (!projectScope.available) {
    project.error = { status: 'disabled', reason: projectScope.reason }
  } else {
    const loaded = loadLedger(projectScope.memoryFile, 'project', { now })
    if (loaded.ok) project.ledger = loaded.ledger
    else project.error = { status: mapLoadCode(loaded.code), reason: loaded.reason }
    const root = boulderRootOf(options.session)
    const active = activeWorkIdAt(root)
    if (active !== undefined) project.activeStream = active
  }

  const profileLedger = profile.error ? undefined : profile.ledger
  const projectLedger = project.error ? undefined : project.ledger

  // Stored data (including derived annotations against the other scope) must
  // fit the worst-case injectable stream combination; hand-edited overflow
  // fails closed for that scope only.
  if (profileLedger && !fitsScopeBudget(profileLedger, projectLedger)) {
    profile.error = { status: 'oversize', reason: `profile memory exceeds ${SCOPE_BLOCK_MAX_CHARS} chars at worst stream` }
  }
  if (projectLedger && !fitsScopeBudget(projectLedger, profileLedger)) {
    project.error = { status: 'oversize', reason: `project memory exceeds ${SCOPE_BLOCK_MAX_CHARS} chars at worst stream` }
  }

  const buildInput = (): RenderMemoryInput => {
    const profileId = profileScope.available ? profileScope.profileId : undefined
    const workspaceKey = projectScope.available ? projectScope.workspaceKey : undefined
    const profileInput: RenderMemoryInput['profile'] = profile.error
      ? { status: profile.error.status, ...(profileId ? { profileId } : {}) }
      : profile.ledger
        ? { ledger: profile.ledger, ...(profileId ? { profileId } : {}) }
        : { status: 'disabled', ...(profileId ? { profileId } : {}) }
    const projectInput: RenderMemoryInput['project'] = project.error
      ? { status: project.error.status, ...(workspaceKey ? { workspaceKey } : {}) }
      : project.ledger
        ? {
          ledger: project.ledger,
          ...(workspaceKey ? { workspaceKey } : {}),
          ...(projectScope.available ? { repo: projectScope.root } : {}),
          ...(project.activeStream ? { activeStream: project.activeStream } : {}),
        }
        : { status: 'disabled', ...(workspaceKey ? { workspaceKey } : {}) }
    return { profile: profileInput, project: projectInput }
  }

  let block = renderMemoryBlock(buildInput())
  let changed = false
  if (block.body.profile.status === 'available' && !viewFitsScopeBudget(block.body.profile)) {
    profile.error = { status: 'oversize', reason: `rendered profile block exceeds ${SCOPE_BLOCK_MAX_CHARS} chars` }
    changed = true
  }
  if (block.body.project.status === 'available' && !viewFitsScopeBudget(block.body.project)) {
    project.error = { status: 'oversize', reason: `rendered project block exceeds ${SCOPE_BLOCK_MAX_CHARS} chars` }
    changed = true
  }
  if (changed) block = renderMemoryBlock(buildInput())

  const hasContent = block.body.profile.status === 'available' || block.body.project.status === 'available'
  return { profile, project, block, hasContent }
}
