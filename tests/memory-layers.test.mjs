import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendHandoff, approveCandidate, candidateTopics, currentExpectToken, decideTopic, editCanon,
  evaluateCandidateConflicts, forgetHandoff, forgetStream, forgetTopic, makeExpectToken, proposeCanon,
  proposeTopic, rejectCandidate, resolveKeepCanon, resolveOverwriteCanon, verifyExpectToken,
} from '../lib/features/memory/layers.js'
import { createEmptyLedger, validateLedger } from '../lib/features/memory/store.js'

const NOW = 1_700_000_000_000
const MODEL = { kind: 'model_proposal', sessionId: 'sess-1' }
const HUMAN = { kind: 'human_decide', sessionId: 'sess-1' }

function empty(scope = 'project') { return createEmptyLedger(scope, NOW) }
function pass(result) {
  assert.equal(result.ok, true, result.ok ? '' : `${result.code}: ${result.message}`)
  assert.equal(validateLedger(result.ledger), undefined, 'every successful mutation returns a valid ledger')
  return result
}
function failCode(result, code) {
  assert.equal(result.ok, false)
  assert.equal(result.code, code)
  return result
}
function topic(ledger, name = 'test-runner', text = 'use isolation none') {
  return pass(proposeTopic(ledger, { topic: name, text, source: MODEL }, { now: NOW + 1 }))
}

test('[memory/handoff] seq monotonic, newest N kept per stream, evicted items archived', () => {
  let ledger = empty()
  const ids = []
  for (let i = 0; i < 4; i++) {
    const res = pass(appendHandoff(ledger, { stream: 'main', sessionId: 's', summary: `s${i}`, next: `n${i}` }, { now: NOW + i }))
    ledger = res.ledger
    ids.push(res.value.entry.id)
    assert.equal(res.value.entry.seq, i + 1)
  }
  assert.equal(ledger.writeSeq, 4)
  assert.deepEqual(ledger.handoffs.map(h => h.id), ids.slice(1))
  assert.equal(ledger.handoffArchive.length, 1)
  assert.equal(ledger.handoffArchive[0].id, ids[0])
  assert.equal(ledger.handoffArchive[0].archiveReason, 'rolled')
  // Another stream does not evict main's bucket; clock values do not decide retention.
  const other = pass(appendHandoff(ledger, { stream: 'w1', sessionId: 's', summary: 'w', next: 'w' }, { now: NOW - 999_999 }))
  ledger = other.ledger
  assert.equal(ledger.handoffs.filter(h => h.stream === 'main').length, 3)
  assert.equal(ledger.handoffs.filter(h => h.stream === 'w1').length, 1)
})

test('[memory/handoff] stream cap, profile origin/main restriction, credential and conflict validation', () => {
  let ledger = empty()
  for (let i = 0; i < 16; i++) ledger = pass(appendHandoff(ledger, { stream: `s${i}`, sessionId: 's', summary: 's', next: 'n' }, { now: NOW + i })).ledger
  failCode(appendHandoff(ledger, { stream: 's16', sessionId: 's', summary: 's', next: 'n' }, { now: NOW }), 'CAPACITY')
  pass(appendHandoff(ledger, { stream: 's0', sessionId: 's', summary: 'again', next: 'n' }, { now: NOW }))

  const profile = empty('profile')
  failCode(appendHandoff(profile, { stream: 'main', sessionId: 's', summary: 's', next: 'n' }), 'WRONG_SCOPE')
  failCode(appendHandoff(profile, { stream: 'x', sessionId: 's', summary: 's', next: 'n' }, { origin: 'human' }), 'INVALID_INPUT')
  pass(appendHandoff(profile, { stream: 'main', sessionId: 's', summary: 's', next: 'n' }, { origin: 'human', now: NOW }))

  failCode(appendHandoff(empty(), { stream: 'main', sessionId: 's', summary: 'sk-abcdefghijkl12345', next: 'n' }), 'CREDENTIAL')
  failCode(appendHandoff(empty(), { stream: 'main', sessionId: 's', summary: 'x'.repeat(600), next: 'n' }), 'INVALID_INPUT')
  const withCanon = empty()
  withCanon.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'c-1', topics: ['a'], text: 't' }], history: [] }
  failCode(appendHandoff(withCanon, { stream: 'main', sessionId: 's', summary: 's', next: 'n', conflictsWith: ['missing'] }), 'INVALID_INPUT')
  pass(appendHandoff(withCanon, { stream: 'main', sessionId: 's', summary: 's', next: 'n', conflictsWith: ['c-1'] }, { now: NOW }))
})

