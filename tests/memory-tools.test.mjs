import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateJsonSchemaValue, assertObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { registerMemoryTools } from '../lib/features/memory/tools.js'
import { createEmptyLedger, saveLedger } from '../lib/features/memory/store.js'
import { resolveProfileScope, resolveProjectScope } from '../lib/features/memory/scope.js'

const NOW = 1_700_000_000_000

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-memtools-'))
  const home = join(base, 'home')
  const cwd = join(base, 'work')
  mkdirSync(cwd)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const defs = []
  const workingDirectory = { get: (session) => session.header.cwd, host: () => undefined }
  const ctx = {
    profileContext: { name: 'test-profile' },
    get: (name) => name === 'workingDirectory' ? workingDirectory : undefined,
    tools: { register(def) { defs.push(def); return () => {} } },
  }
  const dispose = registerMemoryTools(ctx, true)
  const def = (name) => defs.find(d => d.name === name)
  function exec(extraHeader = {}) {
    return { agent: { session: { header: { id: 'sess-1', cwd, ...extraHeader } } }, signal: { aborted: false } }
  }
  function cleanup() {
    dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(base, { recursive: true, force: true })
  }
  return { base, home, cwd, defs, def, ctx, exec, cleanup }
}

function assertValid(def, value) {
  const violations = validateJsonSchemaValue(def.output.schema, value)
  assert.deepEqual(violations, [], `${def.name} output validates: ${JSON.stringify(violations)}`)
}

function seedRich(env) {
  const profileScope = resolveProfileScope({ name: 'test-profile' }, env.home)
  const profile = createEmptyLedger('profile', NOW, 'test-profile')
  profile.revision = 4
  profile.writeSeq = 1
  profile.canon = {
    revision: 3, updatedAt: NOW,
    clauses: [{ id: 'p-style', topics: ['style'], text: 'Use English.' }],
    history: [{ revision: 2, updatedAt: NOW, clauses: [{ id: 'p-old', topics: ['legacy'], text: 'OLD-PROFILE-CANON' }] }],
  }
  profile.topics.reply = {
    current: { id: 't-reply', text: 'Reply briefly.', approvedAt: NOW, source: { kind: 'human_decide' } },
    history: [{ id: 't-old', text: 'OLD-TOPIC', approvedAt: NOW, retiredAt: NOW, source: { kind: 'human_decide' } }],
  }
  profile.handoffs = [{ id: 'ph-1', seq: 1, stream: 'main', sessionId: 's', createdAt: NOW, summary: 'Profile handoff.', next: 'Continue.' }]
  saveLedger(profileScope.memoryFile, profile)

  const projectScope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
  const project = createEmptyLedger('project', NOW)
  project.revision = 6
  project.writeSeq = 3
  project.canon = {
    revision: 2, updatedAt: NOW,
    clauses: [{ id: 'j-style', topics: ['style'], text: 'Use Chinese.' }],
    history: [{ revision: 1, updatedAt: NOW, clauses: [{ id: 'j-old', topics: ['legacy'], text: 'OLD-PROJECT-CANON' }] }],
  }
  project.topics.style = {
    current: { id: 't-style', text: 'Use Chinese.', approvedAt: NOW, source: { kind: 'human_decide' } },
    history: [],
  }
  project.handoffs = [
    { id: 'jh-main', seq: 1, stream: 'main', sessionId: 's', createdAt: NOW, summary: 'Main handoff.', next: 'Main next.' },
    { id: 'jh-work', seq: 2, stream: 'w1', sessionId: 's', createdAt: NOW, summary: 'Active work handoff.', next: 'Work next.' },
    { id: 'jh-hidden', seq: 3, stream: 'w2', sessionId: 's', createdAt: NOW, summary: 'Hidden stream handoff.', next: 'Hidden next.' },
  ]
  project.proposals['p-1'] = {
    layer: 'topic', status: 'candidate', topic: 'style', text: 'CANDIDATE-SECRET',
    source: { kind: 'model_proposal' }, createdAt: NOW,
  }
  saveLedger(projectScope.memoryFile, project)

  mkdirSync(join(env.cwd, '.dsh-enhance'), { recursive: true })
  writeFileSync(join(env.cwd, '.dsh-enhance', 'boulder.json'), JSON.stringify({
    revision: 1, active_work_id: 'w1',
    works: { w1: { id: 'w1', status: 'active', session_ids: [] } },
  }))
  return { profileScope, projectScope }
}

