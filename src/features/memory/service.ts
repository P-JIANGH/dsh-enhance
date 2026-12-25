/**
 * Memory runtime orchestration for model tools and human commands: resolve the
 * session's scopes, lock applicable ledger files, load inside the lock, apply a
 * pure `layers.ts` mutation, save atomically. This module is the only place
 * memory tools/commands persist ledgers.
 *
 * @module dsh-enhance/features/memory/service
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  appendHandoff, approveCandidate, candidateTopics, currentExpectToken, decideTopic, editCanon,
  evaluateCandidateConflicts, forgetHandoff, forgetStream, forgetTopic, proposeCanon, proposeTopic,
  rejectCandidate, resolveKeepCanon, resolveOverwriteCanon,
  type AppendHandoffInput, type ApproveValue, type CanonEditInput, type CanonEditValue, type DecideValue,
  type LayerFailure,
} from './layers.js'
import { MemoryLockError, withMemoryLocks } from './lock.js'
import { boulderRootOf, resolveDefaultStream } from './boulder-ref.js'
import {
  resolveProfileScope, resolveProjectScope,
  type ProjectScope, type ProfileScope, type SessionLike, type WorkingDirectoryLike,
} from './scope.js'
import {
  HANDOFF_KEEP, isValidSlug, loadLedger, saveLedger,
  type CanonConflictItem, type HandoffEntry, type MemoryLedger, type MemoryProposal, type MemorySource,
} from './store.js'
import { readMemorySnapshot } from './snapshot.js'
import type { RenderedScope, ScopeViewStatus } from './render.js'

/** Minimal agent shape used by memory tools and commands. */
export interface SessionAgent {
  readonly session?: SessionLike & {
    readonly header?: {
      readonly cwd?: string | null
      readonly id?: string | readonly string[]
      readonly origin?: string
      readonly delegationDepth?: number
    }
  }
}

/** Unified failure of a memory operation (code + human text). */
export interface MemoryOpFailure {
  readonly ok: false
  readonly code: string
  readonly error: string
  readonly details?: unknown
}

/** Result of a memory operation. */
export type MemoryOpResult<T> = { readonly ok: true; readonly value: T } | MemoryOpFailure

function opFailure(code: string, error: string, details?: unknown): MemoryOpFailure {
  return details === undefined ? { ok: false, code, error } : { ok: false, code, error, details }
}

function layerFailure(failure: LayerFailure): MemoryOpFailure {
  return opFailure(failure.code, failure.message, failure.details)
}

function runOp<T>(fn: () => MemoryOpResult<T>): MemoryOpResult<T> {
  try {
    return fn()
  } catch (error) {
    if (error instanceof MemoryLockError) return opFailure(error.code, error.message)
    return opFailure('MEMORY_IO', error instanceof Error ? error.message : String(error))
  }
}

interface RuntimeVariables {
  readonly profileContext?: { readonly name?: unknown }
  readonly get?: (name: string) => unknown
}

function runtimeVars(ctx: Context): RuntimeVariables {
  return ctx as unknown as RuntimeVariables
}

function profileContextOf(ctx: Context): { readonly name?: unknown } | undefined {
  return runtimeVars(ctx).profileContext
}

function workingDirectoryOf(ctx: Context): WorkingDirectoryLike | undefined {
  const vars = runtimeVars(ctx)
  const raw = typeof vars.get === 'function' ? vars.get('workingDirectory') : undefined
  return raw && typeof (raw as WorkingDirectoryLike).get === 'function'
    ? raw as WorkingDirectoryLike
    : undefined
}

interface ScopeSet {
  readonly profile: ProfileScope
  readonly project: ProjectScope
}

function resolveScopes(ctx: Context, agent: SessionAgent | undefined): ScopeSet {
  return {
    profile: resolveProfileScope(profileContextOf(ctx)),
    project: resolveProjectScope(agent?.session, { workingDirectory: workingDirectoryOf(ctx) }),
  }
}

function sessionIdOf(agent: SessionAgent | undefined): string {
  const id = agent?.session?.header?.id
  return typeof id === 'string' && id.length > 0 ? id : 'session'
}

function profileScopeError(scope: ProfileScope & { available: false }): MemoryOpFailure {
  return opFailure('MEMORY_PROFILE_UNAVAILABLE', `profile memory unavailable: ${scope.reason}`)
}

function projectScopeError(scope: ProjectScope & { available: false }): MemoryOpFailure {
  return opFailure('MEMORY_PROJECT_UNAVAILABLE', `project memory unavailable: ${scope.reason}`)
}

type LedgerLoad = { readonly ledger: MemoryLedger | null } | MemoryOpFailure

function isOpFailure(value: unknown): value is MemoryOpFailure {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false
}

/** Load an available Profile ledger fail-closed; unavailable profile = null. */
function loadProfileForGate(scope: ProfileScope, now: number): LedgerLoad {
  if (!scope.available) return { ledger: null }
  const loaded = loadLedger(scope.memoryFile, 'profile', { now, profileId: scope.profileId })
  if (!loaded.ok) {
    return opFailure(`MEMORY_PROFILE_${loaded.code.toUpperCase()}`, `profile memory ${loaded.code}: ${loaded.reason}`)
  }
  return { ledger: loaded.ledger }
}

/** Load an available Project ledger fail-closed (missing = empty). */
function loadProjectForGate(scope: ProjectScope, now: number): LedgerLoad {
  if (!scope.available) return { ledger: null }
  const loaded = loadLedger(scope.memoryFile, 'project', { now })
  if (!loaded.ok) {
    return opFailure(`MEMORY_PROJECT_${loaded.code.toUpperCase()}`, `project memory ${loaded.code}: ${loaded.reason}`)
  }
  return { ledger: loaded.ledger }
}

