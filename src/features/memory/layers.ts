/**
 * Memory state machine (design-memory v3 §4/§7): Handoff, Topic, Canon,
 * proposals, `--expect` tokens and the deterministic `overwrite-canon`
 * algorithm. Every function clones the ledger first and returns the new ledger
 * only on success; callers run underneath `withMemoryLocks` and persist the
 * returned ledger atomically. No function touches disk.
 *
 * `otherLedger` is the applicable Profile ledger when mutating a Project
 * ledger (and may be null when Profile Memory is unavailable). A Project
 * mutation must receive it from the caller so conflict checks and tokens cover
 * both applicable canons.
 *
 * @module dsh-enhance/features/memory/layers
 */

import { randomBytes } from 'node:crypto'
import { worstCaseBlockChars } from './render.js'
import {
  CANON_MAX_CHARS, CANON_TOPICS_PER_CLAUSE_MAX, HANDOFF_ARCHIVE_KEEP, HANDOFF_KEEP, HANDOFF_MAX_CHARS,
  HANDOFF_STREAMS_MAX, PROPOSAL_MAX, SCOPE_BLOCK_MAX_CHARS, TOPIC_CURRENT_MAX, TOPIC_TEXT_MAX,
  isValidSlug, looksLikeCredential, pruneLedger, validateLedger,
  type CanonClause, type CanonConflictItem, type CanonProposal, type ConflictSnapshot, type HandoffEntry,
  type MemoryLedger, type MemoryProposal, type MemoryScope, type MemorySource, type ProposalResolution,
  type ProposalStatus, type TopicProposal, type TopicRecord,
} from './store.js'

/** Stable error codes returned by layer mutations. */
export type LayerErrorCode =
  | 'INVALID_INPUT' | 'WRONG_SCOPE' | 'CREDENTIAL' | 'CAPACITY' | 'BUDGET'
  | 'CONFLICT' | 'STALE' | 'NO_CONFLICT' | 'NOT_FOUND' | 'NOT_CANDIDATE' | 'INVALID_STATE'

/** A layer mutation failure; no ledger changes accompany it. */
export interface LayerFailure {
  readonly ok: false
  readonly code: LayerErrorCode
  readonly message: string
  readonly details?: unknown
}

/** Result of a layer mutation. */
export type LayerResult<T> = { readonly ok: true; readonly ledger: MemoryLedger; readonly value: T } | LayerFailure

function fail(code: LayerErrorCode, message: string, details?: unknown): LayerFailure {
  return details === undefined ? { ok: false, code, message } : { ok: false, code, message, details }
}

function ok<T>(ledger: MemoryLedger, value: T): LayerResult<T> {
  return { ok: true, ledger, value }
}

function newId(prefix: string, now: number): string {
  return `${prefix}-${now}-${randomBytes(3).toString('hex')}`
}

function hasCredential(...texts: Array<string | undefined>): boolean {
  return texts.some(text => typeof text === 'string' && looksLikeCredential(text))
}

function intersect(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(b)
  return a.filter(item => set.has(item))
}

function sameTopicSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const left = [...a].sort()
  const right = [...b].sort()
  return left.every((item, index) => item === right[index])
}

/** Normalize/validate canon candidate topics: unique valid slugs, sorted, 1..8. */
function normalizeCanonTopics(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) return undefined
  const set = new Set<string>()
  for (const raw of input) {
    if (!isValidSlug(raw)) return undefined
    set.add(raw)
  }
  if (set.size === 0 || set.size > CANON_TOPICS_PER_CLAUSE_MAX) return undefined
  return [...set].sort()
}

/** Raw topics from either proposal layer (`topic` singleton or `topics[]`). */
export function candidateTopics(proposal: MemoryProposal): string[] {
  return proposal.layer === 'topic' ? [proposal.topic] : [...proposal.topics]
}

function profileRevisionFor(ledger: MemoryLedger, otherLedger?: MemoryLedger | null): number {
  if (ledger.scope === 'profile') return ledger.canon.revision
  return otherLedger?.scope === 'profile' ? otherLedger.canon.revision : 0
}

/** Build the `--expect` token from current applicable canon revisions. */
export function makeExpectToken(scope: MemoryScope, profileCanonRevision: number | undefined, projectCanonRevision?: number): string {
  if (scope === 'profile') return `v1:${profileCanonRevision ?? 0}:-`
  return `v1:${profileCanonRevision ?? 0}:${projectCanonRevision ?? 0}`
}

