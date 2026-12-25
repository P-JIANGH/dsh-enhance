import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  profileKeyOf,
  resolveDshHome,
  resolveEffectiveDirectory,
  resolveProfileScope,
  resolveProjectScope,
  findGitCommonDir,
  workspaceKeyOf,
  profileMemoryFile,
} from '../lib/features/memory/scope.js'
import {
  activeWorkIdAt,
  boulderRootOf,
  checkWorkEvidence,
  resolveDefaultStream,
} from '../lib/features/memory/boulder-ref.js'

function hasGit() {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}

test('[memory/scope] profileKey is filename-safe, reversible and distinct per name', () => {
  const key = profileKeyOf('desktop')
  assert.equal(key, 'ZGVza3RvcA')
  assert.match(profileKeyOf('../evil\\name:with/chars'), /^[A-Za-z0-9_-]+$/)
  assert.equal(Buffer.from(profileKeyOf('个人 profile'), 'base64url').toString('utf8'), '个人 profile')
  assert.notEqual(profileKeyOf('a'), profileKeyOf('b'))
  assert.match(workspaceKeyOf('C:/repo/.git'), /^[0-9a-f]{64}$/)
  assert.notEqual(workspaceKeyOf('C:/a'), workspaceKeyOf('C:/b'))
})

test('[memory/scope] DSH_HOME precedence and profile storage path', () => {
  const custom = resolve('C:/some/home')
  assert.equal(resolveDshHome({ DSH_HOME: custom }), custom)
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }), join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '~' }), homedir())
  const profile = resolveProfileScope({ name: 'desktop' }, custom)
  assert.equal(profile.available, true)
  assert.equal(profile.profileId, 'desktop')
  assert.equal(profile.memoryFile, profileMemoryFile(custom, profileKeyOf('desktop')))
  assert.ok(profile.memoryFile.startsWith(join(custom, 'data', 'dsh-enhance', 'memory', 'profiles')))
  for (const bad of [undefined, {}, { name: '' }, { name: '   ' }]) {
    const disabled = resolveProfileScope(bad, custom)
    assert.equal(disabled.available, false)
    assert.equal(disabled.reason, 'no-profile-context')
  }
})

test('[memory/scope] effective directory prefers workingDirectory projection, never default for no-cwd sessions', () => {
  const session = { header: { cwd: 'C:/orig' } }
  assert.deepEqual(
    resolveEffectiveDirectory(session, { get: () => 'C:/moved', host: () => undefined }),
    { available: true, cwd: 'C:/moved' },
  )
  assert.deepEqual(resolveEffectiveDirectory(session, undefined), { available: true, cwd: 'C:/orig' })
  assert.deepEqual(
    resolveEffectiveDirectory({ header: {} }, { get: () => 'C:/launch-dir', host: () => undefined }),
    { available: false, reason: 'no-original-cwd' },
  )
  assert.deepEqual(
    resolveEffectiveDirectory(session, { get: () => 'C:/moved', host: () => ({ id: 'remote', cwd: '/srv' }) }),
    { available: false, reason: 'non-local-host' },
  )
  assert.equal(
    resolveEffectiveDirectory(session, { get: () => { throw new Error('boom') } }).reason,
    'service-error',
  )
})