/** Best-effort Profile read (used for non-authoritative preview/budget context). */
function loadProfileBestEffort(scope: ProfileScope, now: number): MemoryLedger | null {
  if (!scope.available) return null
  const loaded = loadLedger(scope.memoryFile, 'profile', { now, profileId: scope.profileId })
  return loaded.ok ? loaded.ledger : null
}

// ---- model tool operations ----

/** Input for appending a memory handoff. */
export interface HandoffToolInput {
  summary: string
  next: string
  open?: string
  stream?: string
  conflictsWith?: string[]
}

/** Result of a handoff tool call. */
export interface HandoffToolValue {
  id: string
  seq: number
  stream: string
  evictedIds: string[]
}

/**
 * Append a Project handoff for the model (origin=model). The default stream is
 * the boulder `active_work_id` at `header.cwd`, else `main`.
 */
export function appendProjectHandoff(
  ctx: Context,
  agent: SessionAgent | undefined,
  input: HandoffToolInput,
  options: { now?: number } = {},
): MemoryOpResult<HandoffToolValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    if (!scopes.profile.available) { /* Profile may be unavailable; Project still works. */ }
    if (!scopes.project.available) return projectScopeError(scopes.project)
    const projectScope = scopes.project
    const root = boulderRootOf(agent?.session)
    const stream = input.stream !== undefined ? input.stream : resolveDefaultStream(root)
    const files = [projectScope.memoryFile, ...(scopes.profile.available ? [scopes.profile.memoryFile] : [])]
    return withMemoryLocks(files, (): MemoryOpResult<HandoffToolValue> => {
      const project = loadProjectForGate(projectScope, now)
      if (isOpFailure(project)) return project
      if (!project.ledger) return projectScopeError({ available: false, reason: 'unavailable' })
      const profileLedger = loadProfileBestEffort(scopes.profile, now)
      const payload: AppendHandoffInput = {
        stream,
        sessionId: sessionIdOf(agent),
        summary: input.summary,
        next: input.next,
        ...(input.open !== undefined ? { open: input.open } : {}),
        ...(input.conflictsWith !== undefined ? { conflictsWith: input.conflictsWith } : {}),
      }
      const result = appendHandoff(project.ledger, payload, { now, origin: 'model', otherLedger: profileLedger })
      if (!result.ok) return layerFailure(result)
      saveLedger(projectScope.memoryFile, result.ledger)
      return { ok: true, value: {
        id: result.value.entry.id,
        seq: result.value.entry.seq,
        stream: result.value.entry.stream,
        evictedIds: result.value.evictedIds,
      } }
    })
  })
}

/** Input for the model proposal tool. */
export type ProposeMemoryInput =
  | { layer: 'topic'; topic: string; text: string }
  | { layer: 'canon'; topics: string[]; text: string }

/** Result of creating a candidate. */
export interface ProposalToolValue {
  id: string
  layer: 'topic' | 'canon'
  scope: 'project'
  conflict: boolean
  conflictItems: CanonConflictItem[]
  guidance: string
}

/** Create a Project candidate (model proposal). Never writes current/canon. */
export function proposeMemory(
  ctx: Context,
  agent: SessionAgent | undefined,
  input: ProposeMemoryInput,
  options: { now?: number } = {},
): MemoryOpResult<ProposalToolValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    if (!scopes.project.available) return projectScopeError(scopes.project)
    const projectScope = scopes.project
    const files = [projectScope.memoryFile, ...(scopes.profile.available ? [scopes.profile.memoryFile] : [])]
    return withMemoryLocks(files, (): MemoryOpResult<ProposalToolValue> => {
      const project = loadProjectForGate(projectScope, now)
      if (isOpFailure(project)) return project
      if (!project.ledger) return projectScopeError({ available: false, reason: 'unavailable' })
      const profileLedger = loadProfileBestEffort(scopes.profile, now)
      const source = { kind: 'model_proposal', sessionId: sessionIdOf(agent) }
      const result = input.layer === 'topic'
        ? proposeTopic(project.ledger, { topic: input.topic, text: input.text, source }, { now, otherLedger: profileLedger })
        : proposeCanon(project.ledger, { topics: input.topics, text: input.text, source }, { now, otherLedger: profileLedger })
      if (!result.ok) return layerFailure(result)
      saveLedger(projectScope.memoryFile, result.ledger)
      const proposal = result.value.proposal
      const items = proposal.conflict?.items ?? []
      return { ok: true, value: {
        id: result.value.id,
        layer: input.layer,
        scope: 'project',
        conflict: items.length > 0,
        conflictItems: items,
        guidance: `/memory show ${result.value.id}`,
      } }
    })
  })
}

/** One candidate entry in the memory list view. */
export interface MemoryCandidateView {
  id: string
  layer: 'topic' | 'canon'
  scope: 'profile' | 'project'
  topics: string[]
  text: string
  conflict: boolean
  status: 'candidate'
}

/** Read-only memory list view. */
export interface MemoryListView {
  workspaceKey: string | null
  root: string | null
  memoryFile: string | null
  profileStatus: ScopeViewStatus
  projectStatus: ScopeViewStatus
  profileIssue?: string
  projectIssue?: string
  profile: RenderedScope
  project: RenderedScope
  candidates: MemoryCandidateView[]
  streamHandoffs?: HandoffEntry[]
}