/** Expected token for a ledger's own candidate scope at the current revisions. */
export function currentExpectToken(ledger: MemoryLedger, otherLedger?: MemoryLedger | null): string {
  if (ledger.scope === 'profile') return makeExpectToken('profile', ledger.canon.revision)
  return makeExpectToken('project', profileRevisionFor(ledger, otherLedger), ledger.canon.revision)
}

/** Verify a caller-supplied token against current applicable canon revisions. */
export function verifyExpectToken(
  token: string,
  scope: MemoryScope,
  profileCanonRevision: number | undefined,
  projectCanonRevision?: number,
): boolean {
  return token === makeExpectToken(scope, profileCanonRevision, projectCanonRevision)
}

function canonConflictItems(
  candidateScope: MemoryScope,
  topics: readonly string[],
  text: string,
  ledger: MemoryLedger,
  otherLedger?: MemoryLedger | null,
): CanonConflictItem[] {
  const items: CanonConflictItem[] = []
  const check = (scope: MemoryScope, canon: { revision: number; clauses: CanonClause[] }): void => {
    const clauseIds = canon.clauses
      .filter(clause => clause.text !== text && intersect(clause.topics, topics).length > 0)
      .map(clause => clause.id)
    if (clauseIds.length > 0) items.push({ scope, canonRevision: canon.revision, clauseIds })
  }
  if (candidateScope === 'profile') {
    check('profile', ledger.canon)
  } else {
    if (otherLedger?.scope === 'profile') check('profile', otherLedger.canon)
    check('project', ledger.canon)
  }
  return items
}

/** Conflicts for an existing candidate against the current applicable canons. */
export function evaluateCandidateConflicts(
  ledger: MemoryLedger,
  proposal: MemoryProposal,
  otherLedger?: MemoryLedger | null,
): CanonConflictItem[] {
  return canonConflictItems(ledger.scope, candidateTopics(proposal), proposal.text, ledger, otherLedger)
}

function conflictSnapshot(
  ledger: MemoryLedger,
  topics: readonly string[],
  text: string,
  otherLedger: MemoryLedger | null | undefined,
  now: number,
): ConflictSnapshot {
  return {
    checkedAt: now,
    canonRevisions: ledger.scope === 'profile'
      ? { profile: ledger.canon.revision }
      : { profile: profileRevisionFor(ledger, otherLedger), project: ledger.canon.revision },
    items: canonConflictItems(ledger.scope, topics, text, ledger, otherLedger),
  }
}

function candidateCount(ledger: MemoryLedger): number {
  return Object.values(ledger.proposals).filter(proposal => proposal.status === 'candidate').length
}

/** Common post-mutation gate: retention, worst-case budget, schema validate. */
function finalize(next: MemoryLedger, otherLedger?: MemoryLedger | null): LayerFailure | undefined {
  pruneLedger(next)
  const chars = worstCaseBlockChars(next, otherLedger)
  if (chars > SCOPE_BLOCK_MAX_CHARS) {
    return fail('BUDGET', `memory scope exceeds ${SCOPE_BLOCK_MAX_CHARS} chars at worst stream (${chars})`)
  }
  const err = validateLedger(next)
  if (err) return fail('INVALID_STATE', `memory mutation produced invalid ledger: ${err}`)
  return undefined
}

function validateTopicInput(topic: unknown, text: unknown): LayerFailure | undefined {
  if (!isValidSlug(topic)) return fail('INVALID_INPUT', 'topic must be a valid slug')
  if (typeof text !== 'string' || text.trim().length === 0) return fail('INVALID_INPUT', 'topic text must be non-empty')
  if (text.length > TOPIC_TEXT_MAX) return fail('INVALID_INPUT', `topic text exceeds ${TOPIC_TEXT_MAX} chars`)
  if (hasCredential(text)) return fail('CREDENTIAL', 'topic text looks like a credential and was rejected')
  return undefined
}

function validateCanonText(text: unknown): LayerFailure | undefined {
  if (typeof text !== 'string' || text.trim().length === 0) return fail('INVALID_INPUT', 'canon text must be non-empty')
  if (text.length > CANON_MAX_CHARS) return fail('INVALID_INPUT', `canon text exceeds ${CANON_MAX_CHARS} chars`)
  if (hasCredential(text)) return fail('CREDENTIAL', 'canon text looks like a credential and was rejected')
  return undefined
}

// ---- Handoff ----

/** Input for appending one handoff. */
export interface AppendHandoffInput {
  stream: string
  sessionId: string
  summary: string
  next: string
  open?: string
  conflictsWith?: string[]
}

/** Options for {@link appendHandoff}; model tools use the default origin. */
export interface AppendHandoffOptions {
  now?: number
  otherLedger?: MemoryLedger | null
  /** `human` is required to append to a Profile ledger (fixed `main`). */
  origin?: 'model' | 'human'
}