test('[memory/handoff] forget handoff/stream moves entries to bounded audit archive', () => {
  let ledger = empty()
  const a = pass(appendHandoff(ledger, { stream: 'main', sessionId: 's', summary: 'a', next: 'n' }, { now: NOW }))
  ledger = a.ledger
  const b = pass(appendHandoff(ledger, { stream: 'w1', sessionId: 's', summary: 'b', next: 'n' }, { now: NOW + 1 }))
  ledger = b.ledger
  const forgotten = pass(forgetHandoff(ledger, a.value.entry.id, { now: NOW + 2 }))
  ledger = forgotten.ledger
  assert.equal(ledger.handoffs.some(h => h.id === a.value.entry.id), false)
  assert.equal(ledger.handoffArchive.at(-1).archiveReason, 'forgotten')
  const streamForgotten = pass(forgetStream(ledger, 'w1', { now: NOW + 3 }))
  assert.equal(streamForgotten.value.removed, 1)
  assert.equal(streamForgotten.ledger.handoffs.length, 0)
  assert.equal(streamForgotten.ledger.handoffArchive.at(-1).archiveReason, 'stream-forgotten')
  failCode(forgetHandoff(streamForgotten.ledger, 'missing'), 'NOT_FOUND')
  failCode(forgetStream(streamForgotten.ledger, 'w1'), 'NOT_FOUND')
})

test('[memory/topic] propose -> approve -> correction keeps history; reject/forget semantics', () => {
  let ledger = empty()
  const proposal = topic(ledger, 'test-runner', 'use node --test')
  const id = proposal.value.id
  assert.equal(proposal.ledger.topics['test-runner'], undefined)
  assert.equal(proposal.ledger.proposals[id].status, 'candidate')
  assert.equal(proposal.ledger.proposals[id].conflict.canonRevisions.project, 0)
  ledger = proposal.ledger

  const token = currentExpectToken(ledger)
  assert.equal(token, 'v1:0:0')
  assert.equal(verifyExpectToken(token, 'project', 0, 0), true)
  assert.equal(verifyExpectToken(token, 'project', 1, 0), false)
  failCode(approveCandidate(ledger, id, { expectToken: 'v1:0:1', now: NOW + 2 }), 'STALE')
  const approved = pass(approveCandidate(ledger, id, { expectToken: token, now: NOW + 2 }))
  ledger = approved.ledger
  assert.equal(approved.value.outcome, 'topic-approved')
  assert.equal(ledger.topics['test-runner'].current.text, 'use node --test')
  assert.equal(ledger.proposals[id].status, 'approved')
  assert.equal(ledger.canon.revision, 0)
  failCode(approveCandidate(ledger, id, { expectToken: token }), 'NOT_CANDIDATE')

  const second = topic(ledger, 'test-runner', 'use --test-isolation=none')
  ledger = second.ledger
  const corrected = pass(approveCandidate(ledger, second.value.id, { expectToken: currentExpectToken(ledger), now: NOW + 3 }))
  ledger = corrected.ledger
  assert.equal(ledger.topics['test-runner'].current.text, 'use --test-isolation=none')
  assert.equal(ledger.topics['test-runner'].history.length, 1)
  assert.equal(ledger.topics['test-runner'].history[0].text, 'use node --test')

  const otherProposal = topic(ledger, 'other', 'x')
  ledger = otherProposal.ledger
  const rejected = pass(rejectCandidate(ledger, otherProposal.value.id, { now: NOW + 4 }))
  ledger = rejected.ledger
  assert.equal(ledger.proposals[rejected.value.proposalId].status, 'retired')
  assert.equal(ledger.proposals[rejected.value.proposalId].resolution, 'rejected')

  const forgotten = pass(forgetTopic(ledger, 'test-runner', { now: NOW + 5 }))
  ledger = forgotten.ledger
  assert.equal(ledger.topics['test-runner'].current, null)
  assert.equal(ledger.topics['test-runner'].forgotten, true)
  assert.equal(ledger.topics['test-runner'].history.length, 2)
  const again = pass(decideTopic(ledger, { topic: 'test-runner', text: 'restored', source: HUMAN }, { now: NOW + 6 }))
  ledger = again.ledger
  assert.equal(again.value.kind, 'current')
  assert.equal(ledger.topics['test-runner'].forgotten, undefined)
})