/**
 * Read-only list for the model: current effective scopes, rendered views,
 * pending candidates with live conflict flags, and an optional arbitrary
 * explicit Project stream's latest N handoffs.
 */
export function listMemory(
  ctx: Context,
  agent: SessionAgent | undefined,
  options: { now?: number; stream?: string } = {},
): MemoryOpResult<MemoryListView> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    if (options.stream !== undefined && !isValidSlug(options.stream)) {
      return opFailure('INVALID_INPUT', 'stream must be a valid slug')
    }
    const scopes = resolveScopes(ctx, agent)
    const snapshot = readMemorySnapshot({
      session: agent?.session ?? {},
      profileContext: profileContextOf(ctx),
      ...(workingDirectoryOf(ctx) ? { workingDirectory: workingDirectoryOf(ctx) } : {}),
      now,
    })
    const profileLedger = snapshot.profile.error && !snapshot.profile.ledger ? null : snapshot.profile.ledger ?? null
    const projectLedger = snapshot.project.error && !snapshot.project.ledger ? null : snapshot.project.ledger ?? null
    const candidates: MemoryCandidateView[] = []
    const consider = (ledger: MemoryLedger | null, other: MemoryLedger | null): void => {
      if (!ledger) return
      for (const [id, proposal] of Object.entries(ledger.proposals)) {
        if (proposal.status !== 'candidate') continue
        const topics = proposal.layer === 'topic' ? [proposal.topic] : [...proposal.topics]
        candidates.push({
          id, layer: proposal.layer, scope: ledger.scope, topics, text: proposal.text,
          conflict: evaluateCandidateConflicts(ledger, proposal, other).length > 0,
          status: 'candidate',
        })
      }
    }
    consider(profileLedger, null)
    consider(projectLedger, profileLedger)
    let streamHandoffs: HandoffEntry[] | undefined
    if (options.stream !== undefined) {
      if (!scopes.project.available) return projectScopeError(scopes.project)
      if (snapshot.project.error || !projectLedger) {
        return opFailure('MEMORY_PROJECT_UNAVAILABLE', `project memory unavailable: ${snapshot.project.error?.reason ?? 'unknown'}`)
      }
      streamHandoffs = projectLedger.handoffs
        .filter(handoff => handoff.stream === options.stream)
        .sort((a, b) => a.seq - b.seq)
        .slice(-HANDOFF_KEEP)
        .map(handoff => ({ ...handoff }))
    }
    return { ok: true, value: {
      workspaceKey: scopes.project.available ? scopes.project.workspaceKey : null,
      root: scopes.project.available ? scopes.project.root : null,
      memoryFile: scopes.project.available ? scopes.project.memoryFile : null,
      profileStatus: snapshot.block.body.profile.status,
      projectStatus: snapshot.block.body.project.status,
      ...(snapshot.profile.error ? { profileIssue: snapshot.profile.error.reason } : {}),
      ...(snapshot.project.error ? { projectIssue: snapshot.project.error.reason } : {}),
      profile: snapshot.block.body.profile,
      project: snapshot.block.body.project,
      candidates,
      ...(streamHandoffs !== undefined ? { streamHandoffs } : {}),
    } }
  })
}

// ---- pull model: compact overview + selective read (design-memory v4 §6) ----

/** Maximum canon topic names listed per scope in an overview. */
export const MEMORY_OVERVIEW_CANON_TOPICS_MAX = 32
/** Per-call character budget for read entries (sum of compact JSON entry sizes). */
export const MEMORY_READ_MAX_CHARS = 4000
/** Default and maximum entries per read page. */
export const MEMORY_READ_PAGE_DEFAULT = 10
export const MEMORY_READ_PAGE_MAX = 20

/** Compact index for one scope: names/counts only, never entry text. */
export interface MemoryOverviewScope {
  status: ScopeViewStatus
  canonRevision: number | null
  canonClauseCount: number
  canonTopics: string[]
  canonTopicsTruncated?: boolean
  topics: string[]
  handoffCount: number
  handoffStreams: Array<{ id: string; count: number; latestSeq: number }>
}

/** `dsh_enhance_memory_overview` value. */
export interface MemoryOverviewValue {
  profileId: string | null
  workspaceKey: string | null
  root: string | null
  profileStatus: ScopeViewStatus
  projectStatus: ScopeViewStatus
  profileIssue?: string
  projectIssue?: string
  profile: MemoryOverviewScope
  project: MemoryOverviewScope & { activeStream: string | null }
  candidateCount: number
}

function overviewScope(view: RenderedScope): MemoryOverviewScope {
  const canonTopics = [...new Set((view.canon?.clauses ?? []).flatMap(clause => clause.topics))].sort()
  const truncated = canonTopics.length > MEMORY_OVERVIEW_CANON_TOPICS_MAX
  const handoffStreams = (view.streams ?? []).map(stream => ({ ...stream }))
  return {
    status: view.status,
    canonRevision: view.canon?.revision ?? null,
    canonClauseCount: view.canon?.clauses.length ?? 0,
    canonTopics: canonTopics.slice(0, MEMORY_OVERVIEW_CANON_TOPICS_MAX),
    ...(truncated ? { canonTopicsTruncated: true } : {}),
    topics: (view.topics ?? []).map(topic => topic.topic),
    handoffCount: handoffStreams.reduce((total, stream) => total + stream.count, 0),
    handoffStreams,
  }
}

/**
 * Small index for the model: scope status, canon revisions/counts/topic names,
 * active topic names, handoff stream names/counts and pending-candidate count.
 * Contains no entry text, ids or history, and never writes.
 */