test('[memory/tools] registers exactly five tools with valid closed object-root schemas; disabled registers none', () => {
  const env = setup()
  try {
    assert.deepEqual(env.defs.map(d => d.name).sort(), [
      'dsh_enhance_memory_handoff', 'dsh_enhance_memory_list', 'dsh_enhance_memory_overview',
      'dsh_enhance_memory_propose', 'dsh_enhance_memory_read',
    ])
    for (const def of env.defs) {
      assertObjectJsonSchema(def.output.schema)
      assert.equal(def.output.schema.additionalProperties, false)
    }
    const none = []
    registerMemoryTools({ tools: { register(def) { none.push(def); return () => {} } } }, false)
    assert.equal(none.length, 0)
  } finally { env.cleanup() }
})

test('[memory/tools] handoff appends, rolls out oldest, uses boulder active stream, and rejects delegated children', async () => {
  const env = setup()
  try {
    const def = env.def('dsh_enhance_memory_handoff')
    const child = await def.execute({ summary: 's', next: 'n' }, env.exec({ origin: 'subagent' }))
    assert.equal(child.ok, false)
    assert.match(child.error, /top-level/)
    assertValid(def, child)
    const ids = []
    for (let i = 0; i < 4; i++) {
      const value = await def.execute({ summary: `s${i}`, next: `n${i}`, open: 'o' }, env.exec())
      assertValid(def, value)
      assert.equal(value.ok, true)
      assert.equal(value.stream, 'main')
      assert.equal(value.seq, i + 1)
      ids.push(value.id)
      if (i === 3) assert.deepEqual(value.evictedIds, [ids[0]])
    }
    const scope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
    assert.equal(scope.available, true)
    const ledger = JSON.parse((await import('node:fs')).readFileSync(scope.memoryFile, 'utf8'))
    assert.equal(ledger.handoffs.length, 3)
    assert.equal(ledger.handoffArchive.length, 1)
    // boulder active_work_id at header.cwd becomes the default stream
    mkdirSync(join(env.cwd, '.dsh-enhance'), { recursive: true })
    writeFileSync(join(env.cwd, '.dsh-enhance', 'boulder.json'), JSON.stringify({
      revision: 1, active_work_id: 'w1',
      works: { w1: { id: 'w1', status: 'active', session_ids: [] } },
    }))
    const active = await def.execute({ summary: 'work', next: 'next' }, env.exec())
    assertValid(def, active)
    assert.equal(active.ok, true)
    assert.equal(active.stream, 'w1')
    const bad = await def.execute({ summary: 'sk-abcdefghijkl12345', next: 'n' }, env.exec())
    assert.equal(bad.ok, false)
    assert.match(bad.error, /credential/)
    assertValid(def, bad)
  } finally { env.cleanup() }
})

test('[memory/tools] propose creates candidates only, validates layer shapes and workId evidence', async () => {
  const env = setup()
  try {
    const def = env.def('dsh_enhance_memory_propose')
    const topic = await def.execute({ layer: 'topic', topic: 'test-runner', text: 'use isolation none' }, env.exec())
    assertValid(def, topic)
    assert.equal(topic.ok, true)
    assert.equal(topic.layer, 'topic')
    assert.equal(topic.scope, 'project')
    assert.equal(topic.conflict, false)
    assert.deepEqual(topic.conflicts, [])
    assert.equal(topic.guidance, `/memory show ${topic.id}`)
    const canon = await def.execute({ layer: 'canon', topics: ['b', 'a'], text: 'Canon text.' }, env.exec())
    assertValid(def, canon)
    assert.equal(canon.ok, true)
    assert.equal(canon.layer, 'canon')
    const scope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
    const ledger = JSON.parse((await import('node:fs')).readFileSync(scope.memoryFile, 'utf8'))
    assert.equal(ledger.topics['test-runner'], undefined)
    assert.equal(ledger.canon.clauses.length, 0)
    assert.equal(ledger.proposals[topic.id].status, 'candidate')
    assert.deepEqual(ledger.proposals[canon.id].topics, ['a', 'b'])
    const badShape = await def.execute({ layer: 'topic', topics: ['a'], text: 'x' }, env.exec())
    assert.equal(badShape.ok, false)
    assertValid(def, badShape)
    const child = await def.execute({ layer: 'topic', topic: 'x', text: 'y' }, env.exec({ origin: 'subagent' }))
    assert.equal(child.ok, false)
    assertValid(def, child)
    // workId evidence: work.verify + latest completion passed
    mkdirSync(join(env.cwd, '.dsh-enhance'), { recursive: true })
    const boulderFile = join(env.cwd, '.dsh-enhance', 'boulder.json')
    writeFileSync(boulderFile, JSON.stringify({
      revision: 1,
      works: { w1: { id: 'w1', status: 'completed', verify: 'v.mjs', session_ids: [] } },
      completion_log: [{ work_id: 'w1', at: 1, state: 'passed' }],
    }))
    const good = await def.execute({ layer: 'topic', topic: 'w1-topic', text: 'lesson', workId: 'w1' }, env.exec())
    assertValid(def, good)
    assert.equal(good.ok, true)
    writeFileSync(boulderFile, JSON.stringify({
      revision: 2,
      works: { w1: { id: 'w1', status: 'active', verify: 'v.mjs', session_ids: [] } },
      completion_log: [{ work_id: 'w1', at: 1, state: 'passed' }, { work_id: 'w1', at: 2, state: 'failed' }],
    }))
    const stale = await def.execute({ layer: 'topic', topic: 'w1-topic2', text: 'lesson', workId: 'w1' }, env.exec())
    assert.equal(stale.ok, false)
    assert.match(stale.error, /latest-not-passed/)
    assertValid(def, stale)
  } finally { env.cleanup() }
})