/** Result of {@link appendHandoff}. */
export interface AppendHandoffValue {
  entry: HandoffEntry
  evictedIds: string[]
}

/**
 * Append a handoff: seq = writeSeq+1, keep newest N per `(scope, stream)`,
 * evict/archive the oldest beyond N. Profile origins are human-only and fixed
 * to `main`; model writes must target Project.
 */
export function appendHandoff(
  ledger: MemoryLedger,
  input: AppendHandoffInput,
  options: AppendHandoffOptions = {},
): LayerResult<AppendHandoffValue> {
  const now = options.now ?? Date.now()
  const origin = options.origin ?? 'model'
  if (ledger.scope === 'profile' && origin !== 'human') {
    return fail('WRONG_SCOPE', 'model tools may only write Project handoffs')
  }
  if (ledger.scope === 'profile' && input.stream !== 'main') {
    return fail('INVALID_INPUT', 'Profile handoffs always use the main stream')
  }
  if (!isValidSlug(input.stream)) return fail('INVALID_INPUT', 'stream must be a valid slug')
  if (typeof input.sessionId !== 'string' || input.sessionId.trim().length === 0 || input.sessionId.length > 200) {
    return fail('INVALID_INPUT', 'sessionId must be a short non-empty string')
  }
  if (typeof input.summary !== 'string' || input.summary.trim().length === 0) return fail('INVALID_INPUT', 'summary must be non-empty')
  if (typeof input.next !== 'string' || input.next.trim().length === 0) return fail('INVALID_INPUT', 'next must be non-empty')
  if (input.open !== undefined && typeof input.open !== 'string') return fail('INVALID_INPUT', 'open must be a string')
  const total = input.summary.length + input.next.length + (input.open?.length ?? 0)
  if (total > HANDOFF_MAX_CHARS) return fail('INVALID_INPUT', `handoff text exceeds ${HANDOFF_MAX_CHARS} chars (${total})`)
  if (hasCredential(input.summary, input.next, input.open)) {
    return fail('CREDENTIAL', 'handoff text looks like a credential and was rejected')
  }
  let conflictsWith: string[] | undefined
  if (input.conflictsWith !== undefined) {
    if (!Array.isArray(input.conflictsWith) || input.conflictsWith.length > 32
      || input.conflictsWith.some(id => typeof id !== 'string')) {
      return fail('INVALID_INPUT', 'conflictsWith must be a string array')
    }
    conflictsWith = [...new Set(input.conflictsWith)]
    const known = new Set<string>()
    for (const clause of ledger.canon.clauses) known.add(clause.id)
    if (ledger.scope === 'project' && options.otherLedger?.scope === 'profile') {
      for (const clause of options.otherLedger.canon.clauses) known.add(clause.id)
    }
    const unknown = conflictsWith.find(id => !known.has(id))
    if (unknown !== undefined) return fail('INVALID_INPUT', `unknown canon clause id in conflictsWith: ${unknown}`)
  }

  const next = structuredClone(ledger)
  const streams = new Set(next.handoffs.map(handoff => handoff.stream))
  if (!streams.has(input.stream) && streams.size >= HANDOFF_STREAMS_MAX) {
    return fail('CAPACITY', `handoff streams exceed ${HANDOFF_STREAMS_MAX}; forget a stream first`)
  }
  next.writeSeq += 1
  const nowId = newId('h', now)
  const entry: HandoffEntry = {
    id: nowId,
    seq: next.writeSeq,
    stream: input.stream,
    sessionId: input.sessionId,
    createdAt: now,
    summary: input.summary,
    next: input.next,
    ...(input.open !== undefined ? { open: input.open } : {}),
    ...(conflictsWith && conflictsWith.length > 0 ? { conflictsWith } : {}),
  }
  next.handoffs.push(entry)
  const bucket = next.handoffs.filter(handoff => handoff.stream === input.stream).sort((a, b) => a.seq - b.seq)
  const evictedIds: string[] = []
  if (bucket.length > HANDOFF_KEEP) {
    const evict = bucket.slice(0, bucket.length - HANDOFF_KEEP)
    for (const old of evict) {
      next.handoffs = next.handoffs.filter(handoff => handoff.id !== old.id)
      next.handoffArchive.push({ ...old, archivedAt: now, archiveReason: 'rolled' })
      evictedIds.push(old.id)
    }
    if (next.handoffArchive.length > HANDOFF_ARCHIVE_KEEP) {
      next.handoffArchive = next.handoffArchive.slice(-HANDOFF_ARCHIVE_KEEP)
    }
  }
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { entry, evictedIds })
}