test('[memory/topic] decision converts to candidate on conflict; overwrite only touches own scope', () => {
  let profile = empty('profile')
  profile = pass(editCanon(profile, { op: 'add', topics: ['style'], text: 'Use English.' }, { now: NOW })).ledger
  let project = empty()
  const decided = pass(decideTopic(project, { topic: 'style', text: 'Use Chinese.', source: HUMAN }, { now: NOW + 1, otherLedger: profile }))
  assert.equal(decided.value.kind, 'candidate')
  project = decided.ledger
  assert.equal(project.topics.style, undefined)
  const id = decided.value.id
  assert.equal(project.proposals[id].conflict.items[0].scope, 'profile')
  assert.equal(project.proposals[id].conflict.canonRevisions.profile, 1)
  assert.equal(project.proposals[id].conflict.canonRevisions.project, 0)

  const token = currentExpectToken(project, profile)
  assert.equal(token, 'v1:1:0')
  assert.equal(verifyExpectToken(token, 'project', 1, 0), true)
  failCode(approveCandidate(project, id, { expectToken: token, otherLedger: profile }), 'CONFLICT')
  failCode(resolveKeepCanon(project, id, { expectToken: 'v1:0:0', otherLedger: profile }), 'STALE')
})

test('[memory/topic] decide conflict -> resolve overwrite writes project canon, not profile', () => {
  let profile = empty('profile')
  profile = pass(editCanon(profile, { op: 'add', topics: ['style'], text: 'Use English.' }, { now: NOW })).ledger
  let project = empty()
  const decided = pass(decideTopic(project, { topic: 'style', text: 'Use Chinese.', source: HUMAN }, { now: NOW + 1, otherLedger: profile }))
  project = decided.ledger
  const id = decided.value.id
  const profileBefore = structuredClone(profile)
  const token = currentExpectToken(project, profile)
  const overwritten = pass(resolveOverwriteCanon(project, id, { expectToken: token, otherLedger: profile, now: NOW + 2 }))
  project = overwritten.ledger
  assert.equal(overwritten.value.outcome, 'overwritten')
  assert.equal(project.canon.revision, 1)
  assert.equal(project.canon.clauses.length, 1)
  assert.deepEqual(project.canon.clauses[0].topics, ['style'])
  assert.equal(project.canon.clauses[0].text, 'Use Chinese.')
  assert.equal(project.proposals[id].status, 'resolved')
  assert.equal(project.proposals[id].resolution, 'overwrite-canon')
  assert.deepEqual(profile, profileBefore, 'profile ledger is never rewritten by a project candidate')
  assert.equal(profile.canon.revision, 1)
  assert.equal(project.topics.style, undefined)
})

