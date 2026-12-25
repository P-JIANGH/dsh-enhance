import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveProjectScope } from '../lib/features/memory/scope.js'
import { loadLedger, validateLedger } from '../lib/features/memory/store.js'
import {
  approveMemoryCandidate, editMemoryCanon, proposeMemory, resolveMemoryCandidate, showMemoryCandidate,
} from '../lib/features/memory/service.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SERVICE_URL = pathToFileURL(join(ROOT, 'lib', 'features', 'memory', 'service.js')).href
const LOCK_URL = pathToFileURL(join(ROOT, 'lib', 'features', 'memory', 'lock.js')).href

function runNode(code, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, ...env },
      stdio: 'ignore',
    })
    child.on('error', error => resolve({ code: -1, error }))
    child.on('exit', (code, signal) => resolve({ code, signal }))
  })
}

const CONTEXT = `
import { approveMemoryCandidate, appendProjectHandoff, editMemoryCanon, proposeMemory, resolveMemoryCandidate, showMemoryCandidate } from ${JSON.stringify(SERVICE_URL)};
const cwd = process.env.WORK_CWD;
const wd = { get: (session) => session.header.cwd, host: () => undefined };
const ctx = { profileContext: { name: 'test-profile' }, get: (name) => name === 'workingDirectory' ? wd : undefined };
const agent = { session: { header: { id: process.env.WORKER_ID || 'w', cwd } } };
`

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-memconc-'))
  const home = join(base, 'home')
  const cwd = join(base, 'work')
  mkdirSync(cwd)
  const wd = { get: (session) => session.header.cwd, host: () => undefined }
  const ctx = { profileContext: { name: 'test-profile' }, get: (name) => name === 'workingDirectory' ? wd : undefined }
  const agent = { session: { header: { id: 'parent', cwd } } }
  const env = { DSH_HOME: home, WORK_CWD: cwd }
  return { base, home, cwd, ctx, agent, env, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

test('[memory/concurrency] real processes appending handoffs lose no updates', async () => {
  const env = setup()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = env.home
  try {
    const jobs = []
    for (let i = 0; i < 6; i++) {
      const code = `${CONTEXT}
const r = appendProjectHandoff(ctx, agent, { stream: process.env.STREAM, summary: 'worker-' + process.env.WORKER_ID, next: 'next' });
if (!r.ok) { console.error(r.code, r.error); process.exit(2) }
`
      jobs.push(runNode(code, { ...env.env, STREAM: `s${i}`, WORKER_ID: `w${i}` }))
    }
    const results = await Promise.all(jobs)
    assert.deepEqual(results.map(r => r.code), [0, 0, 0, 0, 0, 0])
    const scope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
    assert.equal(scope.available, true)
    const loaded = loadLedger(scope.memoryFile, 'project')
    assert.equal(loaded.ok, true)
    assert.equal(loaded.ledger.writeSeq, 6, 'every concurrent append got a unique seq')
    assert.equal(loaded.ledger.revision, 6)
    assert.equal(loaded.ledger.handoffs.length, 6)
    assert.deepEqual(loaded.ledger.handoffs.map(h => h.stream).sort(), ['s0', 's1', 's2', 's3', 's4', 's5'])
    assert.equal(validateLedger(loaded.ledger), undefined)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    env.cleanup()
  }
})

test('[memory/concurrency] concurrent approvals of one candidate: exactly one wins, ledger stays valid', async () => {
  const env = setup()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = env.home
  try {
    const proposed = proposeMemory(env.ctx, env.agent, { layer: 'topic', topic: 'x', text: 'y' })
    assert.equal(proposed.ok, true)
    const id = proposed.value.id
    const resultsDir = join(env.base, 'results')
    mkdirSync(resultsDir)
    const token = 'v1:0:0'
    const jobs = []
    for (let i = 0; i < 4; i++) {
      const code = `${CONTEXT}
import { writeFileSync } from 'node:fs';
const r = approveMemoryCandidate(ctx, agent, process.env.CANDIDATE_ID, process.env.EXPECT);
writeFileSync(process.env.RESULT_FILE, JSON.stringify({ ok: r.ok, code: r.ok ? null : r.code }));
process.exit(0)
`
      jobs.push(runNode(code, { ...env.env, CANDIDATE_ID: id, EXPECT: token, RESULT_FILE: join(resultsDir, `${i}.json`), WORKER_ID: `a${i}` }))
    }
    const exits = await Promise.all(jobs)
    assert.deepEqual(exits.map(r => r.code), [0, 0, 0, 0])
    const results = readdirSync(resultsDir).map(file => JSON.parse(readFileSync(join(resultsDir, file), 'utf8')))
    assert.equal(results.filter(r => r.ok).length, 1, `exactly one approval wins: ${JSON.stringify(results)}`)
    assert.deepEqual(results.filter(r => !r.ok).map(r => r.code).sort(), ['NOT_CANDIDATE', 'NOT_CANDIDATE', 'NOT_CANDIDATE'])
    const scope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
    const loaded = loadLedger(scope.memoryFile, 'project')
    assert.equal(loaded.ok, true)
    assert.equal(loaded.ledger.topics.x.current.text, 'y')
    assert.equal(loaded.ledger.proposals[id].status, 'approved')
    assert.equal(validateLedger(loaded.ledger), undefined)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    env.cleanup()
  }
})

test('[memory/concurrency] two processes take the same profile+project locks in opposite input order without deadlock or overlap', async () => {
  const env = setup()
  try {
    const profileFile = join(env.base, 'profile.json')
    const projectFile = join(env.base, 'project.json')
    const log = join(env.base, 'lock.log')
    const code = `
import { appendFileSync } from 'node:fs';
import { withMemoryLocks } from ${JSON.stringify(LOCK_URL)};
const files = process.env.ORDER === 'profile-first' ? [process.env.PROFILE_FILE, process.env.PROJECT_FILE] : [process.env.PROJECT_FILE, process.env.PROFILE_FILE];
withMemoryLocks(files, () => {
  appendFileSync(process.env.LOG_FILE, 'start ' + process.env.WORKER_ID + '\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
  appendFileSync(process.env.LOG_FILE, 'end ' + process.env.WORKER_ID + '\\n');
});
`
    const jobs = [
      runNode(code, { PROFILE_FILE: profileFile, PROJECT_FILE: projectFile, ORDER: 'profile-first', WORKER_ID: 'A', LOG_FILE: log }),
      runNode(code, { PROFILE_FILE: profileFile, PROJECT_FILE: projectFile, ORDER: 'project-first', WORKER_ID: 'B', LOG_FILE: log }),
    ]
    const exits = await Promise.all(jobs)
    assert.deepEqual(exits.map(r => r.code), [0, 0], 'sorted lock acquisition must not deadlock')
    const lines = readFileSync(log, 'utf8').trim().split(/\r?\n/)
    assert.equal(lines.length, 4, 'each worker records start/end once')
    assert.match(lines[0], /^start (A|B)$/)
    const first = lines[0].slice(6)
    const second = first === 'A' ? 'B' : 'A'
    assert.equal(lines[1], `end ${first}`, 'no overlap: first holder releases before the other starts')
    assert.equal(lines[2], `start ${second}`)
    assert.equal(lines[3], `end ${second}`)
  } finally { env.cleanup() }
})

test('[memory/concurrency] another process changes Profile Canon between show and approve: old token is stale, no project write; overwrite stays in project scope', async () => {
  const env = setup()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = env.home
  try {
    const added = editMemoryCanon(env.ctx, env.agent, 'profile', { op: 'add', topics: ['style'], text: 'Use English.' })
    assert.equal(added.ok, true)
    const proposed = proposeMemory(env.ctx, env.agent, { layer: 'topic', topic: 'style', text: 'Use Chinese.' })
    assert.equal(proposed.ok, true)
    const id = proposed.value.id
    const before = showMemoryCandidate(env.ctx, env.agent, id)
    assert.equal(before.ok, true)
    assert.equal(before.value.expect, 'v1:1:0')
    const scope = resolveProjectScope({ header: { cwd: env.cwd } }, { dshHome: env.home })
    const original = readFileSync(scope.memoryFile, 'utf8')
    const code = `${CONTEXT}
const r = editMemoryCanon(ctx, agent, 'profile', { op: 'add', topics: ['extra'], text: 'Extra profile clause.' });
if (!r.ok) { console.error(r.code, r.error); process.exit(2) }
`
    const child = await runNode(code, env.env)
    assert.equal(child.code, 0)
    const stale = approveMemoryCandidate(env.ctx, env.agent, id, before.value.expect)
    assert.equal(stale.ok, false)
    assert.equal(stale.code, 'STALE')
    assert.equal(readFileSync(scope.memoryFile, 'utf8'), original, 'stale approval must not write Project ledger')
    const afterEdit = showMemoryCandidate(env.ctx, env.agent, id)
    assert.equal(afterEdit.ok, true)
    assert.equal(afterEdit.value.expect, 'v1:2:0')
    assert.equal(afterEdit.value.conflicts.length, 1)
    const overwritten = resolveMemoryCandidate(env.ctx, env.agent, id, 'overwrite-canon', afterEdit.value.expect)
    assert.equal(overwritten.ok, true)
    const project = loadLedger(scope.memoryFile, 'project')
    assert.equal(project.ok, true)
    assert.equal(project.ledger.canon.clauses[0].text, 'Use Chinese.')
    const profileScope = join(env.home, 'data', 'dsh-enhance', 'memory', 'profiles')
    const profileFile = join(profileScope, readdirSync(profileScope)[0])
    const profile = loadLedger(profileFile, 'profile')
    assert.equal(profile.ok, true)
    assert.equal(profile.ledger.canon.clauses.length, 2)
    assert.equal(profile.ledger.canon.clauses[0].text, 'Use English.')
    assert.equal(profile.ledger.canon.revision, 2, 'project overwrite never rewrites profile canon')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    env.cleanup()
  }
})
