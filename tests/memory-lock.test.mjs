import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { acquireLock, forceReleaseLock } from '../lib/shared/atomic-write.js'
import { withMemoryLocks, MemoryLockError } from '../lib/features/memory/lock.js'

test('[memory/lock] holds every scope lock during the mutation and releases in reverse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-memlock-'))
  try {
    const a = join(dir, 'a.json')
    const b = join(dir, 'b.json')
    const out = withMemoryLocks([b, a], () => {
      assert.equal(acquireLock(a + '.lock').ok, false, 'a must be held')
      assert.equal(acquireLock(b + '.lock').ok, false, 'b must be held')
      return 42
    })
    assert.equal(out, 42)
    for (const file of [a, b]) {
      const again = acquireLock(file + '.lock')
      assert.equal(again.ok, true)
      if (again.ok) again.released()
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[memory/lock] deduplicates equivalent paths and rejects an async callback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-memlock-dedupe-'))
  try {
    const a = join(dir, 'a.json')
    withMemoryLocks([a, join(dir, '.', 'a.json')], () => {
      assert.equal(acquireLock(a + '.lock').ok, false)
    })
    assert.throws(() => withMemoryLocks([a], () => Promise.resolve()), /must be synchronous/)
    const after = acquireLock(a + '.lock')
    assert.equal(after.ok, true)
    if (after.ok) after.released()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[memory/lock] timeout reports the lock and frees locks already acquired', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-memlock-timeout-'))
  try {
    const a = join(dir, 'a.json')
    const b = join(dir, 'b.json')
    const held = acquireLock(b + '.lock')
    assert.equal(held.ok, true)
    if (!held.ok) return
    let called = false
    try {
      assert.throws(
        () => withMemoryLocks([a, b], () => { called = true }, { timeoutMs: 20 }),
        (error) => error instanceof MemoryLockError
          && error.code === 'MEMORY_LOCK_UNAVAILABLE'
          && error.lockPath === b + '.lock',
      )
      assert.equal(called, false)
      const aFree = acquireLock(a + '.lock')
      assert.equal(aFree.ok, true, 'the earlier acquired lock must be released on failure')
      if (aFree.ok) aFree.released()
    } finally {
      held.released()
      forceReleaseLock(a + '.lock')
      forceReleaseLock(b + '.lock')
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