test('[memory/topic] keep-canon retires without changing canon; topic caps and stale token', () => {
  let ledger = empty()
  for (let i = 0; i < 24; i++) ledger = pass(decideTopic(ledger, { topic: `t${i}`, text: 'x', source: { kind: 'h' } }, { now: NOW + i })).ledger
  failCode(decideTopic(ledger, { topic: 'over', text: 'x', source: { kind: 'h' } }, { now: NOW }), 'CAPACITY')
  const proposal = topic(ledger, 't0', 'corrected')
  ledger = proposal.ledger
  const token = currentExpectToken(ledger)
  const conflictLedger = structuredClone(ledger)
  conflictLedger.proposals[proposal.value.id].topic = 't0'
  // Introduce a conflicting canon clause for the same topic; token must be recomputed after the now-stale snapshot.
  conflictLedger.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'c-topic-0', topics: ['t0'], text: 'other' }], history: [] }
  failCode(resolveKeepCanon(conflictLedger, proposal.value.id, { expectToken: token, now: NOW }), 'STALE')
  const freshToken = currentExpectToken(conflictLedger)
  assert.equal(freshToken, 'v1:0:1')
  failCode(approveCandidate(conflictLedger, proposal.value.id, { expectToken: freshToken, now: NOW }), 'CONFLICT')
  const kept = pass(resolveKeepCanon(conflictLedger, proposal.value.id, { expectToken: freshToken, now: NOW }))
  assert.equal(kept.value.outcome, 'keep-canon')
  assert.equal(kept.ledger.canon.revision, 1)
  assert.equal(kept.ledger.canon.clauses[0].text, 'other')
  assert.equal(kept.ledger.topics.t0.current.text, 'x')
  assert.equal(kept.ledger.proposals[proposal.value.id].status, 'retired')
  assert.equal(kept.ledger.proposals[proposal.value.id].resolution, 'keep-canon')
})

test('[memory/canon] propose/approve adds clause, confirmation no bump, conflicts need resolve', () => {
  let ledger = empty()
  const first = pass(proposeCanon(ledger, { topics: ['b', 'a'], text: 'Canon A.', source: MODEL }, { now: NOW + 1 }))
  ledger = first.ledger
  assert.deepEqual(ledger.proposals[first.value.id].topics, ['a', 'b'])
  const token = currentExpectToken(ledger)
  const added = pass(approveCandidate(ledger, first.value.id, { expectToken: token, now: NOW + 2 }))
  ledger = added.ledger
  assert.equal(added.value.outcome, 'canon-added')
  assert.equal(ledger.canon.revision, 1)
  assert.equal(ledger.canon.clauses.length, 1)
  assert.deepEqual(ledger.canon.clauses[0].topics, ['a', 'b'])
  assert.equal(ledger.canon.history.length, 1)
  assert.equal(ledger.canon.history[0].revision, 0)
  failCode(proposeCanon(ledger, { topics: ['a'], text: 'partial', source: MODEL }, { now: NOW }), 'INVALID_INPUT')

  const confirm = pass(proposeCanon(ledger, { topics: ['a', 'b'], text: 'Canon A.', source: MODEL }, { now: NOW + 3 }))
  ledger = confirm.ledger
  const confirmed = pass(approveCandidate(ledger, confirm.value.id, { expectToken: currentExpectToken(ledger), now: NOW + 4 }))
  ledger = confirmed.ledger
  assert.equal(confirmed.value.outcome, 'canon-confirmed')
  assert.equal(ledger.proposals[confirm.value.id].resolution, 'confirmed')
  assert.equal(ledger.canon.revision, 1)
  assert.equal(ledger.canon.history.length, 1)

  const replace = pass(proposeCanon(ledger, { topics: ['a', 'b'], text: 'Canon B.', source: MODEL }, { now: NOW + 5 }))
  ledger = replace.ledger
  const conflict = failCode(approveCandidate(ledger, replace.value.id, { expectToken: currentExpectToken(ledger), now: NOW + 6 }), 'CONFLICT')
  assert.equal(conflict.details.conflicts[0].scope, 'project')
  const resolved = pass(resolveOverwriteCanon(ledger, replace.value.id, { expectToken: currentExpectToken(ledger), now: NOW + 7 }))
  ledger = resolved.ledger
  assert.equal(resolved.value.outcome, 'overwritten')
  assert.equal(resolved.value.clauseId, ledger.canon.clauses.find(c => c.topics.includes('a')).id)
  assert.equal(ledger.canon.revision, 2)
  assert.equal(ledger.canon.clauses[0].id, ledger.canon.history[1].clauses[0].id)
})

