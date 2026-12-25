/**
 * Memory ledger schema v3, limits, retention and atomic persistence
 * (design-memory §5.2/§5.3).
 *
 * `validateLedger` is the fail-closed gate: a hand-edited file that breaks the
 * schema, a keeps/invariant limit or a content budget is rejected without being
 * overwritten. Mutations call `pruneLedger` before saving so every bounded
 * collection stays within its cap.
 *
 * @module dsh-enhance/features/memory/store
 */

import { readFileSync } from 'node:fs'
import { atomicWriteFile } from '../../shared/atomic-write.js'
import { isNonNegInt, isPlainObject } from '../../shared/validate.js'

/** Schema version stored in every ledger file. */
export const MEMORY_SCHEMA_VERSION = 3

// ---- limits (design §5.3; tests pin these) ----
export const HANDOFF_KEEP = 3
export const HANDOFF_MAX_CHARS = 600
export const HANDOFF_STREAMS_MAX = 16
export const HANDOFF_ARCHIVE_KEEP = 50
export const TOPIC_CURRENT_MAX = 24
export const TOPIC_TEXT_MAX = 240
export const TOPIC_HISTORY_KEEP = 5
export const TOPIC_HISTORY_TOTAL_KEEP = 100
export const CANON_MAX_CHARS = 2000
export const CANON_TOPICS_PER_CLAUSE_MAX = 8
export const CANON_HISTORY_KEEP = 10
export const PROPOSAL_MAX = 32
export const PROPOSAL_HISTORY_KEEP = 50
export const SCOPE_BLOCK_MAX_CHARS = 4000
export const SLUG_MAX_CHARS = 48

/** `profile` or `project`: the two independent storage scopes. */
export type MemoryScope = 'profile' | 'project'

/** Provenance of a topic current / candidate. */
export interface MemorySource {
  kind: string
  sessionId?: string
}

/** One clause of the single current canon. */
export interface CanonClause {
  id: string
  /** Sorted, unique, non-empty; pairwise disjoint across clauses of one canon. */
  topics: string[]
  text: string
}

/** One archived canon snapshot (audit only). */
export interface CanonHistoryEntry {
  revision: number
  updatedAt: number
  clauses: CanonClause[]
}

/** Current canon plus bounded audit history. */
export interface CanonState {
  revision: number
  updatedAt: number
  clauses: CanonClause[]
  history: CanonHistoryEntry[]
}

/** A currently effective Topic decision. */
export interface TopicCurrent {
  id: string
  text: string
  approvedAt: number
  source: MemorySource
}

/** A superseded / forgotten Topic decision (audit only). */
export interface TopicHistoryEntry extends TopicCurrent {
  retiredAt: number
}

/** One topic's state in a scope. */
export interface TopicRecord {
  current?: TopicCurrent | null
  history: TopicHistoryEntry[]
  forgotten?: boolean
  forgottenAt?: number
}

/** One active handoff entry. */
export interface HandoffEntry {
  id: string
  seq: number
  stream: string
  sessionId: string
  createdAt: number
  summary: string
  next: string
  open?: string
  conflictsWith?: string[]
}

/** Why an active handoff left the active list. */
export type HandoffArchiveReason = 'rolled' | 'forgotten' | 'stream-forgotten'

/** Audit copy of an evicted or forgotten handoff. */
export interface HandoffArchiveEntry extends HandoffEntry {
  archivedAt: number
  archiveReason: HandoffArchiveReason
}

/** Conflict items in a candidate's non-authoritative display snapshot. */
export interface CanonConflictItem {
  scope: MemoryScope
  canonRevision: number
  clauseIds: string[]
}

/** UI snapshot only; never an approval authority. */
export interface ConflictSnapshot {
  checkedAt: number
  canonRevisions: { profile: number; project?: number }
  items: CanonConflictItem[]
}

/** Candidate lifecycle states. */
export type ProposalStatus = 'candidate' | 'approved' | 'retired' | 'resolved'

/** Resolution recorded on terminal proposals (where applicable). */
export type ProposalResolution =
  | 'confirmed'
  | 'keep-canon'
  | 'overwrite-canon'
  | 'rejected'
  | 'already-applied'

