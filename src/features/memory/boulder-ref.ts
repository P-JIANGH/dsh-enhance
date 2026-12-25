/**
 * Read-only boulder references for the memory tool and stream default
 * (design-memory §4.1, §7.1).
 *
 * The boulder store is per checkout at `<header.cwd>/.dsh-enhance/boulder.json`
 * (existing repoBaseOf/storeOf semantics). Memory deliberately keeps that root
 * instead of the workingDirectory projection: the two can diverge after a
 * session changes directory, and silently borrowing another project's active
 * work would put handoffs into the wrong stream.
 *
 * @module dsh-enhance/features/memory/boulder-ref
 */

import { readBoulder } from '../boulder/store.js'

/** Minimal session shape needed for the boulder root. */
export interface BoulderSessionLike {
  readonly header?: {
    readonly cwd?: string | null
  }
}

/** Result of checking whether `workId` is backed by a passing boulder verify. */
export type WorkEvidence =
  | { readonly ok: true }
  | {
    readonly ok: false
    readonly reason:
      | 'no-boulder-root'
      | 'unknown-work'
      | 'verify-missing'
      | 'no-completion-record'
      | 'latest-not-passed'
  }

/**
 * The boulder root for a session: its original `header.cwd`, or null when the
 * session has no original project directory. Never falls back to process.cwd().
 */
export function boulderRootOf(session: BoulderSessionLike | undefined): string | null {
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string' || cwd.trim().length === 0) return null
  return cwd
}

/**
 * The current active work id for a boulder root, only when the referenced work
 * actually exists in the ledger. Dangling ids are ignored (callers fall back to
 * the `main` stream).
 */
export function activeWorkIdAt(headerCwd: string | null | undefined): string | undefined {
  if (typeof headerCwd !== 'string' || headerCwd.trim().length === 0) return undefined
  const { state } = readBoulder(headerCwd)
  const id = state.active_work_id
  if (typeof id !== 'string' || id.length === 0) return undefined
  return state.works[id] ? id : undefined
}

/**
 * Default Project stream for a write or handoff read: the active work id at the
 * session's boulder root, otherwise `main`.
 */
export function resolveDefaultStream(headerCwd: string | null | undefined): string {
  return activeWorkIdAt(headerCwd) ?? 'main'
}

/**
 * Validate a `workId` hint against the boulder ledger at `headerCwd`.
 *
 * `verify` lives on the work record (not on completion_log entries). The latest
 * completion entry for the work must be `passed`; a later failed / tampered /
 * unmeasured entry invalidates an earlier pass.
 */
export function checkWorkEvidence(headerCwd: string | null | undefined, workId: string): WorkEvidence {
  if (typeof headerCwd !== 'string' || headerCwd.trim().length === 0) {
    return { ok: false, reason: 'no-boulder-root' }
  }
  if (typeof workId !== 'string' || workId.trim().length === 0) {
    return { ok: false, reason: 'unknown-work' }
  }
  const { state } = readBoulder(headerCwd)
  const work = state.works[workId]
  if (!work) return { ok: false, reason: 'unknown-work' }
  if (typeof work.verify !== 'string' || work.verify.trim().length === 0) {
    return { ok: false, reason: 'verify-missing' }
  }
  const entries = (state.completion_log ?? []).filter(entry => entry && entry.work_id === workId)
  const latest = entries[entries.length - 1]
  if (!latest) return { ok: false, reason: 'no-completion-record' }
  if (latest.state !== 'passed') return { ok: false, reason: 'latest-not-passed' }
  return { ok: true }
}