export function overviewMemory(
  ctx: Context,
  agent: SessionAgent | undefined,
  options: { now?: number } = {},
): MemoryOpResult<MemoryOverviewValue> {
  return runOp(() => {
    const listed = listMemory(ctx, agent, options)
    if (!listed.ok) return listed
    const { value } = listed
    const activeStream = value.projectStatus === 'disabled' || value.projectStatus === 'unavailable'
      ? null
      : resolveDefaultStream(boulderRootOf(agent?.session))
    return { ok: true, value: {
      profileId: value.profile.profileId ?? null,
      workspaceKey: value.workspaceKey,
      root: value.root,
      profileStatus: value.profileStatus,
      projectStatus: value.projectStatus,
      ...(value.profileIssue ? { profileIssue: value.profileIssue } : {}),
      ...(value.projectIssue ? { projectIssue: value.projectIssue } : {}),
      profile: overviewScope(value.profile),
      project: { ...overviewScope(value.project), activeStream },
      candidateCount: value.candidates.length,
    } }
  })
}

/** One selective-read result entry: only current effective data, never candidates/history. */
export type MemoryReadEntry =
  | {
    layer: 'canon'; scope: 'profile' | 'project'; canonRevision: number
    id: string; topics: string[]; text: string
    overridesProfile?: string[]; overriddenByProject?: string[]
  }
  | {
    layer: 'topic'; scope: 'profile' | 'project'; topic: string
    id: string; text: string; conflictsWith?: CanonConflictItem[]
  }
  | {
    layer: 'handoff'; scope: 'profile' | 'project'
    id: string; seq: number; stream: string; summary: string; next: string; open?: string
  }

/** Scope/layer selectors accepted by {@link readMemory}. */
export type MemoryReadLayer = MemoryReadEntry['layer']

/** Selectors for `dsh_enhance_memory_read`. */
export interface MemoryReadOptions {
  now?: number
  scope?: 'profile' | 'project' | 'all'
  layer?: 'all' | MemoryReadLayer
  topics?: string[]
  ids?: string[]
  stream?: string
  cursor?: number
  limit?: number
}

/** `dsh_enhance_memory_read` value: bounded page of matching current entries. */
export interface MemoryReadValue {
  workspaceKey: string | null
  root: string | null
  profileStatus: ScopeViewStatus
  projectStatus: ScopeViewStatus
  profileIssue?: string
  projectIssue?: string
  cursor: number
  limit: number
  matchedCount: number
  entries: MemoryReadEntry[]
  nextCursor?: number
}

const READ_LAYERS: readonly MemoryReadLayer[] = ['canon', 'topic', 'handoff']

function readTopics(list: MemoryListView): MemoryReadEntry[] {
  const out: MemoryReadEntry[] = []
  for (const scope of ['project', 'profile'] as const) {
    const view = scope === 'project' ? list.project : list.profile
    for (const topic of view.topics ?? []) {
      out.push({
        layer: 'topic', scope, topic: topic.topic, id: topic.id, text: topic.text,
        ...(topic.conflictsWith ? { conflictsWith: topic.conflictsWith.map(item => ({
          scope: item.scope, canonRevision: item.canonRevision, clauseIds: [...item.clauseIds],
        })) } : {}),
      })
    }
  }
  return out
}

function readCanon(list: MemoryListView): MemoryReadEntry[] {
  const out: MemoryReadEntry[] = []
  for (const scope of ['project', 'profile'] as const) {
    const view = scope === 'project' ? list.project : list.profile
    const canon = view.canon
    if (!canon) continue
    for (const clause of canon.clauses) {
      out.push({
        layer: 'canon', scope, canonRevision: canon.revision, id: clause.id,
        topics: [...clause.topics], text: clause.text,
        ...(clause.overridesProfile ? { overridesProfile: [...clause.overridesProfile] } : {}),
        ...(clause.overriddenByProject ? { overriddenByProject: [...clause.overriddenByProject] } : {}),
      })
    }
  }
  return out
}

function readHandoffs(list: MemoryListView, explicitStream: string | undefined): MemoryReadEntry[] {
  const out: MemoryReadEntry[] = []
  const projectRaw = explicitStream !== undefined ? list.streamHandoffs ?? [] : list.project.handoffs ?? []
  const map = (scope: 'profile' | 'project') => (handoff: {
    id: string; seq: number; stream: string; summary: string; next: string; open?: string
  }): MemoryReadEntry => ({
    layer: 'handoff', scope, id: handoff.id, seq: handoff.seq, stream: handoff.stream,
    summary: handoff.summary, next: handoff.next, ...(handoff.open !== undefined ? { open: handoff.open } : {}),
  })
  const toEntry = map('project')
  for (const handoff of projectRaw) out.push(toEntry(handoff))
  const profileRaw = explicitStream !== undefined && explicitStream !== 'main' ? [] : list.profile.handoffs ?? []
  for (const handoff of profileRaw) out.push(map('profile')(handoff))
  return out
}

