import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CANON_MAX_CHARS, HANDOFF_ARCHIVE_KEEP, HANDOFF_MAX_CHARS, HANDOFF_STREAMS_MAX, PROPOSAL_HISTORY_KEEP,
  PROPOSAL_MAX, TOPIC_CURRENT_MAX, TOPIC_HISTORY_KEEP, TOPIC_HISTORY_TOTAL_KEEP, TOPIC_TEXT_MAX,
  createEmptyLedger, isValidLedger, isValidSlug, loadLedger, looksLikeCredential, pruneLedger,
  pruneTopicHistory, saveLedger, validateLedger,
} from '../lib/features/memory/store.js'

const NOW = 1_700_000_000_000

function empty(scope = 'project') { return createEmptyLedger(scope, NOW) }

function topicRecord(text = 'decision', index = 0) {
  return {
    current: { id: `t-${index}`, text, approvedAt: NOW + index, source: { kind: 'human_decide' } },
    history: [],
  }
}

function topicHistory(text = 'old', index = 0, retiredAt = NOW) {
  return { id: `t-h-${index}`, text, approvedAt: NOW, retiredAt, source: { kind: 'human_decide' } }
}

function handoff(id, stream = 'main', seq = 1) {
  return { id, seq, stream, sessionId: 'sess-1', createdAt: NOW, summary: 'done', next: 'continue' }
}

function archive(id, i) {
  return { ...handoff(id, 'main', i + 1), archivedAt: NOW + i, archiveReason: 'rolled' }
}

function topicProposal(i, overrides = {}) {
  return {
    layer: 'topic', status: 'candidate', topic: 'test-runner', text: 'use isolation none',
    source: { kind: 'model_proposal', sessionId: 'sess-1' }, createdAt: NOW + i, ...overrides,
  }
}

test('[memory/store] empty ledger valid for both scopes; save/load roundtrip; missing = empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-memstore-'))
  try {
    for (const scope of ['project', 'profile']) {
      const ledger = empty(scope)
      assert.equal(validateLedger(ledger), undefined)
      assert.equal(isValidLedger(ledger), true)
    }
    const file = join(dir, 'memory.json')
    const missing = loadLedger(file, 'project', { now: NOW })
    assert.equal(missing.ok, true)
    assert.equal(missing.existed, false)
    assert.equal(missing.ledger.revision, 0)
    const ledger = empty()
    ledger.revision = 2
    ledger.writeSeq = 3
    saveLedger(file, ledger)
    assert.ok(readFileSync(file, 'utf8').endsWith('\n'))
    const loaded = loadLedger(file, 'project')
    assert.equal(loaded.ok, true)
    assert.equal(loaded.existed, true)
    assert.deepEqual(loaded.ledger, ledger)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[memory/store] load fails closed for corrupt JSON, unknown schema, scope mismatch; save rejects invalid', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-memstore-bad-'))
  try {
    const file = join(dir, 'memory.json')
    writeFileSync(file, '{not json')
    const corrupt = loadLedger(file, 'project')
    assert.equal(corrupt.ok, false)
    assert.equal(corrupt.code, 'corrupt')
    writeFileSync(file, JSON.stringify({ schema: 2, scope: 'project' }))
    const unknown = loadLedger(file, 'project')
    assert.equal(unknown.ok, false)
    assert.equal(unknown.code, 'unknown-schema')
    writeFileSync(file, JSON.stringify(empty('profile')))
    const mismatch = loadLedger(file, 'project')
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.code, 'invalid')
    assert.match(mismatch.reason, /scope mismatch/)
    const bad = empty()
    bad.revision = -1
    assert.throws(() => saveLedger(file, bad), /invalid memory ledger/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[memory/store] slug validation rejects traversal-ish and unsafe keys', () => {
  for (const ok of ['main', 'a', 'api-version', 'a_b.c', '0work']) assert.equal(isValidSlug(ok), true, ok)
  for (const bad of ['', 'Main', '-a', '.a', 'a b', 'a/b', '__proto__', 'x'.repeat(49)]) {
    assert.equal(isValidSlug(bad), false, bad)
  }
  const evil = empty()
  evil.topics = JSON.parse('{"__proto__":{"current":null,"history":[]}}')
  assert.match(validateLedger(evil), /invalid topic slug/)
})