/** Forget one active handoff: move it to the bounded audit archive. */
export function forgetHandoff(ledger: MemoryLedger, id: string, options: { now?: number } = {}): LayerResult<{ id: string }> {
  const now = options.now ?? Date.now()
  const target = ledger.handoffs.find(handoff => handoff.id === id)
  if (!target) return fail('NOT_FOUND', `handoff not found: ${id}`)
  const next = structuredClone(ledger)
  next.handoffs = next.handoffs.filter(handoff => handoff.id !== id)
  next.handoffArchive.push({ ...target, archivedAt: now, archiveReason: 'forgotten' })
  next.revision += 1
  const problem = finalize(next)
  if (problem) return problem
  return ok(next, { id })
}

/** Forget every active handoff in one stream (freeing the stream slot). */
export function forgetStream(ledger: MemoryLedger, stream: string, options: { now?: number } = {}): LayerResult<{ removed: number }> {
  const now = options.now ?? Date.now()
  if (!isValidSlug(stream)) return fail('INVALID_INPUT', 'stream must be a valid slug')
  const targets = ledger.handoffs.filter(handoff => handoff.stream === stream)
  if (targets.length === 0) return fail('NOT_FOUND', `handoff stream not found: ${stream}`)
  const next = structuredClone(ledger)
  next.handoffs = next.handoffs.filter(handoff => handoff.stream !== stream)
  for (const target of targets) {
    next.handoffArchive.push({ ...target, archivedAt: now, archiveReason: 'stream-forgotten' })
  }
  next.revision += 1
  const problem = finalize(next)
  if (problem) return problem
  return ok(next, { removed: targets.length })
}

// ---- proposals ----

/** Input for proposing a topic decision. */
export interface ProposeTopicInput {
  topic: string
  text: string
  source: MemorySource
}

/** Input for proposing a canon clause. */
export interface ProposeCanonInput {
  topics: string[]
  text: string
  source: MemorySource
}

/** Shared options for proposal creation. */
export interface ProposeOptions {
  now?: number
  otherLedger?: MemoryLedger | null
}

function validateSourceShape(source: unknown): LayerFailure | undefined {
  if (typeof source !== 'object' || source === null) return fail('INVALID_INPUT', 'source must be an object')
  const kind = (source as { kind?: unknown }).kind
  if (typeof kind !== 'string' || kind.trim().length === 0 || kind.length > 64) {
    return fail('INVALID_INPUT', 'source.kind must be a short non-empty string')
  }
  return undefined
}

/** Create a topic candidate (never writes the current decision). */
export function proposeTopic(
  ledger: MemoryLedger,
  input: ProposeTopicInput,
  options: ProposeOptions = {},
): LayerResult<{ id: string; proposal: TopicProposal }> {
  const now = options.now ?? Date.now()
  const invalid = validateTopicInput(input.topic, input.text) ?? validateSourceShape(input.source)
  if (invalid) return invalid
  if (candidateCount(ledger) >= PROPOSAL_MAX) return fail('CAPACITY', `candidate proposals exceed ${PROPOSAL_MAX}`)
  const next = structuredClone(ledger)
  const id = newId('p', now)
  const proposal: TopicProposal = {
    layer: 'topic',
    status: 'candidate',
    topic: input.topic,
    text: input.text,
    source: { ...input.source },
    createdAt: now,
    conflict: conflictSnapshot(next, [input.topic], input.text, options.otherLedger, now),
  }
  next.proposals[id] = proposal
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { id, proposal })
}

/**
 * Create a canon candidate. Within the candidate's own scope its topics must
 * be disjoint from every existing clause or exactly equal to one clause's
 * topics; partial overlap is rejected (use `/memory canon edit`).
 */
export function proposeCanon(
  ledger: MemoryLedger,
  input: ProposeCanonInput,
  options: ProposeOptions = {},
): LayerResult<{ id: string; proposal: CanonProposal }> {
  const now = options.now ?? Date.now()
  const topics = normalizeCanonTopics(input.topics)
  if (!topics) return fail('INVALID_INPUT', 'topics must be 1..8 unique valid slugs')
  const invalid = validateCanonText(input.text) ?? validateSourceShape(input.source)
  if (invalid) return invalid
  if (candidateCount(ledger) >= PROPOSAL_MAX) return fail('CAPACITY', `candidate proposals exceed ${PROPOSAL_MAX}`)
  const overlaps = ledger.canon.clauses.filter(clause => intersect(clause.topics, topics).length > 0)
  if (overlaps.length > 1 || (overlaps.length === 1 && !sameTopicSet(overlaps[0]!.topics, topics))) {
    return fail('INVALID_INPUT', 'canon topics must be disjoint from existing clauses or equal to one clause; use /memory canon edit for re-partitioning')
  }
  const next = structuredClone(ledger)
  const id = newId('p', now)
  const proposal: CanonProposal = {
    layer: 'canon',
    status: 'candidate',
    topics,
    text: input.text,
    source: { ...input.source },
    createdAt: now,
    conflict: conflictSnapshot(next, topics, input.text, options.otherLedger, now),
  }
  next.proposals[id] = proposal
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { id, proposal })
}