function validateReadOptions(options: MemoryReadOptions): {
  scope: 'profile' | 'project' | 'all'; layer: 'all' | MemoryReadLayer
  topics?: string[]; ids?: string[]; stream?: string; cursor: number; limit: number
} | MemoryOpFailure {
  const scope = options.scope ?? 'all'
  if (scope !== 'all' && scope !== 'profile' && scope !== 'project') return opFailure('INVALID_INPUT', 'scope must be profile, project or all')
  const layer = options.layer ?? 'all'
  if (layer !== 'all' && !READ_LAYERS.includes(layer)) return opFailure('INVALID_INPUT', 'layer must be canon, topic, handoff or all')
  if (options.topics !== undefined) {
    if (!Array.isArray(options.topics) || options.topics.length === 0 || options.topics.length > 32 || options.topics.some(topic => !isValidSlug(topic))) {
      return opFailure('INVALID_INPUT', 'topics must be 1..32 valid slugs')
    }
  }
  if (options.ids !== undefined) {
    if (!Array.isArray(options.ids) || options.ids.length === 0 || options.ids.length > 32
      || options.ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > 128)) {
      return opFailure('INVALID_INPUT', 'ids must be 1..32 non-empty strings (max 128 chars each)')
    }
  }
  if (options.stream !== undefined && !isValidSlug(options.stream)) return opFailure('INVALID_INPUT', 'stream must be a valid slug')
  const cursor = options.cursor ?? 0
  if (!Number.isInteger(cursor) || cursor < 0) return opFailure('INVALID_INPUT', 'cursor must be an integer >= 0')
  const limit = options.limit ?? MEMORY_READ_PAGE_DEFAULT
  if (!Number.isInteger(limit) || limit < 1 || limit > MEMORY_READ_PAGE_MAX) {
    return opFailure('INVALID_INPUT', `limit must be an integer 1..${MEMORY_READ_PAGE_MAX}`)
  }
  return {
    scope, layer, cursor, limit,
    ...(options.topics !== undefined ? { topics: [...new Set(options.topics)] } : {}),
    ...(options.ids !== undefined ? { ids: [...new Set(options.ids)] } : {}),
    ...(options.stream !== undefined ? { stream: options.stream } : {}),
  }
}

function matchesReadFilter(entry: MemoryReadEntry, topics: readonly string[] | undefined, ids: readonly string[] | undefined): boolean {
  if (ids && !ids.includes(entry.id)) return false
  if (topics) {
    if (entry.layer === 'handoff') return false
    if (entry.layer === 'topic' && !topics.includes(entry.topic)) return false
    if (entry.layer !== 'topic' && !entry.topics.some(topic => topics.includes(topic))) return false
  }
  return true
}

/**
 * Selective read of current effective memory by scope/layer/topics/ids and
 * optional explicit handoff stream. Ordered by priority: Canon → Topic →
 * Handoff, within each layer Project before Profile. History, archive,
 * candidates and non-matching entries never enter the result. Bounded by entry count and a
 * 4000-char page budget; `nextCursor` continues from the first omitted match.
 */
export function readMemory(
  ctx: Context,
  agent: SessionAgent | undefined,
  options: MemoryReadOptions = {},
): MemoryOpResult<MemoryReadValue> {
  return runOp(() => {
    const normalized = validateReadOptions(options)
    if (isOpFailure(normalized)) return normalized
    const useExplicitStream = normalized.stream !== undefined
      && (normalized.layer === 'all' || normalized.layer === 'handoff')
      && (normalized.scope === 'all' || normalized.scope === 'project')
    const listed = listMemory(ctx, agent, {
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(useExplicitStream ? { stream: normalized.stream } : {}),
    })
    if (!listed.ok) return listed
    const list = listed.value
    const allScopes = normalized.scope === 'all' ? ['project', 'profile'] as const : [normalized.scope] as const
    const layers = normalized.layer === 'all' ? READ_LAYERS : [normalized.layer]
    const matched: MemoryReadEntry[] = []
    for (const layer of layers) {
      let entries: MemoryReadEntry[]
      if (layer === 'canon') entries = readCanon(list)
      else if (layer === 'topic') entries = readTopics(list)
      else entries = readHandoffs(list, useExplicitStream ? normalized.stream : undefined)
      for (const scope of allScopes) {
        for (const entry of entries) {
          if (entry.scope !== scope) continue
          if (matchesReadFilter(entry, normalized.topics, normalized.ids)) matched.push(entry)
        }
      }
    }
    const entries: MemoryReadEntry[] = []
    let used = 0
    for (let index = normalized.cursor; index < matched.length; index++) {
      if (entries.length >= normalized.limit) break
      const entry = matched[index]!
      const cost = JSON.stringify(entry).length
      if (entries.length > 0 && used + cost > MEMORY_READ_MAX_CHARS) break
      entries.push(entry)
      used += cost
      if (used >= MEMORY_READ_MAX_CHARS) break
    }
    const consumed = entries.length === 0 ? normalized.cursor : normalized.cursor + entries.length
    return { ok: true, value: {
      workspaceKey: list.workspaceKey,
      root: list.root,
      profileStatus: list.profileStatus,
      projectStatus: list.projectStatus,
      ...(list.profileIssue ? { profileIssue: list.profileIssue } : {}),
      ...(list.projectIssue ? { projectIssue: list.projectIssue } : {}),
      cursor: normalized.cursor,
      limit: normalized.limit,
      matchedCount: matched.length,
      entries,
      ...(consumed < matched.length && entries.length > 0 ? { nextCursor: consumed } : {}),
    } }
  })
}

// ---- human command operations ----

function loadBothForGate(
  scopes: ScopeSet,
  now: number,
): { ok: true; profileLedger: MemoryLedger | null; projectLedger: MemoryLedger | null } | MemoryOpFailure {
  const profile = loadProfileForGate(scopes.profile, now)
  if (isOpFailure(profile)) return profile
  const project = loadProjectForGate(scopes.project, now)
  if (isOpFailure(project)) return project
  return { ok: true, profileLedger: profile.ledger, projectLedger: project.ledger }
}

function lockedFiles(scopes: ScopeSet): string[] {
  return [
    ...(scopes.profile.available ? [scopes.profile.memoryFile] : []),
    ...(scopes.project.available ? [scopes.project.memoryFile] : []),
  ]
}

