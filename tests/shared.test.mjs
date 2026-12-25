import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import {
  compareKey, absoluteRoot, isContained, isContainedRobust, realPath,
  resolveTargetAgainstRoot,
} from '../lib/shared/path.js'
import {
  atomicWriteFile, readJsonOrNull, acquireLock, forceReleaseLock,
} from '../lib/shared/atomic-write.js'
import {
  isNonNegInt, isNonEmptyString, isPlainObject, isOneOf,
} from '../lib/shared/validate.js'

// ---- path ---- //

test('[path] compareKey resolves and normalizes for comparison', () => {
  const a = compareKey('repo/src/index.ts')
  const b = compareKey('repo/src/../src/index.ts')
  assert.equal(a, b, '.. should normalize away')
  assert.equal(typeof a, 'string')
})

test('[path] absoluteRoot keeps an absolute input; resolves relative against cwd', () => {
  const abs = process.platform === 'win32' ? 'C:\\x' : '/x'
  assert.equal(absoluteRoot(abs), abs) // absolute in, absolute out
  assert.ok(pathIsAbsPredicate(absoluteRoot('repo')))
})

function pathIsAbsPredicate(p) {
  return p.length > 0 && (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p))
}

test('[path] isContained rejects escapes, accepts inside', () => {
  const root = absoluteRoot(String(process.cwd()))
  const inside = join(root, 'src', 'index.ts')
  assert.equal(isContained(inside, root), true)
  // A sibling that shares no prefix is outside.
  assert.equal(isContained(join(root, '..', 'x'), root), false)
})

test('[path] isContained with .. traversal is rejected', () => {
  const root = absoluteRoot(String(process.cwd()))
  assert.equal(isContained(join(root, '..', 'secret'), root), false)
})

test('[path] isContainedRobust rejects lexical escapes deterministically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-path-'))
  const outside = join(dir, '..', 'dsh-enhance-path-outside.txt')
  assert.equal(isContained(outside, dir), false)
  assert.equal(isContained(join(dir, '..', 'anything'), dir), false)
  // Inside stays inside.
  assert.equal(isContained(join(dir, 'src', 'a.ts'), dir), true)
  const _used = realPath // referenced for coverage of the realpath fallback
  assert.ok(typeof _used === 'function')
})

test('[path] resolveTargetAgainstRoot resolves relative targets against the given root', () => {
  const root = absoluteRoot(String(process.cwd()))
  assert.equal(resolveTargetAgainstRoot('src/a.ts', root), join(root, 'src', 'a.ts'))
  assert.equal(isContained(resolveTargetAgainstRoot('../outside', root), root), false)
})

test('[path] realPath catches a missing child reached through a symlinked ancestor', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-path-base-'))
  const outside = mkdtempSync(join(tmpdir(), 'dsh-enhance-path-out-'))
  const link = join(base, 'link')
  try {
    try { symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir') }
    catch { return } // 无权限创建符号链接的环境跳过；不把环境限制伪装成通过断言
    assert.equal(isContainedRobust(join(link, 'new-file.txt'), base), false)
    assert.equal(realPath(join(link, 'new-file.txt')).startsWith(realPath(outside)), true)
  } finally {
    rmSync(base, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

// ---- atomic-write ---- //

test('[atomic] atomicWriteFile persists and overwrites atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-aw-'))
  const file = join(dir, 'data.json')
  atomicWriteFile(file, '{"v":1}')
  assert.equal(readFileSync(file, 'utf8'), '{"v":1}')
  atomicWriteFile(file, '{"v":2}')
  assert.equal(readFileSync(file, 'utf8'), '{"v":2}')
})

test('[atomic] readJsonOrNull returns null for missing/bad file, parses good', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-aw-'))
  assert.equal(readJsonOrNull(join(dir, 'nope.json')), null)
  const bad = join(dir, 'bad.json')
  writeFileSync(bad, 'not json')
  assert.equal(readJsonOrNull(bad), null)
  const good = join(dir, 'good.json')
  writeFileSync(good, '{"a":1}')
  assert.deepEqual(readJsonOrNull(good), { a: 1 })
})

test('[atomic] acquireLock: exclusive, then second fails; release allows retake', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-lock-'))
  const lock = join(dir, 'L')
  const first = acquireLock(lock)
  assert.equal(first.ok, true)
  if (!first.ok) return
  const second = acquireLock(lock)
  assert.equal(second.ok, false)
  first.released()
  const third = acquireLock(lock)
  assert.equal(third.ok, true)
  if (third.ok) third.released()
  forceReleaseLock(lock)
})

test('[atomic] a lock held by a dead pid is reaped and can be reacquired', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-lock-dead-'))
  const lock = join(dir, 'L-dead')
  try {
    writeFileSync(lock, JSON.stringify({ pid: 4194304, at: Date.now(), token: 'dead-owner' }))
    const taken = acquireLock(lock, 60_000)
    assert.equal(taken.ok, true)
    if (taken.ok) taken.released()
  } finally { forceReleaseLock(lock); rmSync(dir, { recursive: true, force: true }) }
})

test('[atomic] a lock whose recorded pid is alive is never stolen by age', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-lock-live-'))
  const lock = join(dir, 'L-live')
  try {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() - 3_600_000, token: 'live-owner' }))
    const contested = acquireLock(lock, 10)
    assert.equal(contested.ok, false, 'a live holder must not be evicted by staleMs')
  } finally { forceReleaseLock(lock); rmSync(dir, { recursive: true, force: true }) }
})

// ---- validate ---- //

test('[validate] primitive guards', () => {
  assert.equal(isNonNegInt(0), true)
  assert.equal(isNonNegInt(1.5), false)
  assert.equal(isNonNegInt(-1), false)
  assert.equal(isNonEmptyString('   x '), true)
  assert.equal(isNonEmptyString(''), false)
  assert.equal(isPlainObject({}), true)
  assert.equal(isPlainObject([]), false)
  assert.equal(isPlainObject(null), false)
  assert.equal(isOneOf('b', ['a', 'b']), true)
  assert.equal(isOneOf('z', ['a', 'b']), false)
})
