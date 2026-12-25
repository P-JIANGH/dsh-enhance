/**
 * Atomic file persistence + process lock, shared by the boulder store.
 * Mirrors architecture §5.5 write protocol: write-tmp-then-rename for atomic
 * replacement, and an mkdir-created lock file with stale detection.
 * @module dsh-enhance/shared/atomic-write
 */

import {
  mkdirSync, writeFileSync, renameSync, existsSync, readFileSync, statSync, rmSync,
  openSync, closeSync, unlinkSync,
} from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** Default maximum lock age in ms before a holder is treated as stale. */
export const DEFAULT_LOCK_STALE_MS = 30_000

/**
 * Atomically replace `target` with `serialized`: write a sibling temp file then
 * rename over the target (same directory ⇒ same volume, so rename is atomic).
 * @param target - destination file path.
 * @param serialized - full content to write.
 * @returns nothing.
 */
export function atomicWriteFile(target: string, serialized: string): void {
  const dir = path.dirname(target)
  mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.tmp`)
  try {
    writeFileSync(tmp, serialized, 'utf8')
    renameSync(tmp, target)
  } finally {
    // Best-effort cleanup of the temp file if rename failed or was interrupted.
    try {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
  }
}

/**
 * Read a JSON file, returning `null` on any read/parse failure (bad file must
 * not crash the session — architecture §5.5.6).
 * @param file - path.
 * @returns parsed JSON, or null when missing/unreadable/malformed.
 */
export function readJsonOrNull<T>(file: string): T | null {
  try {
    const raw = readFileSync(file, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** Result of a lock acquisition attempt. */
export type LockResult =
  | { ok: true; released: () => void }
  | { ok: false; reason: string }

/** On-disk lock owner record. */
interface LockRecord {
  pid: number
  at: number
  token: string
}

/** Sleep synchronously without busy-spinning; only used for short lock waits. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** True when an OS pid still exists (EPERM means it exists but is not ours). */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as { code?: string })?.code === 'EPERM'
  }
}

function readLockRecord(file: string): LockRecord | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<LockRecord>
    if (typeof raw.pid !== 'number' || typeof raw.at !== 'number' || typeof raw.token !== 'string') return undefined
    return { pid: raw.pid, at: raw.at, token: raw.token }
  } catch {
    return undefined
  }
}

/** Exclusive creation of a lock file. O_EXCL is the actual cross-process mutex. */
function tryCreateLock(lockPath: string): LockResult | undefined {
  const record: LockRecord = { pid: process.pid, at: Date.now(), token: randomUUID() }
  let fd: number | undefined
  let created = false
  try {
    fd = openSync(lockPath, 'wx')
    created = true
    writeFileSync(fd, JSON.stringify(record), 'utf8')
    closeSync(fd)
    fd = undefined
    let done = false
    return {
      ok: true,
      released: () => {
        if (done) return
        done = true
        try {
          if (readLockRecord(lockPath)?.token === record.token) unlinkSync(lockPath)
        } catch { /* already gone or replaced */ }
      },
    }
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd) } catch { /* ignore */ } }
    // A failed write after exclusive creation must not leave a lock nobody owns.
    if (created && (err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
      try { unlinkSync(lockPath) } catch { /* ignore */ }
    }
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return undefined
    throw err
  }
}

/**
 * A recorded holder is stale only when its pid is gone. An unreadable lock is
 * stale only once it is older than staleMs (a creator may still be writing the
 * record). A live pid is never evicted by age: a slow holder still owns its lock.
 */
function isLockStale(lockPath: string, staleMs: number): boolean {
  const record = readLockRecord(lockPath)
  if (record) return !isProcessAlive(record.pid)
  try {
    // A process may have created the file but not finished writing its record yet.
    // A young empty lock is live; only an old unreadable lock is fail-open to takeover.
    return Date.now() - statSync(lockPath).mtimeMs > staleMs
  } catch {
    return false
  }
}

/** Remove a stale lock under a second O_EXCL reaper lock, preventing double-steal. */
function reapStaleLock(lockPath: string, staleMs: number): boolean {
  const reapPath = lockPath + '.reap'
  const reap = tryCreateLock(reapPath)
  if (!reap?.ok) {
    if (existsSync(reapPath) && isLockStale(reapPath, staleMs)) {
      try { unlinkSync(reapPath) } catch { /* another reaper won */ }
    }
    return false
  }
  try {
    if (!existsSync(lockPath) || !isLockStale(lockPath, staleMs)) return false
    unlinkSync(lockPath)
    return true
  } catch {
    return false
  } finally {
    reap.released()
  }
}

/**
 * Try to acquire a file lock without waiting. The lock is created with O_EXCL,
 * so two processes cannot both create it. Stale takeover uses a separate O_EXCL
 * reaper lock, then re-checks staleness before unlinking — a live new holder is
 * never removed by a racing reaper.
 * @param lockPath - lock file path.
 * @param staleMs - age after which an unreadable lock (no parsable owner) may be reaped.
 * @returns an ok result with a release function, or a failure reason.
 */
export function acquireLock(lockPath: string, staleMs = DEFAULT_LOCK_STALE_MS): LockResult {
  try {
    mkdirSync(path.dirname(lockPath), { recursive: true })
    for (let attempt = 0; attempt < 2; attempt++) {
      const created = tryCreateLock(lockPath)
      if (created?.ok) return created
      if (!existsSync(lockPath)) continue // holder released between create and stat
      if (!isLockStale(lockPath, staleMs)) return { ok: false, reason: 'lock held by a live process' }
      if (reapStaleLock(lockPath, staleMs)) continue
      return { ok: false, reason: 'lock contested during stale takeover' }
    }
    return { ok: false, reason: 'lock held by a live process' }
  } catch (err) {
    return { ok: false, reason: `cannot acquire lock: ${String((err as Error)?.message ?? err)}` }
  }
}

/**
 * Acquire a lock, waiting briefly for a live holder to finish. Used by the
 * boulder store so ordinary concurrent tool calls serialize instead of failing.
 * @param lockPath - lock file path.
 * @param options - maximum wait and stale threshold.
 * @returns ok + release, or failure after the timeout.
 */
export function acquireLockWait(
  lockPath: string,
  options: { timeoutMs?: number; staleMs?: number } = {},
): LockResult {
  const timeoutMs = options.timeoutMs ?? 5000
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const got = acquireLock(lockPath, staleMs)
    if (got.ok) return got
    if (Date.now() >= deadline) return got
    sleepSync(10)
  }
}

/** Remove a lock file unconditionally (tests/cleanup only). */
export function forceReleaseLock(lockPath: string): void {
  for (const file of [lockPath, lockPath + '.reap']) {
    try { unlinkSync(file) } catch { /* ignore */ }
  }
}