/** Options for token-gated candidate operations. */
export interface CandidateTransactionOptions {
  expectToken: string
  now?: number
  otherLedger?: MemoryLedger | null
}

function tokenIsStale(ledger: MemoryLedger, options: CandidateTransactionOptions): LayerFailure | undefined {
  const expected = currentExpectToken(ledger, options.otherLedger)
  if (expected !== options.expectToken) {
    return fail('STALE', 'canon changed since preview; run /memory show again', { currentToken: expected })
  }
  return undefined
}

function markTerminal(proposal: MemoryProposal, status: ProposalStatus, resolution: ProposalResolution | undefined, now: number): void {
  proposal.status = status
  proposal.resolvedAt = now
  if (resolution !== undefined) proposal.resolution = resolution
  else delete proposal.resolution
}

/** Classify a canon candidate against the current own-scope canon. */
function classifyCanonShape(clauses: readonly CanonClause[], topics: readonly string[], text: string): 'new' | 'confirm' | 'replace' | 'mismatch' {
  const overlaps = clauses.filter(clause => intersect(clause.topics, topics).length > 0)
  if (overlaps.length === 0) return 'new'
  if (overlaps.length === 1 && sameTopicSet(overlaps[0]!.topics, topics)) {
    return overlaps[0]!.text === text ? 'confirm' : 'replace'
  }
  return 'mismatch'
}

function applyTopicCurrent(
  next: MemoryLedger,
  topic: string,
  text: string,
  source: MemorySource,
  now: number,
): { current: { id: string; text: string; approvedAt: number; source: MemorySource } } | LayerFailure {
  const record = next.topics[topic]
  const active = Object.values(next.topics).filter(entry => entry.current !== undefined && entry.current !== null).length
  const hasCurrent = record?.current !== undefined && record?.current !== null
  if (!hasCurrent && active >= TOPIC_CURRENT_MAX) {
    return fail('CAPACITY', `active topics exceed ${TOPIC_CURRENT_MAX}; forget a topic first`)
  }
  const rec: TopicRecord = record ? record : { history: [] }
  if (rec.current) {
    rec.history.push({ ...rec.current, retiredAt: now })
  }
  const current = { id: newId('t', now), text, approvedAt: now, source: { ...source } }
  rec.current = current
  delete rec.forgotten
  delete rec.forgottenAt
  next.topics[topic] = rec
  return { current }
}

/** Outcome of approving a candidate. */
export interface ApproveValue {
  proposalId: string
  outcome: 'topic-approved' | 'canon-added' | 'canon-confirmed'
  canonRevision: number
  clauseId?: string
}

/**
 * Approve a candidate: verify `--expect`, re-evaluate current applicable canon
 * conflicts, then apply. Conflict / stale / validation failures leave no state.
 */
export function approveCandidate(
  ledger: MemoryLedger,
  id: string,
  options: CandidateTransactionOptions,
): LayerResult<ApproveValue> {
  const now = options.now ?? Date.now()
  const proposal = Object.hasOwn(ledger.proposals, id) ? ledger.proposals[id] : undefined
  if (!proposal) return fail('NOT_FOUND', `proposal not found: ${id}`)
  if (proposal.status !== 'candidate') return fail('NOT_CANDIDATE', `proposal is not a candidate: ${id}`)
  const stale = tokenIsStale(ledger, options)
  if (stale) return stale
  const conflicts = evaluateCandidateConflicts(ledger, proposal, options.otherLedger)
  if (conflicts.length > 0) {
    return fail('CONFLICT', 'candidate conflicts with current canon; use /memory resolve', { conflicts })
  }
  const next = structuredClone(ledger)
  const p = next.proposals[id]!
  if (p.layer === 'topic') {
    const applied = applyTopicCurrent(next, p.topic, p.text, p.source, now)
    if ('ok' in applied) return applied
    markTerminal(p, 'approved', undefined, now)
    next.revision += 1
    const problem = finalize(next, options.otherLedger)
    if (problem) return problem
    return ok(next, { proposalId: id, outcome: 'topic-approved', canonRevision: next.canon.revision })
  }
  const shape = classifyCanonShape(next.canon.clauses, p.topics, p.text)
  if (shape === 'replace' || shape === 'confirm') {
    // A replace would have been a conflict above; confirm means identical topics+text.
    if (shape === 'replace') return fail('INVALID_STATE', 'unexpected canon conflict shape at approval')
    markTerminal(p, 'approved', 'confirmed', now)
    next.revision += 1
    const problem = finalize(next, options.otherLedger)
    if (problem) return problem
    return ok(next, { proposalId: id, outcome: 'canon-confirmed', canonRevision: next.canon.revision })
  }
  if (shape !== 'new') return fail('INVALID_STATE', 'canon candidate topics no longer fit the current canon')
  const clauseId = newId('c', now)
  next.canon.history.push({ revision: next.canon.revision, updatedAt: next.canon.updatedAt, clauses: structuredClone(next.canon.clauses) })
  next.canon.clauses.push({ id: clauseId, topics: [...p.topics], text: p.text })
  next.canon.revision += 1
  next.canon.updatedAt = now
  markTerminal(p, 'approved', undefined, now)
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { proposalId: id, outcome: 'canon-added', canonRevision: next.canon.revision, clauseId })
}