test('[memory/store] canon clauses enforce topics[] invariant and text budget', () => {
  const ledger = empty()
  ledger.canon = {
    revision: 1, updatedAt: NOW,
    clauses: [
      { id: 'c-1', topics: ['goal'], text: 'goal text' },
      { id: 'c-2', topics: ['alpha', 'beta'], text: 'shared text' },
    ],
    history: [],
  }
  assert.equal(validateLedger(ledger), undefined)
  const dupTopic = structuredClone(ledger)
  dupTopic.canon.clauses.push({ id: 'c-3', topics: ['alpha'], text: 'overlap' })
  assert.match(validateLedger(dupTopic), /pairwise disjoint|alpha/)
  const unsorted = structuredClone(ledger)
  unsorted.canon.clauses[1].topics = ['beta', 'alpha']
  assert.match(validateLedger(unsorted), /sorted unique slugs/)
  const tooMany = structuredClone(ledger)
  tooMany.canon.clauses[0].topics = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
  assert.match(validateLedger(tooMany), /1\.\.8|pairwise|sorted/)
  const dupId = structuredClone(ledger)
  dupId.canon.clauses[1].id = 'c-1'
  assert.match(validateLedger(dupId), /duplicate clause id/)
  const tooLong = structuredClone(ledger)
  tooLong.canon.clauses = [{ id: 'c-1', topics: ['goal'], text: 'x'.repeat(CANON_MAX_CHARS + 1) }]
  assert.match(validateLedger(tooLong), /CANON_MAX_CHARS/)
  const tooBig = structuredClone(ledger)
  tooBig.canon.clauses = [
    { id: 'c-1', topics: ['a'], text: 'x'.repeat(1100) },
    { id: 'c-2', topics: ['b'], text: 'y'.repeat(1100) },
  ]
  assert.match(validateLedger(tooBig), /CANON_MAX_CHARS/)
  const history = structuredClone(ledger)
  history.canon.history = Array.from({ length: 11 }, (_, i) => ({ revision: i, updatedAt: NOW, clauses: [] }))
  assert.match(validateLedger(history), /canon.history exceeds/)
})

test('[memory/store] handoff active/stream/archive limits and char budget', () => {
  const ledger = empty()
  ledger.handoffs = [handoff('h-1'), handoff('h-2', 'main', 2), handoff('h-3', 'main', 3)]
  assert.equal(validateLedger(ledger), undefined)
  ledger.handoffs.push(handoff('h-4', 'main', 4))
  assert.match(validateLedger(ledger), /exceeds 3 handoffs/)
  const streams = empty()
  for (let i = 0; i < HANDOFF_STREAMS_MAX + 1; i++) streams.handoffs.push(handoff(`h-${i}`, `s${i}`, 1))
  assert.match(validateLedger(streams), /too many active handoffs|streams exceed/)
  const long = empty()
  long.handoffs = [{ ...handoff('h-long'), summary: 'x'.repeat(HANDOFF_MAX_CHARS) }]
  assert.match(validateLedger(long), /handoff text exceeds/)
  long.handoffs[0].summary = 'short'
  assert.equal(validateLedger(long), undefined)
  const archiveTooLong = empty()
  archiveTooLong.handoffArchive = Array.from({ length: HANDOFF_ARCHIVE_KEEP + 1 }, (_, i) => archive(`h-a-${i}`, i))
  assert.match(validateLedger(archiveTooLong), /handoffArchive exceeds/)
  const badReason = empty()
  badReason.handoffArchive = [{ ...archive('h-a', 0), archiveReason: 'stolen' }]
  assert.match(validateLedger(badReason), /archiveReason is invalid/)
})