function fileFor(scopes: ScopeSet, scope: 'profile' | 'project'): string | undefined {
  if (scope === 'profile') return scopes.profile.available ? scopes.profile.memoryFile : undefined
  return scopes.project.available ? scopes.project.memoryFile : undefined
}

interface LocatedCandidate {
  scope: 'profile' | 'project'
  ownLedger: MemoryLedger
  otherLedger: MemoryLedger | null
  proposal: MemoryProposal
}

function locateCandidate(profileLedger: MemoryLedger | null, projectLedger: MemoryLedger | null, id: string): LocatedCandidate | undefined {
  if (projectLedger && Object.hasOwn(projectLedger.proposals, id)) {
    return { scope: 'project', ownLedger: projectLedger, otherLedger: profileLedger, proposal: projectLedger.proposals[id]! }
  }
  if (profileLedger && Object.hasOwn(profileLedger.proposals, id)) {
    return { scope: 'profile', ownLedger: profileLedger, otherLedger: null, proposal: profileLedger.proposals[id]! }
  }
  return undefined
}

function humanSource(agent: SessionAgent | undefined, kind: 'human_decide' | 'human_command' = 'human_decide'): MemorySource {
  return { kind, sessionId: sessionIdOf(agent) }
}

/** Append a human-origin handoff (Profile fixed to main; Project default from boulder). */
export function appendHumanHandoff(
  ctx: Context,
  agent: SessionAgent | undefined,
  target: 'project' | 'profile',
  input: HandoffToolInput,
  options: { now?: number } = {},
): MemoryOpResult<HandoffToolValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    if (target === 'profile') {
      if (!scopes.profile.available) return profileScopeError(scopes.profile)
      const profileScope = scopes.profile
      return withMemoryLocks([profileScope.memoryFile], (): MemoryOpResult<HandoffToolValue> => {
        const profile = loadProfileForGate(profileScope, now)
        if (isOpFailure(profile)) return profile
        if (!profile.ledger) return opFailure('MEMORY_PROFILE_UNAVAILABLE', 'profile memory unavailable')
        const result = appendHandoff(profile.ledger, {
          stream: input.stream ?? 'main', sessionId: sessionIdOf(agent),
          summary: input.summary, next: input.next,
          ...(input.open !== undefined ? { open: input.open } : {}),
          ...(input.conflictsWith !== undefined ? { conflictsWith: input.conflictsWith } : {}),
        }, { now, origin: 'human', otherLedger: null })
        if (!result.ok) return layerFailure(result)
        saveLedger(profileScope.memoryFile, result.ledger)
        return { ok: true, value: {
          id: result.value.entry.id, seq: result.value.entry.seq,
          stream: result.value.entry.stream, evictedIds: result.value.evictedIds,
        } }
      })
    }
    if (!scopes.project.available) return projectScopeError(scopes.project)
    const projectScope = scopes.project
    return withMemoryLocks(lockedFiles(scopes), (): MemoryOpResult<HandoffToolValue> => {
      const loaded = loadBothForGate(scopes, now)
      if (isOpFailure(loaded)) return loaded
      if (!loaded.projectLedger) return projectScopeError({ available: false, reason: 'scope-unavailable' })
      const stream = input.stream ?? resolveDefaultStream(boulderRootOf(agent?.session))
      const result = appendHandoff(loaded.projectLedger, {
        stream, sessionId: sessionIdOf(agent), summary: input.summary, next: input.next,
        ...(input.open !== undefined ? { open: input.open } : {}),
        ...(input.conflictsWith !== undefined ? { conflictsWith: input.conflictsWith } : {}),
      }, { now, origin: 'human', otherLedger: loaded.profileLedger })
      if (!result.ok) return layerFailure(result)
      saveLedger(projectScope.memoryFile, result.ledger)
      return { ok: true, value: {
        id: result.value.entry.id, seq: result.value.entry.seq,
        stream: result.value.entry.stream, evictedIds: result.value.evictedIds,
      } }
    })
  })
}

/** One applicable canon clause shown before approving/resolving a candidate. */
export interface ApplicableClauseView {
  scope: 'profile' | 'project'
  id: string
  topics: string[]
  text: string
}

/** Read-only candidate preview: text, applicable clauses, live conflicts and expect token. */
export interface CandidateShowValue {
  id: string
  scope: 'profile' | 'project'
  layer: 'topic' | 'canon'
  topics: string[]
  text: string
  status: 'candidate'
  expect: string
  conflicts: CanonConflictItem[]
  applicableClauses: ApplicableClauseView[]
}

/** `/memory show <id>` read-only preview (never writes state). */
export function showMemoryCandidate(
  ctx: Context,
  agent: SessionAgent | undefined,
  id: string,
  options: { now?: number } = {},
): MemoryOpResult<CandidateShowValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    const loaded = loadBothForGate(scopes, now)
    if (isOpFailure(loaded)) return loaded
    const located = locateCandidate(loaded.profileLedger, loaded.projectLedger, id)
    if (!located) return opFailure('NOT_FOUND', `proposal not found: ${id}`)
    if (located.proposal.status !== 'candidate') {
      return opFailure('NOT_CANDIDATE', `proposal is not a candidate: ${id} (status ${located.proposal.status})`)
    }
    const other = located.scope === 'project' ? located.otherLedger : null
    const conflicts = evaluateCandidateConflicts(located.ownLedger, located.proposal, other)
    const token = currentExpectToken(located.ownLedger, other)
    const applicableClauses: ApplicableClauseView[] = []
    if (located.scope === 'project' && loaded.profileLedger) {
      for (const clause of loaded.profileLedger.canon.clauses) {
        applicableClauses.push({ scope: 'profile', id: clause.id, topics: [...clause.topics], text: clause.text })
      }
    }
    for (const clause of located.ownLedger.canon.clauses) {
      applicableClauses.push({ scope: located.scope, id: clause.id, topics: [...clause.topics], text: clause.text })
    }
    return { ok: true, value: {
      id, scope: located.scope, layer: located.proposal.layer,
      topics: candidateTopics(located.proposal), text: located.proposal.text,
      status: 'candidate', expect: token, conflicts, applicableClauses,
    } }
  })
}

