// boulder_start / boulder_complete 的工具层安全契约：证据绑定不可降级，
// 未测量/失败不得结算；只有 verify 通过的 complete 才释放写令牌。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { registerBoulderTools } from '../lib/tools/boulder-tools.js'
import { readBoulder } from '../lib/features/boulder/store.js'
import { claimWriteToken } from '../lib/features/boulder/write-token.js'

function tools () {
  const defs = new Map()
  registerBoulderTools({ tools: { register (def) { defs.set(def.name, def); return () => {} } } }, true)
  return defs
}

function exec (cwd, id = 'session-tools') {
  return { agent: { session: { header: { id, cwd } } } }
}

function verifyScript (dir, code) {
  const ext = process.platform === 'win32' ? '.cmd' : '.sh'
  const p = join(dir, `verify-${code}${ext}`)
  writeFileSync(p, process.platform === 'win32' ? `@echo off\nexit /b ${code}\n` : `#!/bin/sh\nexit ${code}\n`)
  return p
}

test('[boulder-tools] start binds verify/manifest once, preserves them on omission, rejects replacement', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-bt-'))
  try {
    writeFileSync(join(dir, 'protected.txt'), 'evidence')
    writeFileSync(join(dir, 'other.txt'), 'other')
    const start = tools().get('boulder_start')
    const script = verifyScript(dir, 0)
    const first = await start.execute({ work_id: 'w1', plan_name: 'first', verify: script, protected_files: ['protected.txt'] }, exec(dir))
    assert.equal(first.ok, true)
    const hash = first.active_work.protected_hashes['protected.txt']
    assert.match(hash, /^[0-9a-f]{64}$/)

    const second = await start.execute({ work_id: 'w1', plan_name: 'renamed' }, exec(dir))
    assert.equal(second.ok, true)
    assert.equal(second.active_work.verify, script, '省略 verify 不得清掉原绑定')
    assert.deepEqual(second.active_work.protected_files, ['protected.txt'])
    assert.equal(second.active_work.protected_hashes['protected.txt'], hash, '省略清单不得重挂哈希')
    assert.equal(second.active_work.plan_name, 'renamed')

    await assert.rejects(() => start.execute({ work_id: 'w1', verify: verifyScript(dir, 1) }, exec(dir)), /verify is already bound/)
    await assert.rejects(() => start.execute({ work_id: 'w1', protected_files: ['other.txt'] }, exec(dir)), /protected_files is already bound/)
    await assert.rejects(() => start.execute({ work_id: 'w2', protected_files: ['missing.txt'] }, exec(dir)), /must exist and be readable/)
    await assert.rejects(() => start.execute({ work_id: 'w3', protected_files: ['../outside.txt'] }, exec(dir)), /stay inside/)
    await assert.rejects(() => start.execute({ work_id: 'w3', protected_files: [join(dir, 'protected.txt')] }, exec(dir)), /stay inside/)
    assert.equal(readBoulder(dir).state.works.w1.verify, script)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[boulder-tools] complete without verify returns unmeasured and does not settle/release', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-bt-'))
  try {
    const defs = tools()
    await defs.get('boulder_start').execute({ work_id: 'w1' }, exec(dir))
    assert.equal(claimWriteToken(dir, 'session-tools'), true)
    const out = await defs.get('boulder_complete').execute({ work_id: 'w1' }, exec(dir))
    assert.equal(out.ok, false)
    assert.equal(out.state, 'unmeasured')
    assert.deepEqual(validateJsonSchemaValue(defs.get('boulder_complete').output.schema, out), [])
    const { state } = readBoulder(dir)
    assert.equal(state.works.w1.status, 'active')
    assert.equal(state.active_work_id, 'w1')
    assert.equal(state.exec_holder, 'session-tools')
    assert.equal(state.completion_log?.at(-1)?.state, 'unmeasured')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[boulder-tools] complete rejects failed verify and leaves work active/token held', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-bt-'))
  try {
    const defs = tools()
    await defs.get('boulder_start').execute({ work_id: 'w1', verify: verifyScript(dir, 1) }, exec(dir))
    assert.equal(claimWriteToken(dir, 'session-tools'), true)
    const out = await defs.get('boulder_complete').execute({ work_id: 'w1' }, exec(dir))
    assert.equal(out.ok, false)
    assert.equal(out.state, 'failed')
    const { state } = readBoulder(dir)
    assert.equal(state.works.w1.status, 'active')
    assert.equal(state.active_work_id, 'w1')
    assert.equal(state.exec_holder, 'session-tools')
    assert.equal(state.completion_log?.at(-1)?.state, 'failed')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[boulder-tools] complete settles and releases only after passing verify + intact manifest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-bt-'))
  try {
    writeFileSync(join(dir, 'protected.txt'), 'evidence')
    const defs = tools()
    await defs.get('boulder_start').execute({
      work_id: 'w1',
      verify: verifyScript(dir, 0),
      protected_files: ['protected.txt'],
    }, exec(dir))
    assert.equal(claimWriteToken(dir, 'session-tools'), true)
    const out = await defs.get('boulder_complete').execute({ work_id: 'w1' }, exec(dir))
    assert.equal(out.ok, true)
    assert.equal(out.state, 'passed')
    assert.deepEqual(validateJsonSchemaValue(defs.get('boulder_complete').output.schema, out), [])
    const { state } = readBoulder(dir)
    assert.equal(state.works.w1.status, 'completed')
    assert.equal(state.active_work_id, undefined)
    assert.equal(state.exec_holder, undefined)
    assert.equal(state.completion_log?.at(-1)?.state, 'passed')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