test('[memory/tools] list is a candidate-only paged browser and never returns full memory views', async () => {
  const env = setup()
  try {
    const profileScope = resolveProfileScope({ name: 'test-profile' }, env.home)
    const profile = createEmptyLedger('profile', NOW, 'test-profile')
    profile.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'c-profile', topics: ['reply'], text: 'Reply concisely.' }], history: [] }
    saveLedger(profileScope.memoryFile, profile)
    const handoff = env.def('dsh_enhance_memory_handoff')
    const propose = env.def('dsh_enhance_memory_propose')
    const list = env.def('dsh_enhance_memory_list')
    const h = await handoff.execute({ summary: 'hidden stream', next: 'later', stream: 'w2' }, env.exec())
    assertValid(handoff, h)
    assert.equal(h.ok, true)
    const p = await propose.execute({ layer: 'topic', topic: 'style', text: 'Use Chinese.' }, env.exec())
    assertValid(propose, p)
    const value = await list.execute({}, env.exec())
    assertValid(list, value)
    assert.equal(value.ok, true)
    assert.equal(value.candidateCount, 1)
    assert.equal(value.candidateOffset, 0)
    assert.equal(value.candidateLimit, 10)
    assert.equal(value.candidateSummaries.length, 1)
    assert.equal(value.candidateSummaries[0].id, p.id)
    assert.equal(value.candidateSummaries[0].conflict, false)
    assert.equal(value.candidateSummaries[0].text, undefined)
    assert.equal(value.candidateSummaries[0].preview, 'Use Chinese.')
    assert.equal(value.candidates, undefined, 'old unbounded full candidate array is gone')
    for (const forbidden of ['workspaceKey', 'root', 'profile', 'project', 'profileStatus', 'projectStatus', 'streamHandoffs']) {
      assert.equal(value[forbidden], undefined, `list no longer returns ${forbidden}`)
    }
    assert.equal(value.candidateNextOffset, undefined)
    const detail = await list.execute({ candidateId: p.id }, env.exec())
    assertValid(list, detail)
    assert.equal(detail.ok, true)
    assert.equal(detail.candidateCount, 1)
    assert.equal(detail.candidate.id, p.id)
    assert.equal(detail.candidate.text, 'Use Chinese.')
    assert.equal(detail.candidateSummaries, undefined)
    assert.equal(detail.profile, undefined)
    const child = await list.execute({}, env.exec({ origin: 'subagent' }))
    assert.equal(child.ok, false)
    assertValid(list, child)
  } finally { env.cleanup() }
})