/** Reject a candidate; no token needed and no current/canon change. */
export function rejectCandidate(ledger: MemoryLedger, id: string, options: { now?: number } = {}): LayerResult<{ proposalId: string }> {
  const now = options.now ?? Date.now()
  const proposal = Object.hasOwn(ledger.proposals, id) ? ledger.proposals[id] : undefined
  if (!proposal) return fail('NOT_FOUND', `proposal not found: ${id}`)
  if (proposal.status !== 'candidate') return fail('NOT_CANDIDATE', `proposal is not a candidate: ${id}`)
  const next = structuredClone(ledger)
  markTerminal(next.proposals[id]!, 'retired', 'rejected', now)
  next.revision += 1
  const problem = finalize(next)
  if (problem) return problem
  return ok(next, { proposalId: id })
}

/** Resolve a conflicting candidate by keeping the canon; canon is unchanged. */
export function resolveKeepCanon(
  ledger: MemoryLedger,
  id: string,
  options: CandidateTransactionOptions,
): LayerResult<{ proposalId: string; outcome: 'keep-canon'; canonRevision: number }> {
  const now = options.now ?? Date.now()
  const proposal = Object.hasOwn(ledger.proposals, id) ? ledger.proposals[id] : undefined
  if (!proposal) return fail('NOT_FOUND', `proposal not found: ${id}`)
  if (proposal.status !== 'candidate') return fail('NOT_CANDIDATE', `proposal is not a candidate: ${id}`)
  const stale = tokenIsStale(ledger, options)
  if (stale) return stale
  const conflicts = evaluateCandidateConflicts(ledger, proposal, options.otherLedger)
  if (conflicts.length === 0) return fail('NO_CONFLICT', 'no conflict to resolve; run /memory show then approve')
  const next = structuredClone(ledger)
  markTerminal(next.proposals[id]!, 'retired', 'keep-canon', now)
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { proposalId: id, outcome: 'keep-canon', canonRevision: next.canon.revision })
}

/** Result of overwrite-canon resolution. */
export interface OverwriteValue {
  proposalId: string
  outcome: 'overwritten' | 'already-applied'
  canonRevision: number
  clauseId?: string
}

/**
 * Conflict overwrite (§4.3 #6): only the candidate's own canon is modified.
 * Topics of intersecting own clauses are narrowed (remaining topics keep the
 * old text/id); fully absorbed clauses are removed; one clause with T/candidate
 * text is added. If exactly one fully absorbed clause has exactly T, its id is
 * reused (and its position kept); otherwise a new id is allocated.
 */