interface ProposalBase {
  status: ProposalStatus
  text: string
  source: MemorySource
  createdAt: number
  resolution?: ProposalResolution
  resolvedAt?: number
  /** Non-authoritative display snapshot; stale is decided only by --expect. */
  conflict?: ConflictSnapshot
}

/** A proposed single-topic decision. */
export interface TopicProposal extends ProposalBase {
  layer: 'topic'
  topic: string
}

/** A proposed canon clause with aligned topics[] shape. */
export interface CanonProposal extends ProposalBase {
  layer: 'canon'
  topics: string[]
}

/** A candidate/terminal proposal. */
export type MemoryProposal = TopicProposal | CanonProposal

/** One scope's ledger document. */
export interface MemoryLedger {
  schema: typeof MEMORY_SCHEMA_VERSION
  scope: MemoryScope
  revision: number
  writeSeq: number
  /** Original profile name for profile ledgers (file name is base64url key). */
  profileId?: string
  canon: CanonState
  topics: Record<string, TopicRecord>
  handoffs: HandoffEntry[]
  handoffArchive: HandoffArchiveEntry[]
  proposals: Record<string, MemoryProposal>
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/
const MAX_ID_CHARS = 120

/** Whether a value is a valid topic/stream slug (also rejects `__proto__`). */
export function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= SLUG_MAX_CHARS && SLUG_PATTERN.test(value)
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isValidId(value: unknown): value is string {
  return isNonEmptyText(value) && value.length <= MAX_ID_CHARS && !/[\r\n\u0000]/.test(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isSortedUniqueSlugs(value: unknown, maxCount: number): value is string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxCount) return false
  const seen = new Set<string>()
  let previous: string | undefined
  for (const item of value) {
    if (!isValidSlug(item) || seen.has(item)) return false
    if (previous !== undefined && !(previous < item)) return false
    seen.add(item)
    previous = item
  }
  return true
}

function validateSource(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'source must be an object'
  if (!isNonEmptyText(value.kind) || value.kind.length > 64) return 'source.kind must be a short non-empty string'
  if (value.sessionId !== undefined && (typeof value.sessionId !== 'string' || value.sessionId.length > 200)) {
    return 'source.sessionId must be a string'
  }
  return undefined
}

function validateClause(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'clause must be an object'
  if (!isValidId(value.id)) return 'clause.id must be a valid id'
  if (!isSortedUniqueSlugs(value.topics, CANON_TOPICS_PER_CLAUSE_MAX)) {
    return `clause.topics must be 1..${CANON_TOPICS_PER_CLAUSE_MAX} sorted unique slugs`
  }
  if (!isNonEmptyText(value.text)) return 'clause.text must be non-empty'
  if (value.text.length > CANON_MAX_CHARS) return 'clause.text exceeds CANON_MAX_CHARS'
  return undefined
}

function validateClauseList(value: unknown, budget: boolean): string | undefined {
  if (!Array.isArray(value)) return 'clauses must be an array'
  const ids = new Set<string>()
  const topics = new Set<string>()
  let totalChars = 0
  for (const raw of value) {
    const err = validateClause(raw)
    if (err) return err
    const clause = raw as unknown as CanonClause
    if (ids.has(clause.id)) return `duplicate clause id: ${clause.id}`
    ids.add(clause.id)
    for (const topic of clause.topics) {
      if (topics.has(topic)) return `canon clause topics must be pairwise disjoint: ${topic}`
      topics.add(topic)
    }
    totalChars += clause.text.length
  }
  if (budget && totalChars > CANON_MAX_CHARS) return `canon text exceeds CANON_MAX_CHARS (${totalChars})`
  return undefined
}

function validateCanon(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'canon must be an object'
  if (!isNonNegInt(value.revision)) return 'canon.revision must be a non-negative int'
  if (!isNonNegInt(value.updatedAt)) return 'canon.updatedAt must be a non-negative int'
  const clausesErr = validateClauseList(value.clauses, true)
  if (clausesErr) return `canon.clauses: ${clausesErr}`
  if (!Array.isArray(value.history)) return 'canon.history must be an array'
  if (value.history.length > CANON_HISTORY_KEEP) return `canon.history exceeds ${CANON_HISTORY_KEEP}`
  for (const snapshot of value.history) {
    if (!isPlainObject(snapshot)) return 'canon.history entry must be an object'
    if (!isNonNegInt(snapshot.revision)) return 'canon.history.revision must be a non-negative int'
    if (!isNonNegInt(snapshot.updatedAt)) return 'canon.history.updatedAt must be a non-negative int'
    const err = validateClauseList(snapshot.clauses, false)
    if (err) return `canon.history.clauses: ${err}`
  }
  return undefined
}

function validateTopicEntry(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'topic entry must be an object'
  if (!isValidId(value.id)) return 'topic entry id must be a valid id'
  if (!isNonEmptyText(value.text)) return 'topic text must be non-empty'
  if (value.text.length > TOPIC_TEXT_MAX) return `topic text exceeds ${TOPIC_TEXT_MAX}`
  if (!isNonNegInt(value.approvedAt)) return 'topic approvedAt must be a non-negative int'
  return validateSource(value.source)
}

function validateTopicRecord(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'topic record must be an object'
  if (value.current !== undefined && value.current !== null) {
    const err = validateTopicEntry(value.current)
    if (err) return `current: ${err}`
  }
  if (value.forgotten !== undefined && typeof value.forgotten !== 'boolean') return 'forgotten must be boolean'
  if (value.forgottenAt !== undefined && !isNonNegInt(value.forgottenAt)) return 'forgottenAt must be a non-negative int'
  if (value.forgotten === true && value.current !== undefined && value.current !== null) {
    return 'forgotten topic cannot keep a current entry'
  }
  if (!Array.isArray(value.history)) return 'history must be an array'
  if (value.history.length > TOPIC_HISTORY_KEEP) return `topic history exceeds ${TOPIC_HISTORY_KEEP}`
  for (const raw of value.history) {
    if (!isPlainObject(raw)) return 'history entry must be an object'
    const err = validateTopicEntry(raw)
    if (err) return `history entry: ${err}`
    if (!isNonNegInt(raw.retiredAt)) return 'history.retiredAt must be a non-negative int'
  }
  return undefined
}

function validateHandoffBase(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'handoff must be an object'
  if (!isValidId(value.id)) return 'handoff.id must be a valid id'
  if (!isNonNegInt(value.seq) || value.seq < 1) return 'handoff.seq must be a positive int'
  if (!isValidSlug(value.stream)) return 'handoff.stream must be a valid slug'
  if (!isNonEmptyText(value.sessionId) || value.sessionId.length > 200) return 'handoff.sessionId must be a short non-empty string'
  if (!isNonNegInt(value.createdAt)) return 'handoff.createdAt must be a non-negative int'
  if (!isNonEmptyText(value.summary)) return 'handoff.summary must be non-empty'
  if (!isNonEmptyText(value.next)) return 'handoff.next must be non-empty'
  if (value.open !== undefined && typeof value.open !== 'string') return 'handoff.open must be a string'
  if (value.conflictsWith !== undefined) {
    if (!isStringArray(value.conflictsWith) || value.conflictsWith.length > 32) return 'handoff.conflictsWith must be a string array'
  }
  const total = value.summary.length
    + (value.next as string).length
    + ((value.open as string | undefined)?.length ?? 0)
  if (total > HANDOFF_MAX_CHARS) return `handoff text exceeds ${HANDOFF_MAX_CHARS} (${total})`
  return undefined
}

function validateTopicsMap(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'topics must be an object'
  let active = 0
  let historyTotal = 0
  for (const [topic, record] of Object.entries(value)) {
    if (!isValidSlug(topic)) return `invalid topic slug: ${topic}`
    const err = validateTopicRecord(record)
    if (err) return `topics.${topic}: ${err}`
    const rec = record as TopicRecord
    if (rec.current !== undefined && rec.current !== null) active++
    historyTotal += rec.history.length
  }
  if (active > TOPIC_CURRENT_MAX) return `active topics exceed ${TOPIC_CURRENT_MAX}`
  if (historyTotal > TOPIC_HISTORY_TOTAL_KEEP) return `topic history total exceeds ${TOPIC_HISTORY_TOTAL_KEEP}`
  return undefined
}

function validateHandoffs(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'handoffs must be an array'
  if (value.length > HANDOFF_STREAMS_MAX * HANDOFF_KEEP) return 'too many active handoffs'
  const byStream = new Map<string, number>()
  const ids = new Set<string>()
  for (const raw of value) {
    const err = validateHandoffBase(raw)
    if (err) return err
    const entry = raw as unknown as HandoffEntry
    if (ids.has(entry.id)) return `duplicate handoff id: ${entry.id}`
    ids.add(entry.id)
    const count = (byStream.get(entry.stream) ?? 0) + 1
    if (count > HANDOFF_KEEP) return `stream ${entry.stream} exceeds ${HANDOFF_KEEP} handoffs`
    byStream.set(entry.stream, count)
  }
  if (byStream.size > HANDOFF_STREAMS_MAX) return `handoff streams exceed ${HANDOFF_STREAMS_MAX}`
  return undefined
}

function validateHandoffArchive(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'handoffArchive must be an array'
  if (value.length > HANDOFF_ARCHIVE_KEEP) return `handoffArchive exceeds ${HANDOFF_ARCHIVE_KEEP}`
  for (const raw of value) {
    const err = validateHandoffBase(raw)
    if (err) return `archive: ${err}`
    if (!isPlainObject(raw)) return 'archive entry must be an object'
    if (!isNonNegInt(raw.archivedAt)) return 'archive.archivedAt must be a non-negative int'
    if (!['rolled', 'forgotten', 'stream-forgotten'].includes(raw.archiveReason as string)) {
      return 'archive.archiveReason is invalid'
    }
  }
  return undefined
}

function validateConflictSnapshot(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'conflict must be an object'
  if (!isNonNegInt(value.checkedAt)) return 'conflict.checkedAt must be a non-negative int'
  if (!isPlainObject(value.canonRevisions)) return 'conflict.canonRevisions must be an object'
  if (!isNonNegInt(value.canonRevisions.profile)) return 'conflict.canonRevisions.profile must be a non-negative int'
  if (value.canonRevisions.project !== undefined && !isNonNegInt(value.canonRevisions.project)) {
    return 'conflict.canonRevisions.project must be a non-negative int'
  }
  if (!Array.isArray(value.items)) return 'conflict.items must be an array'
  for (const item of value.items) {
    if (!isPlainObject(item)) return 'conflict item must be an object'
    if (item.scope !== 'profile' && item.scope !== 'project') return 'conflict item scope is invalid'
    if (!isNonNegInt(item.canonRevision)) return 'conflict item canonRevision is invalid'
    if (!isStringArray(item.clauseIds)) return 'conflict item clauseIds must be strings'
  }
  return undefined
}

function validateProposal(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'proposal must be an object'
  if (value.layer !== 'topic' && value.layer !== 'canon') return 'proposal.layer is invalid'
  const allowedStatus = ['candidate', 'approved', 'retired', 'resolved']
  if (!allowedStatus.includes(value.status as string)) return 'proposal.status is invalid'
  if (value.layer === 'topic') {
    if (!isValidSlug(value.topic)) return 'topic proposal needs a valid topic slug'
    if (value.topics !== undefined) return 'topic proposal must not carry topics[]'
  } else {
    if (!isSortedUniqueSlugs(value.topics, CANON_TOPICS_PER_CLAUSE_MAX)) {
      return 'canon proposal needs sorted unique topics[]'
    }
    if (value.topic !== undefined) return 'canon proposal must carry topics[] not topic'
  }
  if (!isNonEmptyText(value.text)) return 'proposal.text must be non-empty'
  if (value.layer === 'topic' && value.text.length > TOPIC_TEXT_MAX) return 'topic proposal text too long'
  if (value.layer === 'canon' && value.text.length > CANON_MAX_CHARS) return 'canon proposal text too long'
  const sourceErr = validateSource(value.source)
  if (sourceErr) return sourceErr
  if (!isNonNegInt(value.createdAt)) return 'proposal.createdAt must be a non-negative int'
  if (value.resolvedAt !== undefined && !isNonNegInt(value.resolvedAt)) return 'proposal.resolvedAt must be a non-negative int'
  const resolutions = ['confirmed', 'keep-canon', 'overwrite-canon', 'rejected', 'already-applied']
  if (value.resolution !== undefined && !resolutions.includes(value.resolution as string)) return 'proposal.resolution is invalid'
  if (value.status === 'candidate' && (value.resolution !== undefined || value.resolvedAt !== undefined)) {
    return 'candidate proposal cannot carry resolution/resolvedAt'
  }
  if (value.conflict !== undefined) return validateConflictSnapshot(value.conflict)
  return undefined
}

function validateProposals(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'proposals must be an object'
  let candidates = 0
  let terminal = 0
  for (const [id, raw] of Object.entries(value)) {
    if (!isValidId(id)) return `invalid proposal id: ${id}`
    const err = validateProposal(raw)
    if (err) return `proposals.${id}: ${err}`
    if ((raw as MemoryProposal).status === 'candidate') candidates++
    else terminal++
  }
  if (candidates > PROPOSAL_MAX) return `candidate proposals exceed ${PROPOSAL_MAX}`
  if (terminal > PROPOSAL_HISTORY_KEEP) return `terminal proposals exceed ${PROPOSAL_HISTORY_KEEP}`
  return undefined
}

/**
 * Validate one complete ledger. Returns undefined when valid, otherwise a
 * specific reason string. Never throws.
 */
export function validateLedger(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'ledger must be an object'
  if (value.schema !== MEMORY_SCHEMA_VERSION) return `unsupported schema: ${String(value.schema)}`
  if (value.scope !== 'profile' && value.scope !== 'project') return 'scope must be profile or project'
  if (!isNonNegInt(value.revision)) return 'revision must be a non-negative int'
  if (!isNonNegInt(value.writeSeq)) return 'writeSeq must be a non-negative int'
  if (value.profileId !== undefined && !isNonEmptyText(value.profileId)) return 'profileId must be a non-empty string'
  const canonErr = validateCanon(value.canon)
  if (canonErr) return canonErr
  const topicsErr = validateTopicsMap(value.topics)
  if (topicsErr) return topicsErr
  const handoffsErr = validateHandoffs(value.handoffs)
  if (handoffsErr) return handoffsErr
  const archiveErr = validateHandoffArchive(value.handoffArchive)
  if (archiveErr) return archiveErr
  return validateProposals(value.proposals)
}

/** True when a value is a structurally valid v3 ledger. */
export function isValidLedger(value: unknown): value is MemoryLedger {
  return validateLedger(value) === undefined
}

/** Create a valid empty ledger for a scope. */
export function createEmptyLedger(scope: MemoryScope, now: number = Date.now(), profileId?: string): MemoryLedger {
  return {
    schema: MEMORY_SCHEMA_VERSION,
    scope,
    revision: 0,
    writeSeq: 0,
    ...(profileId !== undefined ? { profileId } : {}),
    canon: { revision: 0, updatedAt: now, clauses: [], history: [] },
    topics: {},
    handoffs: [],
    handoffArchive: [],
    proposals: {},
  }
}

/** Result of loading one ledger file without throwing. */
export type LedgerLoadResult =
  | { readonly ok: true; readonly ledger: MemoryLedger; readonly existed: boolean }
  | { readonly ok: false; readonly code: 'corrupt' | 'unknown-schema' | 'invalid' | 'unreadable'; readonly reason: string }

/**
 * Read and validate a ledger. Missing file = empty ledger. Corrupt/unknown
 * schema/invalid content = explicit failure (caller must fail closed and must
 * not overwrite the file). The returned ledger is a plain parsed object.
 */
export function loadLedger(
  file: string,
  scope: MemoryScope,
  options: { readonly now?: number; readonly profileId?: string } = {},
): LedgerLoadResult {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: true, ledger: createEmptyLedger(scope, options.now, options.profileId), existed: false }
    }
    return { ok: false, code: 'unreadable', reason: 'memory ledger unreadable' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, code: 'corrupt', reason: 'invalid memory JSON' }
  }
  if (isPlainObject(parsed) && parsed.schema !== undefined && parsed.schema !== MEMORY_SCHEMA_VERSION) {
    return { ok: false, code: 'unknown-schema', reason: `unsupported memory schema: ${String(parsed.schema)}` }
  }
  const err = validateLedger(parsed)
  if (err) return { ok: false, code: 'invalid', reason: err }
  const ledger = parsed as MemoryLedger
  if (ledger.scope !== scope) {
    return { ok: false, code: 'invalid', reason: `scope mismatch: expected ${scope}, got ${ledger.scope}` }
  }
  return { ok: true, ledger, existed: true }
}