test('[memory/tools] list pages candidate summaries with bounded previews and fetches full text by id', async () => {
  const env = setup()
  try {
    const propose = env.def('dsh_enhance_memory_propose')
    const list = env.def('dsh_enhance_memory_list')
    const full = 'x'.repeat(200)
    let lastId
    for (let i = 0; i < 12; i++) {
      const proposed = await propose.execute({ layer: 'topic', topic: `task-${i}`, text: full }, env.exec())
      assertValid(propose, proposed)
      assert.equal(proposed.ok, true)
      lastId = proposed.id
    }
    const first = await list.execute({}, env.exec())
    assertValid(list, first)
    assert.equal(first.ok, true)
    assert.equal(first.candidateCount, 12)
    assert.equal(first.candidateSummaries.length, 10)
    assert.equal(first.candidateNextOffset, 10)
    for (const summary of first.candidateSummaries) {
      assert.equal(summary.text, undefined)
      assert.equal(Array.from(summary.preview).length, 121, '120 chars plus ellipsis')
      assert.ok(summary.preview.endsWith('…'))
    }
    const second = await list.execute({ candidateOffset: 10, candidateLimit: 5 }, env.exec())
    assertValid(list, second)
    assert.equal(second.candidateSummaries.length, 2)
    assert.equal(second.candidateNextOffset, undefined)
    assert.equal(second.candidateSummaries[1].id, lastId)
    const detail = await list.execute({ candidateId: lastId }, env.exec())
    assertValid(list, detail)
    assert.equal(detail.candidate.text, full)
    for (const badArgs of [
      { candidateId: 'missing' }, { candidateOffset: -1 }, { candidateLimit: 0 },
      { candidateLimit: 21 }, { candidateOffset: 1.5 }, { candidateId: '' },
    ]) {
      const bad = await list.execute(badArgs, env.exec())
      assert.equal(bad.ok, false)
      assertValid(list, bad)
    }
  } finally { env.cleanup() }
})

test('[memory/tools] overview returns only compact current index data and candidate count', async () => {
  const env = setup()
  try {
    const { projectScope } = seedRich(env)
    const overview = env.def('dsh_enhance_memory_overview')
    const value = await overview.execute({}, env.exec())
    assertValid(overview, value)
    assert.equal(value.ok, true)
    assert.equal(value.profileId, 'test-profile')
    assert.equal(value.workspaceKey, projectScope.workspaceKey)
    assert.equal(value.root, projectScope.root)
    assert.equal(value.profileStatus, 'available')
    assert.equal(value.projectStatus, 'available')
    assert.equal(value.profile.canonRevision, 3)
    assert.equal(value.profile.canonClauseCount, 1)
    assert.deepEqual(value.profile.canonTopics, ['style'])
    assert.deepEqual(value.profile.topics, ['reply'])
    assert.equal(value.profile.handoffCount, 1)
    assert.deepEqual(value.profile.handoffStreams, [{ id: 'main', count: 1, latestSeq: 1 }])
    assert.equal(value.project.canonRevision, 2)
    assert.deepEqual(value.project.canonTopics, ['style'])
    assert.deepEqual(value.project.topics, ['style'])
    assert.equal(value.project.activeStream, 'w1')
    assert.equal(value.project.handoffCount, 3)
    assert.deepEqual(value.project.handoffStreams.map(stream => stream.id), ['main', 'w1', 'w2'])
    assert.equal(value.candidateCount, 1)
    const json = JSON.stringify(value)
    for (const secret of ['Use English.', 'Use Chinese.', 'Reply briefly.', 'Main handoff.', 'Hidden stream handoff.', 'CANDIDATE-SECRET', 'OLD-PROFILE-CANON']) {
      assert.equal(json.includes(secret), false, `overview must not contain memory text: ${secret}`)
    }
    assert.equal('clauses' in value.project, false, 'overview has no clause text arrays')
    assert.equal('clauses' in value.profile, false)
    assert.equal(typeof value.profile.topics[0], 'string', 'overview topics are names, not topic objects with text')
    const child = await overview.execute({}, env.exec({ origin: 'subagent' }))
    assert.equal(child.ok, false)
    assertValid(overview, child)
  } finally { env.cleanup() }
})