/** Approve a candidate by id across Profile/Project, under both applicable locks. */
export function approveMemoryCandidate(
  ctx: Context,
  agent: SessionAgent | undefined,
  id: string,
  expectToken: string,
  options: { now?: number } = {},
): MemoryOpResult<ApproveValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    return withMemoryLocks(lockedFiles(scopes), (): MemoryOpResult<ApproveValue> => {
      const loaded = loadBothForGate(scopes, now)
      if (isOpFailure(loaded)) return loaded
      const located = locateCandidate(loaded.profileLedger, loaded.projectLedger, id)
      if (!located) return opFailure('NOT_FOUND', `proposal not found: ${id}`)
      const other = located.scope === 'project' ? located.otherLedger : null
      const result = approveCandidate(located.ownLedger, id, { expectToken, now, otherLedger: other })
      if (!result.ok) return layerFailure(result)
      const file = fileFor(scopes, located.scope)
      if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${located.scope} memory unavailable for save`)
      saveLedger(file, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** Reject a candidate by id (no token needed). */
export function rejectMemoryCandidate(
  ctx: Context,
  agent: SessionAgent | undefined,
  id: string,
  options: { now?: number } = {},
): MemoryOpResult<{ proposalId: string }> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    return withMemoryLocks(lockedFiles(scopes), (): MemoryOpResult<{ proposalId: string }> => {
      const loaded = loadBothForGate(scopes, now)
      if (isOpFailure(loaded)) return loaded
      const located = locateCandidate(loaded.profileLedger, loaded.projectLedger, id)
      if (!located) return opFailure('NOT_FOUND', `proposal not found: ${id}`)
      const result = rejectCandidate(located.ownLedger, id, { now })
      if (!result.ok) return layerFailure(result)
      const file = fileFor(scopes, located.scope)
      if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${located.scope} memory unavailable for save`)
      saveLedger(file, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** Resolve a conflicting candidate (`keep-canon` or `overwrite-canon`) with expect token. */
export function resolveMemoryCandidate(
  ctx: Context,
  agent: SessionAgent | undefined,
  id: string,
  action: 'keep-canon' | 'overwrite-canon',
  expectToken: string,
  options: { now?: number } = {},
): MemoryOpResult<{ proposalId: string; outcome: string; canonRevision: number; clauseId?: string }> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    return withMemoryLocks(lockedFiles(scopes), (): MemoryOpResult<{ proposalId: string; outcome: string; canonRevision: number; clauseId?: string }> => {
      const loaded = loadBothForGate(scopes, now)
      if (isOpFailure(loaded)) return loaded
      const located = locateCandidate(loaded.profileLedger, loaded.projectLedger, id)
      if (!located) return opFailure('NOT_FOUND', `proposal not found: ${id}`)
      const other = located.scope === 'project' ? located.otherLedger : null
      const result = action === 'keep-canon'
        ? resolveKeepCanon(located.ownLedger, id, { expectToken, now, otherLedger: other })
        : resolveOverwriteCanon(located.ownLedger, id, { expectToken, now, otherLedger: other })
      if (!result.ok) return layerFailure(result)
      const file = fileFor(scopes, located.scope)
      if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${located.scope} memory unavailable for save`)
      saveLedger(file, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** `/memory decide`: direct human topic decision in Project (default) or Profile. */
export function decideMemoryTopic(
  ctx: Context,
  agent: SessionAgent | undefined,
  target: 'project' | 'profile',
  input: { topic: string; text: string },
  options: { now?: number } = {},
): MemoryOpResult<DecideValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    const source = humanSource(agent)
    if (target === 'profile') {
      if (!scopes.profile.available) return profileScopeError(scopes.profile)
      const profileScope = scopes.profile
      return withMemoryLocks([profileScope.memoryFile], (): MemoryOpResult<DecideValue> => {
        const profile = loadProfileForGate(profileScope, now)
        if (isOpFailure(profile)) return profile
        if (!profile.ledger) return opFailure('MEMORY_PROFILE_UNAVAILABLE', 'profile memory unavailable')
        const result = decideTopic(profile.ledger, { topic: input.topic, text: input.text, source }, { now, otherLedger: null })
        if (!result.ok) return layerFailure(result)
        saveLedger(profileScope.memoryFile, result.ledger)
        return { ok: true, value: result.value }
      })
    }
    if (!scopes.project.available) return projectScopeError(scopes.project)
    const projectScope = scopes.project
    return withMemoryLocks(lockedFiles(scopes), (): MemoryOpResult<DecideValue> => {
      const loaded = loadBothForGate(scopes, now)
      if (isOpFailure(loaded)) return loaded
      if (!loaded.projectLedger) return opFailure('MEMORY_PROJECT_UNAVAILABLE', 'project memory unavailable')
      const result = decideTopic(loaded.projectLedger, { topic: input.topic, text: input.text, source }, { now, otherLedger: loaded.profileLedger })
      if (!result.ok) return layerFailure(result)
      saveLedger(projectScope.memoryFile, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** `/memory canon add|edit|remove` in Project (default) or Profile. */
export function editMemoryCanon(
  ctx: Context,
  agent: SessionAgent | undefined,
  target: 'project' | 'profile',
  input: CanonEditInput,
  options: { now?: number } = {},
): MemoryOpResult<CanonEditValue> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    if (target === 'profile') {
      if (!scopes.profile.available) return profileScopeError(scopes.profile)
      const profileScope = scopes.profile
      return withMemoryLocks([profileScope.memoryFile], (): MemoryOpResult<CanonEditValue> => {
        const profile = loadProfileForGate(profileScope, now)
        if (isOpFailure(profile)) return profile
        if (!profile.ledger) return opFailure('MEMORY_PROFILE_UNAVAILABLE', 'profile memory unavailable')
        const result = editCanon(profile.ledger, input, { now })
        if (!result.ok) return layerFailure(result)
        if (result.value.changed) saveLedger(profileScope.memoryFile, result.ledger)
        return { ok: true, value: result.value }
      })
    }
    if (!scopes.project.available) return projectScopeError(scopes.project)
    const projectScope = scopes.project
    return withMemoryLocks(lockedFiles(scopes), (): MemoryOpResult<CanonEditValue> => {
      const project = loadProjectForGate(projectScope, now)
      if (isOpFailure(project)) return project
      if (!project.ledger) return opFailure('MEMORY_PROJECT_UNAVAILABLE', 'project memory unavailable')
      const profileLedger = loadProfileBestEffort(scopes.profile, now)
      const result = editCanon(project.ledger, input, { now, otherLedger: profileLedger })
      if (!result.ok) return layerFailure(result)
      if (result.value.changed) saveLedger(projectScope.memoryFile, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** Forget a topic current in Project or Profile. */
export function forgetMemoryTopic(
  ctx: Context,
  agent: SessionAgent | undefined,
  target: 'project' | 'profile',
  topic: string,
  options: { now?: number } = {},
): MemoryOpResult<{ topic: string }> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    const file = fileFor(scopes, target)
    if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${target} memory unavailable`)
    return withMemoryLocks([file], (): MemoryOpResult<{ topic: string }> => {
      const loaded = target === 'profile' ? loadProfileForGate(scopes.profile, now) : loadProjectForGate(scopes.project, now)
      if (isOpFailure(loaded)) return loaded
      if (!loaded.ledger) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${target} memory unavailable`)
      const result = forgetTopic(loaded.ledger, topic, { now })
      if (!result.ok) return layerFailure(result)
      saveLedger(file, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** Forget every active handoff in a stream. */
export function forgetMemoryStream(
  ctx: Context,
  agent: SessionAgent | undefined,
  target: 'project' | 'profile',
  stream: string,
  options: { now?: number } = {},
): MemoryOpResult<{ removed: number }> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    const file = fileFor(scopes, target)
    if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${target} memory unavailable`)
    return withMemoryLocks([file], (): MemoryOpResult<{ removed: number }> => {
      const loaded = target === 'profile' ? loadProfileForGate(scopes.profile, now) : loadProjectForGate(scopes.project, now)
      if (isOpFailure(loaded)) return loaded
      if (!loaded.ledger) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${target} memory unavailable`)
      const result = forgetStream(loaded.ledger, stream, { now })
      if (!result.ok) return layerFailure(result)
      saveLedger(file, result.ledger)
      return { ok: true, value: result.value }
    })
  })
}

/** Forget one active handoff, searching both scopes unless target is given. */
export function forgetMemoryHandoff(
  ctx: Context,
  agent: SessionAgent | undefined,
  id: string,
  options: { now?: number; target?: 'project' | 'profile' } = {},
): MemoryOpResult<{ id: string }> {
  return runOp(() => {
    const now = options.now ?? Date.now()
    const scopes = resolveScopes(ctx, agent)
    const target = options.target
    const files = target ? [fileFor(scopes, target)].filter((file): file is string => Boolean(file)) : lockedFiles(scopes)
    if (target && files.length === 0) return opFailure('MEMORY_SCOPE_UNAVAILABLE', `${target} memory unavailable`)
    return withMemoryLocks(files, (): MemoryOpResult<{ id: string }> => {
      const loaded = loadBothForGate(scopes, now)
      if (isOpFailure(loaded)) return loaded
      if ((!target || target === 'profile') && loaded.profileLedger?.handoffs.some(handoff => handoff.id === id)) {
        const result = forgetHandoff(loaded.profileLedger, id, { now })
        if (!result.ok) return layerFailure(result)
        const file = fileFor(scopes, 'profile')
        if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', 'profile memory unavailable for save')
        saveLedger(file, result.ledger)
        return { ok: true, value: { id } }
      }
      if (target !== 'profile' && loaded.projectLedger?.handoffs.some(handoff => handoff.id === id)) {
        const result = forgetHandoff(loaded.projectLedger, id, { now })
        if (!result.ok) return layerFailure(result)
        const file = fileFor(scopes, 'project')
        if (!file) return opFailure('MEMORY_SCOPE_UNAVAILABLE', 'project memory unavailable for save')
        saveLedger(file, result.ledger)
        return { ok: true, value: { id } }
      }
      return opFailure('NOT_FOUND', `handoff not found: ${id}`)
    })
  })
}

// Re-export helpers used by commands/tests.
export { currentExpectToken, evaluateCandidateConflicts }
export type { MemoryProposal }