/**
 * Validate and atomically write a ledger (tmp + rename). Throws when invalid so
 * a caller can never persist an out-of-invariant document.
 */
export function saveLedger(file: string, ledger: MemoryLedger): void {
  const err = validateLedger(ledger)
  if (err) throw new Error(`invalid memory ledger: ${err}`)
  atomicWriteFile(file, JSON.stringify(ledger, null, 2) + '\n')
}

// ---- bounded retention ----

/** Keep only the newest `HANDOFF_ARCHIVE_KEEP` audit entries (newest last). */
export function pruneHandoffArchive(ledger: MemoryLedger): void {
  if (ledger.handoffArchive.length > HANDOFF_ARCHIVE_KEEP) {
    ledger.handoffArchive = ledger.handoffArchive.slice(-HANDOFF_ARCHIVE_KEEP)
  }
}

/** Cap each topic history and total audit versions; drop empty topic keys. */
export function pruneTopicHistory(ledger: MemoryLedger): void {
  const all: Array<{ topic: string; entry: TopicHistoryEntry }> = []
  for (const [topic, record] of Object.entries(ledger.topics)) {
    if (record.history.length > TOPIC_HISTORY_KEEP) {
      record.history = record.history.slice(-TOPIC_HISTORY_KEEP)
    }
    for (const entry of record.history) all.push({ topic, entry })
  }
  let excess = all.length - TOPIC_HISTORY_TOTAL_KEEP
  if (excess > 0) {
    all.sort((a, b) => a.entry.retiredAt - b.entry.retiredAt)
    const drop = new Set<TopicHistoryEntry>()
    for (const item of all) {
      if (excess <= 0) break
      drop.add(item.entry)
      excess--
    }
    for (const record of Object.values(ledger.topics)) {
      record.history = record.history.filter(entry => !drop.has(entry))
    }
  }
  for (const [topic, record] of Object.entries(ledger.topics)) {
    const hasCurrent = record.current !== undefined && record.current !== null
    if (!hasCurrent && record.history.length === 0) delete ledger.topics[topic]
  }
}

