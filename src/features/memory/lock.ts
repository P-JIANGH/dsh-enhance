/**
 * Memory transaction locks (design-memory §5.4): lock every applicable scope
 * file in a deterministic order, run a synchronous mutation, release in reverse
 * order. Uses the hardened O_EXCL lock primitive from shared/atomic-write, whose
 * takeover rule never evicts a recorded live pid.
 *
 * All mutations are expected to be synchronous (read JSON → validate → mutate →
 * atomic write); callers must not await while holding these locks.
 *
 * @module dsh-enhance/features/memory/lock
 */

import path from 'node:path'
import { acquireLockWait } from '../../shared/atomic-write.js'
import { compareKey } from '../../shared/path.js'

/** Default wait budget for acquiring each lock. */
export const MEMORY_LOCK_TIMEOUT_MS = 5000

/** Raised when a memory lock cannot be acquired within the wait budget. */
export class MemoryLockError extends Error {
  /** Stable code for doctor/command output. */
  readonly code = 'MEMORY_LOCK_UNAVAILABLE'
  /** Lock file whose acquisition failed. */
  readonly lockPath: string

  constructor(lockPath: string, reason: string) {
    super(`memory lock unavailable: ${lockPath} (${reason})`)
    this.name = 'MemoryLockError'
    this.lockPath = lockPath
  }
}

/** Options for {@link withMemoryLocks}. */
export interface MemoryLockOptions {
  /** Maximum wait per lock in milliseconds. */
  readonly timeoutMs?: number
}

/**
 * Run `fn` while holding an exclusive `.lock` beside every memory file in
 * `files`. Paths are deduplicated by platform comparison key and acquired in
 * ascending key order (so concurrent transactions acquire shared locks in the
 * same order and cannot deadlock). On any acquisition failure, already-held
 * locks are released and {@link MemoryLockError} is thrown.
 *
 * @param files - memory JSON files participating in the transaction (read or write).
 * @param fn - synchronous mutation; keep it short and side-effect-local.
 * @param options - optional timeout override.
 * @returns whatever `fn` returns.
 */
export function withMemoryLocks<T>(files: readonly string[], fn: () => T, options: MemoryLockOptions = {}): T {
  const unique = new Map<string, string>()
  for (const file of files) {
    const absolute = path.resolve(file)
    const key = compareKey(absolute)
    if (!unique.has(key)) unique.set(key, absolute)
  }
  const ordered = [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const timeoutMs = options.timeoutMs ?? MEMORY_LOCK_TIMEOUT_MS
  const held: Array<{ released: () => void }> = []
  try {
    for (const [, file] of ordered) {
      const lockPath = `${file}.lock`
      const got = acquireLockWait(lockPath, { timeoutMs })
      if (!got.ok) throw new MemoryLockError(lockPath, got.reason)
      held.push(got)
    }
    const result = fn()
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      // An async callback would outlive the locks. Fail loudly instead of
      // silently releasing the critical section before the mutation settles.
      throw new Error('withMemoryLocks callback must be synchronous')
    }
    return result
  } finally {
    for (let i = held.length - 1; i >= 0; i--) {
      try { held[i]!.released() } catch { /* best effort; never mask the mutation error */ }
    }
  }
}
