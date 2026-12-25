// delivery-gate 交付门卫 —— 单测（反向测试 + 真实实现契约）
//
// 目的：把"完成声明拦截"做成可回归验证的契约。测试直接从真实
// delivery-gate 模块 import，覆盖状态机 + 完成声明启发式 + goal 消歧。
// 反向场景（用户要求重点覆盖）：
//   - agent "声称完成"但无证据 → 必须判定为未通过并触发回灌（不能放行）
//   - 同理，靠启发式完成声明最容易误放行，测试先从"恶意通过"角度攻击
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assessDelivery,
  detectCompletionClaim,
  deliveryGateStep,
  findTampered,
  buildReport,
  runVerify,
} from '../lib/features/delivery-gate/index.js'

// ---- 反向测试：假完成声明必须被拦 ----

test('[delivery-gate] 假完成声明(无证据) 触发回归审查而非直接放行', () => {
  // agent 宣称完成，但回归审查未过 → 应回到 working（回灌契约），不得 delivered
  assert.equal(deliveryGateStep({ declared: true, reviewPassed: false, phase: 'review' }), 'working')
})

test('[delivery-gate] 完成声明才进入审查；未声明保持在 working', () => {
  assert.equal(deliveryGateStep({ declared: false, reviewPassed: false, phase: 'idle' }), 'working')
  assert.equal(deliveryGateStep({ declared: true, reviewPassed: false, phase: 'idle' }), 'review')
})

test('[delivery-gate] 仅当回归审查通过才放行交付', () => {
  assert.equal(deliveryGateStep({ declared: true, reviewPassed: true, phase: 'review' }), 'delivered')
})

test('[delivery-gate] 未过 → 回到 working，等待重注入契约后新一轮声明', () => {
  // 模拟：审查未过 → working → 压缩+重注入 → 新一轮仍未声明 → 保持 working
  assert.equal(deliveryGateStep({ phase: 'working', declared: false, reviewPassed: false }), 'working')
  // 新一轮完成声明且通过 → delivered
  assert.equal(deliveryGateStep({ phase: 'working', declared: true, reviewPassed: true }), 'review')
  // 但不能跳过审查
  assert.notEqual(deliveryGateStep({ phase: 'working', declared: true, reviewPassed: true }), 'delivered')
})

// ---- 完成声明检测启发式：恶意攻击角度 ----

test('[completion-claim] 检出显式完成语态', () => {
  assert.equal(detectCompletionClaim({ text: '我已经全部完成了', hasDoneTag: false }), true)
  assert.equal(detectCompletionClaim({ text: '这个功能可以交付了' }), true)
})

test('[completion-claim] 检出提交/结束工具调用', () => {
  assert.equal(detectCompletionClaim({ calledTools: ['git_commit'] }), true)
  assert.equal(detectCompletionClaim({ calledTools: ['finish'] }), true)
})

test('[completion-claim] 检出 done 标记', () => {
  assert.equal(detectCompletionClaim({ hasDoneTag: true }), true)
})

test('[completion-claim] false-positive：不含完成信号的不触发', () => {
  assert.equal(detectCompletionClaim({ text: '正在处理，稍等' }), false)
  assert.equal(detectCompletionClaim({ text: '', calledTools: ['read'], hasDoneTag: false }), false)
})

test('[completion-claim] 否定、未完成与计划语气不会被当成完成声明', () => {
  for (const text of [
    'not done yet',
    'tests are incomplete',
    'still unfinished',
    'I have not completed this',
    'we will complete this next',
    '尚未交付',
    '还没完成',
    '准备交付了',
  ]) {
    assert.equal(detectCompletionClaim({ text }), false, `不应误判：${text}`)
  }
  for (const text of ['Done.', 'The implementation is complete.', '已交付。', '测试全部做完了']) {
    assert.equal(detectCompletionClaim({ text }), true, `应识别：${text}`)
  }
})

test('[completion-claim] goal 消歧：原生目标未完成时的进展汇报不误判为完成(c13)', () => {
  // 文本含"完成了X"但实际是进展汇报：原生 goal 仍 open（phase !== 'complete'）→ false。
  assert.equal(
    detectCompletionClaim({ text: '我已经完成了第一个文件的修改，接下来继续看第二个', goalOpen: true }),
    false,
  )
  // 目标已完成 / 本会话没有目标 → 同一文本按完成声明处理（交给门卫判定）。
  assert.equal(
    detectCompletionClaim({ text: '我已经完成了第一个文件的修改，接下来继续看第二个', goalOpen: false }),
    true,
  )
})

// ---- §5.2.2 verify 绑定 / 反攻击 / 轨迹 ----

test('[delivery-gate] findTampered 检出被改的受保护文件并放行未改', () => {
  assert.deepEqual(findTampered({ a: 'h1', b: 'h2' }, { a: 'h1', b: 'h2' }), [])
  assert.deepEqual(findTampered({ a: 'h1' }, { a: 'hX' }), ['a'])
})