/** Keep only the newest `CANON_HISTORY_KEEP` canon snapshots. */
export function pruneCanonHistory(ledger: MemoryLedger): void {
  if (ledger.canon.history.length > CANON_HISTORY_KEEP) {
    ledger.canon.history = ledger.canon.history.slice(-CANON_HISTORY_KEEP)
  }
}

/** Drop the oldest terminal proposals beyond `PROPOSAL_HISTORY_KEEP`; candidates are untouched. */
export function pruneProposals(ledger: MemoryLedger): void {
  const terminals: Array<{ id: string; at: number }> = []
  for (const [id, proposal] of Object.entries(ledger.proposals)) {
    if (proposal.status !== 'candidate') terminals.push({ id, at: proposal.resolvedAt ?? proposal.createdAt })
  }
  let excess = terminals.length - PROPOSAL_HISTORY_KEEP
  if (excess <= 0) return
  terminals.sort((a, b) => a.at - b.at)
  for (const item of terminals) {
    if (excess <= 0) break
    delete ledger.proposals[item.id]
    excess--
  }
}

/** Apply every bounded-audit retention rule before validating/saving. */
export function pruneLedger(ledger: MemoryLedger): void {
  pruneHandoffArchive(ledger)
  pruneTopicHistory(ledger)
  pruneCanonHistory(ledger)
  pruneProposals(ledger)
}

// ---- conservative credential detection ----

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[A-Za-z0-9_\-.]{12,}/i,
]

/**
 * Conservative "looks like a credential" check for memory text. Regexes cannot
 * find every secret, so this is a guardrail, not a guarantee; user docs must
 * still warn against writing secrets.
 */
export function looksLikeCredential(text: string): boolean {
  return CREDENTIAL_PATTERNS.some(pattern => pattern.test(text))
}