export function resolveOverwriteCanon(
  ledger: MemoryLedger,
  id: string,
  options: CandidateTransactionOptions,
): LayerResult<OverwriteValue> {
  const now = options.now ?? Date.now()
  const proposal = Object.hasOwn(ledger.proposals, id) ? ledger.proposals[id] : undefined
  if (!proposal) return fail('NOT_FOUND', `proposal not found: ${id}`)
  if (proposal.status !== 'candidate') return fail('NOT_CANDIDATE', `proposal is not a candidate: ${id}`)
  const stale = tokenIsStale(ledger, options)
  if (stale) return stale
  const conflicts = evaluateCandidateConflicts(ledger, proposal, options.otherLedger)
  if (conflicts.length === 0) return fail('NO_CONFLICT', 'no conflict to resolve; run /memory show then approve')
  const topics = [...candidateTopics(proposal)].sort()
  const text = proposal.text
  const next = structuredClone(ledger)
  const p = next.proposals[id]!
  const exact = next.canon.clauses.find(clause => clause.text === text && sameTopicSet(clause.topics, topics))
  if (exact) {
    markTerminal(p, 'resolved', 'already-applied', now)
    next.revision += 1
    const problem = finalize(next, options.otherLedger)
    if (problem) return problem
    return ok(next, { proposalId: id, outcome: 'already-applied', canonRevision: next.canon.revision })
  }
  const oldClauses = next.canon.clauses
  const remaining: Array<{ clause: CanonClause; oldIndex: number }> = []
  const absorbed: Array<{ clause: CanonClause; oldIndex: number }> = []
  oldClauses.forEach((clause, oldIndex) => {
    const overlap = intersect(clause.topics, topics)
    if (overlap.length === 0) {
      remaining.push({ clause, oldIndex })
      return
    }
    const rest = clause.topics.filter(topic => !topics.includes(topic))
    if (rest.length === 0) absorbed.push({ clause, oldIndex })
    else remaining.push({ clause: { ...clause, topics: rest }, oldIndex })
  })
  let clauseId = newId('c', now)
  let insertAt = remaining.length
  if (absorbed.length === 1 && sameTopicSet(absorbed[0]!.clause.topics, topics)) {
    clauseId = absorbed[0]!.clause.id
    insertAt = remaining.filter(item => item.oldIndex < absorbed[0]!.oldIndex).length
  }
  const newClauses: CanonClause[] = remaining.map(item => item.clause)
  newClauses.splice(insertAt, 0, { id: clauseId, topics, text })
  next.canon.history.push({ revision: next.canon.revision, updatedAt: next.canon.updatedAt, clauses: structuredClone(oldClauses) })
  next.canon.clauses = newClauses
  next.canon.revision += 1
  next.canon.updatedAt = now
  markTerminal(p, 'resolved', 'overwrite-canon', now)
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { proposalId: id, outcome: 'overwritten', canonRevision: next.canon.revision, clauseId })
}

// ---- direct human writes ----

/** Input for `/memory decide`: human direct topic decision. */
export interface DecideTopicInput {
  topic: string
  text: string
  source: MemorySource
}

/** Result of deciding a topic: a direct current or a pending conflict candidate. */
export type DecideValue =
  | { kind: 'current'; topic: string; id: string }
  | { kind: 'candidate'; id: string }

/**
 * Human direct topic decision: without conflicts writes/replaces current; on
 * conflict it does not touch current and instead records a candidate that must
 * go through `show` + `resolve`.
 */
export function decideTopic(
  ledger: MemoryLedger,
  input: DecideTopicInput,
  options: ProposeOptions = {},
): LayerResult<DecideValue> {
  const now = options.now ?? Date.now()
  const invalid = validateTopicInput(input.topic, input.text) ?? validateSourceShape(input.source)
  if (invalid) return invalid
  const conflicts = canonConflictItems(ledger.scope, [input.topic], input.text, ledger, options.otherLedger)
  if (conflicts.length > 0) {
    const proposed = proposeTopic(ledger, input, { ...options, now })
    if (!proposed.ok) return proposed
    return ok(proposed.ledger, { kind: 'candidate', id: proposed.value.id })
  }
  const next = structuredClone(ledger)
  const applied = applyTopicCurrent(next, input.topic, input.text, input.source, now)
  if ('ok' in applied) return applied
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { kind: 'current', topic: input.topic, id: applied.current.id })
}

/** Forget a topic's current decision (moves it to bounded audit history). */
export function forgetTopic(ledger: MemoryLedger, topic: string, options: { now?: number } = {}): LayerResult<{ topic: string }> {
  const now = options.now ?? Date.now()
  const record = ledger.topics[topic]
  if (!record || !record.current) return fail('NOT_FOUND', `active topic not found: ${topic}`)
  const next = structuredClone(ledger)
  const target = next.topics[topic]!
  target.history.push({ ...target.current!, retiredAt: now })
  target.current = null
  target.forgotten = true
  target.forgottenAt = now
  next.revision += 1
  const problem = finalize(next)
  if (problem) return problem
  return ok(next, { topic })
}

/** One human Canon edit operation. */
export type CanonEditInput =
  | { op: 'add'; topics: string[]; text: string }
  | { op: 'edit'; clauseId: string; topics?: string[]; text?: string }
  | { op: 'remove'; clauseId: string }