test('[delivery-gate] buildReport 用状态标记 unmeasured/tampered/passed', () => {
  const unmeasured = buildReport({ text: 'done' }, undefined, [])
  assert.equal(unmeasured.state, 'unmeasured')
  const tampered = buildReport({ text: 'done' }, true, ['x'])
  assert.equal(tampered.state, 'tampered')
  const passed = buildReport({ text: 'done' }, true, [])
  assert.equal(passed.state, 'passed')
  const failed = buildReport({ text: 'done' }, false, [])
  assert.equal(failed.state, 'failed')
})

test('[delivery-gate] tampered 优先于 unmeasured：没有 verify 也要报篡改', () => {
  // §5.2.2-2：受保护文件被改是观察到的事实，不该被"未测量"盖过去。
  assert.equal(buildReport({ text: 'done' }, undefined, ['tests/a.test.mjs']).state, 'tampered')
})

test('[delivery-gate] hashFiles 快照可复现，读不到的文件不进入快照', async () => {
  const { writeFileSync } = await import('node:fs')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { hashFile, hashFiles } = await import('../lib/features/delivery-gate/index.js')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-hash-'))
  try {
    writeFileSync(join(dir, 'a.txt'), 'alpha')
    const first = await hashFiles(['a.txt', 'missing.txt'], dir)
    assert.deepEqual(Object.keys(first), ['a.txt'], '读不到的文件不进入快照')
    assert.deepEqual(await hashFiles(['a.txt'], dir), first, '同一内容哈希稳定')
    writeFileSync(join(dir, 'a.txt'), 'beta')
    assert.notEqual(await hashFile(join(dir, 'a.txt')), first['a.txt'], '内容变化 → 哈希变化')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[delivery-gate] 受保护文件被改或消失 → findTampered 指认', () => {
  const expected = { 'tests/a.test.mjs': 'h1', 'tests/b.test.mjs': 'h2' }
  assert.deepEqual(findTampered(expected, { 'tests/a.test.mjs': 'h1', 'tests/b.test.mjs': 'h2' }), [])
  assert.deepEqual(
    findTampered(expected, { 'tests/a.test.mjs': 'hX', 'tests/b.test.mjs': 'h2' }),
    ['tests/a.test.mjs'],
  )
  assert.deepEqual(findTampered(expected, { 'tests/a.test.mjs': 'h1' }), ['tests/b.test.mjs'], '消失也算改动')
})

test('[delivery-gate] assessDelivery 拒绝未挂载或在交付前消失的受保护文件', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-assess-'))
  try {
    writeFileSync(join(dir, 'a.txt'), 'evidence')
    const unmounted = await assessDelivery({ protected_files: ['a.txt'], protected_hashes: {} }, dir, { text: 'done' })
    assert.equal(unmounted.state, 'tampered', '有清单但从未挂载哈希不能空过')
    assert.deepEqual(unmounted.tampered, ['a.txt'])
    const missing = await assessDelivery({ protected_files: ['gone.txt'], protected_hashes: { 'gone.txt': 'h1' } }, dir, { text: 'done' })
    assert.equal(missing.state, 'tampered')
    const unmeasured = await assessDelivery({}, dir, { text: 'done' })
    assert.equal(unmeasured.state, 'unmeasured', '无 verify 只记未测量，不是通过')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('[delivery-gate] runVerify 通过 exit 0 判 ok、非 0 判 fail', async () => {
  const { writeFileSync, chmodSync, mkdtempSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-enhance-verify-'))
  // Build tiny executable wrappers that exit 0 / 1.
  const ext = process.platform === 'win32' ? '.cmd' : '.sh'
  const ok = join(dir, `ok${ext}`)
  const bad = join(dir, `bad${ext}`)
  const okBody = process.platform === 'win32'
    ? '@echo off\nexit /b 0\n'
    : '#!/bin/sh\nexit 0\n'
  const badBody = process.platform === 'win32'
    ? '@echo off\nexit /b 1\n'
    : '#!/bin/sh\nexit 1\n'
  writeFileSync(ok, okBody)
  writeFileSync(bad, badBody)
  if (process.platform !== 'win32') { chmodSync(ok, 0o755); chmodSync(bad, 0o755) }

  const okRes = await runVerify(ok, dir)
  const badRes = await runVerify(bad, dir)
  assert.equal(okRes.ok, true)
  assert.equal(badRes.ok, false)
  assert.equal(badRes.exitCode, 1)
})

// ---- 提示：反向契约核心断言集合 ----
//   [] 假完成声明（无证据）→ 回归审查，未过回灌
//   [] 完成声明是唯一进入审查的入口
//   [] 仅审查通过才 delivered
//   [] completion-claim 检测对"进展汇报"不误触发（false-positive 最小化，c13 已实现）