test('[memory/tools] read selects current entries by priority/scope/layer/topics/ids/stream and excludes history/candidates', async () => {
  const env = setup()
  try {
    seedRich(env)
    const read = env.def('dsh_enhance_memory_read')
    const all = await read.execute({}, env.exec())
    assertValid(read, all)
    assert.equal(all.ok, true)
    assert.equal(all.matchedCount, 7)
    assert.equal(all.nextCursor, undefined)
    assert.deepEqual(all.entries.map(entry => `${entry.scope}:${entry.layer}:${entry.id}`), [
      'project:canon:j-style', 'profile:canon:p-style',
      'project:topic:t-style', 'profile:topic:t-reply',
      'project:handoff:jh-main', 'project:handoff:jh-work', 'profile:handoff:ph-1',
    ])
    assert.deepEqual(all.entries[0].overridesProfile, ['p-style'])
    assert.deepEqual(all.entries[1].overriddenByProject, ['j-style'])
    assert.deepEqual(all.entries[2].conflictsWith, [{ scope: 'profile', canonRevision: 3, clauseIds: ['p-style'] }])
    const json = JSON.stringify(all)
    for (const secret of ['OLD-PROFILE-CANON', 'OLD-TOPIC', 'OLD-PROJECT-CANON', 'CANDIDATE-SECRET', 'Hidden stream handoff.']) {
      assert.equal(json.includes(secret), false, `read default must exclude ${secret}`)
    }
    const ids = async (args) => {
      const value = await read.execute(args, env.exec())
      assertValid(read, value)
      assert.equal(value.ok, true, value.error)
      return value.entries.map(entry => entry.id)
    }
    assert.deepEqual(await ids({ layer: 'canon' }), ['j-style', 'p-style'])
    assert.deepEqual(await ids({ scope: 'profile' }), ['p-style', 't-reply', 'ph-1'])
    assert.deepEqual(await ids({ topics: ['style'] }), ['j-style', 'p-style', 't-style'])
    assert.deepEqual(await ids({ ids: ['p-style', 't-reply', 'jh-work'] }), ['p-style', 't-reply', 'jh-work'])
    assert.deepEqual(await ids({ layer: 'handoff' }), ['jh-main', 'jh-work', 'ph-1'])
    assert.deepEqual(await ids({ layer: 'handoff', stream: 'w2' }), ['jh-hidden'])
    assert.deepEqual(await ids({ layer: 'handoff', topics: ['style'] }), [])
    const first = await read.execute({ limit: 2 }, env.exec())
    assertValid(read, first)
    assert.deepEqual(first.entries.map(entry => entry.id), ['j-style', 'p-style'])
    assert.equal(first.nextCursor, 2)
    const second = await read.execute({ cursor: 2, limit: 2 }, env.exec())
    assertValid(read, second)
    assert.deepEqual(second.entries.map(entry => entry.id), ['t-style', 't-reply'])
    assert.equal(second.nextCursor, 4)
    for (const badArgs of [
      { scope: 'bad' }, { layer: 'candidate' }, { topics: ['Bad Slug'] }, { ids: [] },
      { ids: [''] }, { stream: 'Bad Slug' }, { cursor: -1 }, { limit: 0 }, { limit: 21 },
      { cursor: 1.5 }, { topics: 'style' },
    ]) {
      const bad = await read.execute(badArgs, env.exec())
      assert.equal(bad.ok, false, JSON.stringify(badArgs))
      assertValid(read, bad)
    }
    const child = await read.execute({}, env.exec({ origin: 'subagent' }))
    assert.equal(child.ok, false)
    assertValid(read, child)
  } finally { env.cleanup() }
})

test('[memory/tools] read pages by the 4000-char entry budget and resumes at nextCursor', async () => {
  const env = setup()
  try {
    const profileScope = resolveProfileScope({ name: 'test-profile' }, env.home)
    const profile = createEmptyLedger('profile', NOW, 'test-profile')
    profile.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'p-big', topics: ['profile-topic'], text: 'p'.repeat(1900) }], history: [] }
    saveLedger(profileScope.memoryFile, profile)
    const projectScope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
    const project = createEmptyLedger('project', NOW)
    project.canon = { revision: 1, updatedAt: NOW, clauses: [{ id: 'j-big', topics: ['project-topic'], text: 'j'.repeat(1900) }], history: [] }
    saveLedger(projectScope.memoryFile, project)
    const read = env.def('dsh_enhance_memory_read')
    const first = await read.execute({ layer: 'canon', limit: 10 }, env.exec())
    assertValid(read, first)
    assert.equal(first.ok, true)
    assert.equal(first.matchedCount, 2)
    assert.equal(first.entries.length, 1)
    assert.equal(first.entries[0].id, 'j-big')
    assert.equal(first.nextCursor, 1)
    const second = await read.execute({ layer: 'canon', cursor: first.nextCursor, limit: 10 }, env.exec())
    assertValid(read, second)
    assert.equal(second.entries.length, 1)
    assert.equal(second.entries[0].id, 'p-big')
    assert.equal(second.nextCursor, undefined)
  } finally { env.cleanup() }
})