test('[memory/canon] overwrite narrows partial topics, reuses id on full single replacement, new id on multi-absorb', () => {
  let ledger = empty()
  ledger.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'c-ab', topics: ['a', 'b'], text: 'old' }], history: [] }
  const p = topic(ledger, 'a', 'newA')
  ledger = p.ledger
  const partial = pass(resolveOverwriteCanon(ledger, p.value.id, { expectToken: currentExpectToken(ledger), now: NOW + 2 }))
  ledger = partial.ledger
  assert.equal(partial.value.outcome, 'overwritten')
  assert.deepEqual(
    ledger.canon.clauses.map(c => ({ id: c.id, topics: c.topics, text: c.text })),
    [
      { id: 'c-ab', topics: ['b'], text: 'old' },
      { id: partial.value.clauseId, topics: ['a'], text: 'newA' },
    ],
  )
  assert.notEqual(partial.value.clauseId, 'c-ab')
  assert.equal(ledger.canon.revision, 2)

  let full = empty()
  full.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'c-style', topics: ['style'], text: 'Use English.' }], history: [] }
  const p2 = topic(full, 'style', 'Use Chinese.')
  full = p2.ledger
  const replaced = pass(resolveOverwriteCanon(full, p2.value.id, { expectToken: currentExpectToken(full), now: NOW + 2 }))
  full = replaced.ledger
  assert.equal(replaced.value.clauseId, 'c-style')
  assert.deepEqual(full.canon.clauses, [{ id: 'c-style', topics: ['style'], text: 'Use Chinese.' }])
  assert.equal(full.canon.revision, 2)

  let multi = empty()
  multi.canon = {
    revision: 1, updatedAt: NOW,
    clauses: [{ id: 'c-a', topics: ['a'], text: 'oldA' }, { id: 'c-b', topics: ['b'], text: 'oldB' }], history: [],
  }
  multi.proposals['p-multi'] = {
    layer: 'canon', status: 'candidate', topics: ['a', 'b'], text: 'newAB', source: MODEL, createdAt: NOW,
  }
  const multiple = pass(resolveOverwriteCanon(multi, 'p-multi', { expectToken: currentExpectToken(multi), now: NOW + 1 }))
  multi = multiple.ledger
  assert.equal(multi.canon.clauses.length, 1)
  assert.notEqual(multiple.value.clauseId, 'c-a')
  assert.notEqual(multiple.value.clauseId, 'c-b')
  assert.deepEqual(multi.canon.clauses[0].topics, ['a', 'b'])
  assert.equal(multi.canon.clauses[0].text, 'newAB')
})

test('[memory/canon] already-applied no bump; cross-scope and stale token re-check', () => {
  let profile = empty('profile')
  const add = pass(editCanon(profile, { op: 'add', topics: ['style'], text: 'Use English.' }, { now: NOW }))
  profile = add.ledger
  let project = empty()
  project.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'j-style', topics: ['style'], text: 'Use Chinese.' }], history: [] }
  project.proposals['p-1'] = { layer: 'canon', status: 'candidate', topics: ['style'], text: 'Use Chinese.', source: MODEL, createdAt: NOW }
  const beforeCanonRev = project.canon.revision
  const applied = pass(resolveOverwriteCanon(project, 'p-1', { expectToken: currentExpectToken(project, profile), otherLedger: profile, now: NOW + 1 }))
  project = applied.ledger
  assert.equal(applied.value.outcome, 'already-applied')
  assert.equal(project.canon.revision, beforeCanonRev)
  assert.equal(project.proposals['p-1'].resolution, 'already-applied')

  profile = pass(editCanon(profile, { op: 'add', topics: ['extra'], text: 'extra clause' }, { now: NOW + 2 })).ledger
  profile = pass(editCanon(profile, { op: 'add', topics: ['misc'], text: 'misc' }, { now: NOW + 3 })).ledger
  const p2 = pass(proposeCanon(project, { topics: ['newproj'], text: 'Project new.', source: MODEL }, { now: NOW + 4, otherLedger: profile }))
  project = p2.ledger
  const staleToken = currentExpectToken(project, profile)
  // Canon changes after preview even on unrelated clauses; the old token must be rejected.
  const miscId = profile.canon.clauses.find(clause => clause.topics.includes('misc')).id
  profile = pass(editCanon(profile, { op: 'edit', clauseId: miscId, text: 'misc changed' }, { now: NOW + 5 })).ledger
  failCode(approveCandidate(project, p2.value.id, { expectToken: staleToken, otherLedger: profile }), 'STALE')
  const current = pass(approveCandidate(project, p2.value.id, { expectToken: currentExpectToken(project, profile), otherLedger: profile, now: NOW + 6 }))
  assert.equal(current.value.outcome, 'canon-added')
})