test('[memory/store] topic current/history limits, text budget and forgotten semantics', () => {
  const ledger = empty()
  for (let i = 0; i < TOPIC_CURRENT_MAX; i++) ledger.topics[`topic-${i}`] = topicRecord('ok', i)
  assert.equal(validateLedger(ledger), undefined)
  ledger.topics.extra = topicRecord('one too many', 99)
  assert.match(validateLedger(ledger), /active topics exceed/)
  const longText = empty()
  longText.topics.t = topicRecord('x'.repeat(TOPIC_TEXT_MAX + 1))
  assert.match(validateLedger(longText), /topic text exceeds/)
  const perTopic = empty()
  perTopic.topics.t = { current: null, forgotten: true, history: Array.from({ length: 6 }, (_, i) => topicHistory('old', i, NOW + i)) }
  assert.match(validateLedger(perTopic), /topic history exceeds/)
  const total = empty()
  for (let t = 0; t < 21; t++) {
    total.topics[`topic-${t}`] = {
      current: null,
      forgotten: true,
      history: Array.from({ length: TOPIC_HISTORY_KEEP }, (_, i) => topicHistory('old', t * 10 + i, NOW + i)),
    }
  }
  assert.ok(21 * TOPIC_HISTORY_KEEP > TOPIC_HISTORY_TOTAL_KEEP)
  assert.match(validateLedger(total), /topic history total exceeds/)
  const forgottenWithCurrent = empty()
  forgottenWithCurrent.topics.t = { ...topicRecord('still active'), forgotten: true }
  assert.match(validateLedger(forgottenWithCurrent), /cannot keep a current entry/)
})

test('[memory/store] proposal shape/caps and terminal retention', () => {
  const ledger = empty()
  for (let i = 0; i < PROPOSAL_MAX; i++) ledger.proposals[`p-${i}`] = topicProposal(i)
  assert.equal(validateLedger(ledger), undefined)
  ledger.proposals['p-extra'] = topicProposal(99)
  assert.match(validateLedger(ledger), /candidate proposals exceed/)
  const badResolution = empty()
  badResolution.proposals.p = topicProposal(0, { resolution: 'confirmed' })
  assert.match(validateLedger(badResolution), /candidate proposal cannot carry/)
  const badCanon = empty()
  badCanon.proposals.p = {
    layer: 'canon', status: 'candidate', topics: [], text: 'x', source: { kind: 'model_proposal' }, createdAt: NOW,
  }
  assert.match(validateLedger(badCanon), /sorted unique topics/)
  const terminal = empty()
  for (let i = 0; i < PROPOSAL_HISTORY_KEEP + 1; i++) {
    terminal.proposals[`p-${i}`] = topicProposal(i, { status: 'retired', resolution: 'rejected', resolvedAt: NOW + i })
  }
  assert.match(validateLedger(terminal), /terminal proposals exceed/)
})

test('[memory/store] pruneLedger enforces every bounded audit collection', () => {
  const ledger = empty()
  ledger.handoffArchive = Array.from({ length: 55 }, (_, i) => archive(`h-a-${i}`, i))
  ledger.canon.history = Array.from({ length: 12 }, (_, i) => ({ revision: i, updatedAt: NOW, clauses: [] }))
  for (let t = 0; t < 25; t++) {
    ledger.topics[`topic-${t}`] = {
      current: null, forgotten: true,
      history: Array.from({ length: 5 }, (_, i) => topicHistory('old', t * 5 + i, NOW + t * 5 + i)),
    }
  }
  for (let i = 0; i < 55; i++) {
    ledger.proposals[`p-${i}`] = topicProposal(i, { status: 'retired', resolution: 'rejected', resolvedAt: NOW + i })
  }
  pruneLedger(ledger)
  assert.equal(ledger.handoffArchive.length, HANDOFF_ARCHIVE_KEEP)
  assert.equal(ledger.canon.history.length, 10)
  assert.equal(ledger.proposals ? Object.keys(ledger.proposals).length : 0, PROPOSAL_HISTORY_KEEP)
  const histories = Object.values(ledger.topics).reduce((n, r) => n + r.history.length, 0)
  assert.equal(histories, TOPIC_HISTORY_TOTAL_KEEP)
  assert.equal(validateLedger(ledger), undefined)
  pruneTopicHistory({ topics: { empty: { current: null, history: [] } } })
})

test('[memory/store] conservative credential detection', () => {
  for (const secret of [
    'Bearer abcdefgh1234',
    'sk-abcdefghijkl12345',
    'ghp_' + 'a'.repeat(24),
    'https://user:pass@example.com/path',
    '-----BEGIN RSA PRIVATE KEY-----',
    'api_key=abcdefghijkl123',
  ]) assert.equal(looksLikeCredential(secret), true, secret)
  for (const ordinary of ['使用 FTS5 而不是向量库', 'sk-short', 'Reply with a conclusion first.', 'token count is 1024']) {
    assert.equal(looksLikeCredential(ordinary), false, ordinary)
  }
})