test('[memory/scope] non-git directory stores under DSH_HOME workspaces, stable per directory', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-mem-ws-'))
  try {
    const work = join(base, 'work')
    const other = join(base, 'other')
    mkdirSync(work); mkdirSync(other)
    const home = join(base, 'home')
    const a = resolveProjectScope({ header: { cwd: work } }, { dshHome: home })
    const b = resolveProjectScope({ header: { cwd: other } }, { dshHome: home })
    assert.equal(a.available, true)
    assert.equal(b.available, true)
    assert.equal(a.kind, 'workspace')
    assert.equal(a.workspaceKey, workspaceKeyOf(a.root))
    assert.equal(a.memoryFile, join(home, 'data', 'dsh-enhance', 'memory', 'workspaces', `${a.workspaceKey}.json`))
    assert.notEqual(a.workspaceKey, b.workspaceKey)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('[memory/scope] broken git marker disables Project rather than falling back to workspace', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-mem-badgit-'))
  try {
    writeFileSync(join(base, '.git'), 'not a gitdir pointer')
    const found = findGitCommonDir(base)
    assert.equal(found.status, 'error')
    const scope = resolveProjectScope({ header: { cwd: base } }, { dshHome: join(base, 'home') })
    assert.equal(scope.available, false)
    assert.match(scope.reason, /^git-common-dir:/)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('[memory/scope] main repo, subdir and linked worktree resolve to one common dir and ledger', (t) => {
  if (!hasGit()) { t.skip('git is not available'); return }
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-mem-git-'))
  try {
    const repo = join(base, 'repo')
    const sub = join(repo, 'sub')
    const wt = join(base, 'wt')
    mkdirSync(repo)
    execFileSync('git', ['init', '-q'], { cwd: repo })
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-q', '-m', 'init'], { cwd: repo })
    mkdirSync(sub)
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt', wt], { cwd: repo })
    const fromRepo = findGitCommonDir(repo)
    const fromSub = findGitCommonDir(sub)
    const fromWt = findGitCommonDir(wt)
    assert.equal(fromRepo.status, 'found')
    assert.equal(fromSub.status, 'found')
    assert.equal(fromWt.status, 'found')
    assert.equal(fromSub.commonDir, fromRepo.commonDir)
    assert.equal(fromWt.commonDir, fromRepo.commonDir)
    const home = join(base, 'home')
    const scopes = [repo, sub, wt].map(cwd => resolveProjectScope({ header: { cwd } }, { dshHome: home }))
    for (const scope of scopes) {
      assert.equal(scope.available, true)
      assert.equal(scope.kind, 'git')
      assert.equal(scope.workspaceKey, workspaceKeyOf(fromRepo.commonDir))
      assert.equal(scope.memoryFile, join(fromRepo.commonDir, 'dsh-enhance', 'memory.json'))
    }
  } finally { rmSync(base, { recursive: true, force: true, maxRetries: 3 }) }
})

function writeLedger(root, state) {
  mkdirSync(join(root, '.dsh-enhance'), { recursive: true })
  writeFileSync(join(root, '.dsh-enhance', 'boulder.json'), JSON.stringify(state))
}

test('[memory/boulder] root is header.cwd, stream falls back to main, dangling active is ignored', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-enhance-mem-boulder-'))
  try {
    assert.equal(boulderRootOf({ header: { cwd: root } }), root)
    assert.equal(boulderRootOf(undefined), null)
    assert.equal(boulderRootOf({ header: { cwd: '  ' } }), null)
    assert.equal(resolveDefaultStream(root), 'main')
    writeLedger(root, {
      revision: 1,
      active_work_id: 'w1',
      works: { w1: { id: 'w1', status: 'completed', verify: 'node verify.mjs', session_ids: [] } },
      completion_log: [{ work_id: 'w1', at: 1, state: 'passed' }],
    })
    assert.equal(activeWorkIdAt(root), 'w1')
    assert.equal(resolveDefaultStream(root), 'w1')
    assert.deepEqual(checkWorkEvidence(root, 'w1'), { ok: true })
    assert.equal(checkWorkEvidence(root, 'w1').ok, true)
    assert.equal(checkWorkEvidence(null, 'w1').reason, 'no-boulder-root')
    assert.equal(checkWorkEvidence(root, 'missing').reason, 'unknown-work')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('[memory/boulder] workId requires work.verify and the latest completion to be passed', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-enhance-mem-evidence-'))
  try {
    writeLedger(root, {
      revision: 1,
      works: {
        good: { id: 'good', status: 'completed', verify: 'v.mjs', session_ids: [] },
        noVerify: { id: 'noVerify', status: 'completed', session_ids: [] },
        latestFail: { id: 'latestFail', status: 'active', verify: 'v.mjs', session_ids: [] },
        noLog: { id: 'noLog', status: 'completed', verify: 'v.mjs', session_ids: [] },
      },
      completion_log: [
        { work_id: 'good', at: 1, state: 'failed' },
        { work_id: 'good', at: 2, state: 'passed' },
        { work_id: 'noVerify', at: 1, state: 'passed' },
        { work_id: 'latestFail', at: 1, state: 'passed' },
        { work_id: 'latestFail', at: 2, state: 'tampered' },
      ],
    })
    assert.deepEqual(checkWorkEvidence(root, 'good'), { ok: true })
    assert.equal(checkWorkEvidence(root, 'noVerify').reason, 'verify-missing')
    assert.equal(checkWorkEvidence(root, 'latestFail').reason, 'latest-not-passed')
    assert.equal(checkWorkEvidence(root, 'noLog').reason, 'no-completion-record')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