test('[memory/canon] human edit validates disjointness, archives history, reports affected own topics', () => {
  let ledger = empty()
  ledger.topics.style = { current: { id: 't-style', text: 'Use Chinese.', approvedAt: NOW, source: HUMAN }, history: [] }
  const added = pass(editCanon(ledger, { op: 'add', topics: ['style'], text: 'Use English.' }, { now: NOW + 1 }))
  ledger = added.ledger
  assert.equal(added.value.changed, true)
  assert.equal(added.value.affectedTopics.length, 1)
  assert.equal(added.value.affectedTopics[0].topic, 'style')
  assert.equal(ledger.topics.style.current.text, 'Use Chinese.', 'human canon edit never rewrites Topic current')
  const clauseId = ledger.canon.clauses[0].id
  assert.equal(ledger.canon.revision, 1)
  assert.equal(ledger.canon.history.length, 1)
  failCode(editCanon(ledger, { op: 'add', topics: ['style'], text: 'overlap' }), 'INVALID_INPUT')
  failCode(editCanon(ledger, { op: 'add', topics: ['new'], text: 'api_key=abcdefghijkl123' }), 'CREDENTIAL')
  failCode(editCanon(ledger, { op: 'edit', clauseId: 'missing', text: 'x' }), 'NOT_FOUND')
  const same = pass(editCanon(ledger, { op: 'edit', clauseId, text: 'Use English.' }))
  assert.equal(same.value.changed, false)
  assert.equal(same.ledger.canon.revision, 1)
  const edited = pass(editCanon(ledger, { op: 'edit', clauseId, topics: ['style', 'tone'], text: 'Use English, calm tone.' }, { now: NOW + 2 }))
  assert.deepEqual(edited.ledger.canon.clauses[0].topics, ['style', 'tone'])
  assert.equal(edited.ledger.canon.revision, 2)
  const removed = pass(editCanon(edited.ledger, { op: 'remove', clauseId }, { now: NOW + 3 }))
  assert.equal(removed.ledger.canon.clauses.length, 0)
  assert.equal(removed.ledger.canon.revision, 3)
  assert.deepEqual(removed.value.affectedTopics, [])
  failCode(proposeCanon(empty(), { topics: ['__proto__'], text: 'x', source: MODEL }), 'INVALID_INPUT')
  failCode(proposeTopic(empty(), { topic: 'style', text: 'x'.repeat(241), source: MODEL }), 'INVALID_INPUT')
  failCode(proposeTopic(empty(), { topic: 'style', text: 'sk-abcdefghijkl12345', source: MODEL }), 'CREDENTIAL')
})

test('[memory/tokens] expect token format covers applicable scopes', () => {
  assert.equal(makeExpectToken('project', 3, 7), 'v1:3:7')
  assert.equal(makeExpectToken('project', undefined, 7), 'v1:0:7')
  assert.equal(makeExpectToken('profile', 3, 7), 'v1:3:-')
  assert.equal(makeExpectToken('profile', undefined), 'v1:0:-')
  assert.equal(verifyExpectToken('v1:3:7', 'project', 3, 7), true)
  assert.equal(verifyExpectToken('v1:3:-', 'profile', 3, 7), true)
  assert.equal(verifyExpectToken('v1:3:7', 'project', 3, 8), false)
  const p = empty('profile')
  const res = proposeTopic(p, { topic: 'reply-style', text: 'Be concise.', source: MODEL }, { now: NOW })
  assert.equal(currentExpectToken(res.ledger), 'v1:0:-')
  assert.deepEqual(candidateTopics(res.ledger.proposals[res.value.id]), ['reply-style'])
  assert.equal(evaluateCandidateConflicts(res.ledger, res.ledger.proposals[res.value.id], null).length, 0)
})