/** Result of a direct canon edit, including own-scope currents now conflicting. */
export interface CanonEditValue {
  changed: boolean
  canonRevision: number
  affectedTopics: Array<{ topic: string; clauseIds: string[] }>
}

/**
 * Human direct canon editing (`/memory canon add|edit|remove`). No self
 * conflict adjudication, but schema, topics-disjointness, budgets and credential
 * checks still apply. Reports own-scope Topic currents that now conflict with
 * this canon; it never modifies them.
 */
export function editCanon(
  ledger: MemoryLedger,
  input: CanonEditInput,
  options: { now?: number; otherLedger?: MemoryLedger | null } = {},
): LayerResult<CanonEditValue> {
  const now = options.now ?? Date.now()
  if (input.op === 'add') {
    const topics = normalizeCanonTopics(input.topics)
    if (!topics) return fail('INVALID_INPUT', 'topics must be 1..8 unique valid slugs')
    const invalid = validateCanonText(input.text)
    if (invalid) return invalid
    if (ledger.canon.clauses.some(clause => intersect(clause.topics, topics).length > 0)) {
      return fail('INVALID_INPUT', 'canon topics must be pairwise disjoint; use edit for an existing clause')
    }
    const next = structuredClone(ledger)
    next.canon.history.push({ revision: next.canon.revision, updatedAt: next.canon.updatedAt, clauses: structuredClone(next.canon.clauses) })
    next.canon.clauses.push({ id: newId('c', now), topics, text: input.text })
    next.canon.revision += 1
    next.canon.updatedAt = now
    next.revision += 1
    const problem = finalize(next, options.otherLedger)
    if (problem) return problem
    return ok(next, { changed: true, canonRevision: next.canon.revision, affectedTopics: ownScopeTopicConflicts(next) })
  }
  if (input.op === 'edit') {
    const index = ledger.canon.clauses.findIndex(clause => clause.id === input.clauseId)
    if (index < 0) return fail('NOT_FOUND', `canon clause not found: ${input.clauseId}`)
    const old = ledger.canon.clauses[index]!
    let topics = old.topics
    if (input.topics !== undefined) {
      const normalized = normalizeCanonTopics(input.topics)
      if (!normalized) return fail('INVALID_INPUT', 'topics must be 1..8 unique valid slugs')
      topics = normalized
    }
    const text = input.text ?? old.text
    const invalid = validateCanonText(text)
    if (invalid) return invalid
    if (sameTopicSet(topics, old.topics) && text === old.text) {
      return ok(ledger, { changed: false, canonRevision: ledger.canon.revision, affectedTopics: ownScopeTopicConflicts(ledger) })
    }
    if (ledger.canon.clauses.some((clause, i) => i !== index && intersect(clause.topics, topics).length > 0)) {
      return fail('INVALID_INPUT', 'canon topics must be pairwise disjoint; re-partition explicitly')
    }
    const next = structuredClone(ledger)
    next.canon.history.push({ revision: next.canon.revision, updatedAt: next.canon.updatedAt, clauses: structuredClone(next.canon.clauses) })
    next.canon.clauses[index] = { id: old.id, topics, text }
    next.canon.revision += 1
    next.canon.updatedAt = now
    next.revision += 1
    const problem = finalize(next, options.otherLedger)
    if (problem) return problem
    return ok(next, { changed: true, canonRevision: next.canon.revision, affectedTopics: ownScopeTopicConflicts(next) })
  }
  const index = ledger.canon.clauses.findIndex(clause => clause.id === input.clauseId)
  if (index < 0) return fail('NOT_FOUND', `canon clause not found: ${input.clauseId}`)
  const next = structuredClone(ledger)
  next.canon.history.push({ revision: next.canon.revision, updatedAt: next.canon.updatedAt, clauses: structuredClone(next.canon.clauses) })
  next.canon.clauses.splice(index, 1)
  next.canon.revision += 1
  next.canon.updatedAt = now
  next.revision += 1
  const problem = finalize(next, options.otherLedger)
  if (problem) return problem
  return ok(next, { changed: true, canonRevision: next.canon.revision, affectedTopics: ownScopeTopicConflicts(next) })
}

function ownScopeTopicConflicts(ledger: MemoryLedger): Array<{ topic: string; clauseIds: string[] }> {
  const out: Array<{ topic: string; clauseIds: string[] }> = []
  for (const [topic, record] of Object.entries(ledger.topics)) {
    if (!record.current) continue
    const clauseIds = ledger.canon.clauses
      .filter(clause => clause.topics.includes(topic) && clause.text !== record.current!.text)
      .map(clause => clause.id)
    if (clauseIds.length > 0) out.push({ topic, clauseIds })
  }
  return out.sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0))
}
