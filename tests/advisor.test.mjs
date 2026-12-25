// Advisor companion-review unit tests: severity envelope parsing and the
// emission guard (de-dupe + rate limit). These pin the pure logic that the
// runtime relies on, independent of the live dsh loop.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseAdvisorEmission, declaresNoEmission, MAX_EMISSION_BODY_CHARS } from '../lib/features/advisor/severity.js'
import { createEmissionGuard } from '../lib/features/advisor/emission-guard.js'
import { ADVISOR_SYSTEM_PROMPT } from '../lib/features/advisor/prompt.js'
import { runReviewCall, registerAdvisorRuntime, extractIncrementText, MAX_INCREMENT_CHARS, MAX_ADVISOR_OUTPUT_TOKENS } from '../lib/features/advisor/runtime.js'
import { CONTEXT_SOURCE_KIND } from '../lib/shared/provenance.js'

test('[advisor-prompt] 系统提示与 prompts/modes/advisor.md 逐字一致且工具口径无矛盾', () => {
  const source = readFileSync(new URL('../prompts/modes/advisor.md', import.meta.url), 'utf8').trim()
  assert.equal(ADVISOR_SYSTEM_PROMPT, source)
  assert.match(source, /不提供任何工具/)
  assert.doesNotMatch(source, /用只读工具|check them with your tools/)
})

test('[advisor-severity] NONE marker → null', () => {
  assert.equal(parseAdvisorEmission('ADVISOR: NONE'), null)
  assert.equal(parseAdvisorEmission('Some text\nADVISOR: NONE\nmore'), null)
  assert.equal(parseAdvisorEmission(''), null)
  assert.equal(parseAdvisorEmission('no marker here'), null)
})

test('[advisor-severity] declaresNoEmission 区分"明确回 NONE"与"根本没给信封"', () => {
  // parseAdvisorEmission 对两者都返回 null，所以诊断面需要这个判别器：
  // 前者是契约内的沉默（正常结局），后者才是格式问题。
  assert.equal(declaresNoEmission('ADVISOR: NONE'), true)
  assert.equal(declaresNoEmission('Some text\nADVISOR: NONE\nmore'), true)
  assert.equal(declaresNoEmission('ADVISOR: none'), true)
  assert.equal(declaresNoEmission('Looks fine to me.'), false)
  assert.equal(declaresNoEmission(''), false)
  assert.equal(declaresNoEmission('ADVISOR: nit\nTidy this up'), false)
})

test('[advisor-severity] parses severity + body', () => {
  const e = parseAdvisorEmission('ADVISOR: concern\nThe edge case with empty inputs is unhandled.')
  assert.deepEqual(e, { severity: 'concern', body: 'The edge case with empty inputs is unhandled.' })
})

test('[advisor-severity] accepts nit/blocker and lower/upper case', () => {
  assert.equal(parseAdvisorEmission('ADVISOR: nit\nTidy this').severity, 'nit')
  assert.equal(parseAdvisorEmission('ADVISOR: BLOCKER\nStop').severity, 'blocker')
})

test('[advisor-severity] marker without a body is not actionable', () => {
  assert.equal(parseAdvisorEmission('ADVISOR: concern'), null)
})

test('[advisor-severity] 超长建议正文被硬截断到上限', () => {
  const e = parseAdvisorEmission('ADVISOR: nit\n' + 'x'.repeat(MAX_EMISSION_BODY_CHARS * 2))
  assert.equal(e.body.length, MAX_EMISSION_BODY_CHARS)
  assert.ok(e.body.endsWith('…'))
})

test('[advisor-guard] allows one emission per rolling window even when wording changes', () => {
  let t = 0
  const guard = createEmissionGuard(() => t, 1000)
  assert.equal(guard.gate('a1', 'same advice'), true)
  assert.equal(guard.gate('a1', 'same advice'), false) // duplicate in cooldown
  assert.equal(guard.gate('a1', 'different advice'), false) // wording change does not bypass cooldown
})

test('[advisor-guard] rate-limits a recurring body until the window elapses', () => {
  let t = 0
  const guard = createEmissionGuard(() => t, 1000)
  assert.equal(guard.gate('a2', 'advice'), true)
  t = 500
  assert.equal(guard.gate('a2', 'advice'), false) // same body, within window
  t = 1001
  assert.equal(guard.gate('a2', 'advice'), true) // window elapsed → allowed again
})

test('[advisor-guard] per-agent isolation', () => {
  let t = 0
  const guard = createEmissionGuard(() => t, 1000)
  assert.equal(guard.gate('mainA', 'advice'), true)
  assert.equal(guard.gate('mainB', 'advice'), true) // different agent unaffected
})

test('[advisor-guard] ignore empty bodies', () => {
  const guard = createEmissionGuard(() => 0, 1000)
  assert.equal(guard.gate('a', ''), false)
})

test('[advisor-guard] 超过每会话注入字符预算后停止回注，clear 后重置', () => {
  const guard = createEmissionGuard(() => 0, 0, 10)
  assert.equal(guard.gate('a-budget', '123456'), true)
  assert.equal(guard.gate('a-budget', '12345'), false, '6 + 5 > 10')
  guard.clear('a-budget')
  assert.equal(guard.gate('a-budget', '12345'), true)
})

test('[advisor-run] runReviewCall assembles text from a stream', async () => {
  async function* fakeStream() {
    yield { type: 'text-delta', index: 0, text: 'ADVISOR: concern\n' }
    yield { type: 'text-delta', index: 0, text: 'The timeout is too aggressive.' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const llm = { stream: () => fakeStream() }
  const { text, error } = await runReviewCall(llm, {
    provider: 'deepseek-official',
    model: 'deepseek-v4-flash',
    messages: [],
    system: 'sys',
  })
  assert.equal(text, 'ADVISOR: concern\nThe timeout is too aggressive.')
  assert.equal(error, null)
})

test('[advisor-run] runReviewCall 把失败原因交回来，而不是静默 null', async () => {
  // 真实形态：会话亲和的 provider 拒绝无 sessionId 的请求，返回 400 + 这行文本。
  const llm = {
    stream: () => (async function* () { throw new Error('Request is missing x-opencode-session') })(),
  }
  const { text, error } = await runReviewCall(llm, {
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    messages: [],
  })
  assert.equal(text, null)
  assert.match(error, /x-opencode-session/, '失败原因必须能被回显到诊断面')
})

test('[advisor-run] 增量硬截断且排除插件注入，单条超长消息不突破上限', () => {
  const msgs = [
    { role: 'user', source: { kind: CONTEXT_SOURCE_KIND }, content: [{ type: 'text', text: 'PLUGIN-RULES-MUST-NOT-LEAK' }] },
    { role: 'tool', content: [{ type: 'text', text: 'TOOL-RESULT-MUST-NOT-LEAK' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(20000) + 'END' }] },
  ]
  const result = extractIncrementText(msgs, 0, MAX_INCREMENT_CHARS)
  assert.ok(result.length <= MAX_INCREMENT_CHARS, `实际 ${result.length} > ${MAX_INCREMENT_CHARS}`)
  assert.ok(result.endsWith('END'), '保留最新消息的尾部')
  assert.doesNotMatch(result, /PLUGIN-RULES-MUST-NOT-LEAK|TOOL-RESULT-MUST-NOT-LEAK/)
})

// ── runtime 接线：注册期捕获 llm + disposed 守卫（真实会话里出现过的缺陷） ──────────

/** 造一个够 runtime 抽取增量、回注、并带会话身份的假 main agent。 */
function fakeAgent (id = 'main-1') {
  return {
    id,
    session: {
      id,
      // 会话身份是 provider 路由的依据（OpenCode Go 靠它出 x-opencode-session）。
      header: { id: `session-${id}` },
      deriveMessages: () => ([
        { role: 'user', content: [{ type: 'text', text: 'please review this' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'here is my work' }] },
      ]),
    },
    options: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    injected: [],
    steered: [],
    inject (m) { this.injected.push(m) },
    steer (m) { this.steered.push(m) },
  }
}

/**
 * 假 ctx：`llm` 是 getter，可配置成「第二次访问就抛 inactive context」，
 * 用来证明运行时必须在注册期捕获服务而不是在异步回调里惰性访问。
 */
function fakeCtx (llm, { failAfterFirstAccess = false } = {}) {
  let accesses = 0
  const handlers = new Map()
  return {
    get llm () {
      accesses++
      if (failAfterFirstAccess && accesses > 1) {
        throw new Error('cannot get required service "llm" in inactive context')
      }
      return llm
    },
    on (event, handler) { handlers.set(event, handler); return () => handlers.delete(event) },
    handlers,
    accesses: () => accesses,
  }
}

/** concern/blocker → steer；nit → inject。这里只跑一条得到 concern。 */
function concernLlm (counter) {
  return {
    stream: () => {
      counter.calls++
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'ADVISOR: concern\n' }
        yield { type: 'text-delta', index: 0, text: 'timeout too aggressive' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

async function waitFor (fn, ms = 2000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (fn()) return true
    await new Promise(r => setTimeout(r, 5))
  }
  return fn()
}

test('[advisor-run] llm 在注册期捕获：回调里再访问 ctx.llm 不应发生', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter), { failAfterFirstAccess: true })
  registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent()

  ctx.handlers.get('agent/turn-stopping')({ agent })
  await waitFor(() => agent.steered.length > 0)

  assert.equal(counter.calls, 1, '应完成一次审查调用（惰性访问 ctx.llm 会抛 inactive context 并静默失败）')
  assert.equal(agent.steered.length, 1, 'concern 应经 steer 回注')
  assert.equal(ctx.accesses(), 1, 'ctx.llm 只允许在注册期被访问一次')
})

test('[advisor-run] dispose 之后不再触发审查', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  const handler = ctx.handlers.get('agent/turn-stopping')
  assert.equal(typeof handler, 'function')

  handle.dispose()
  handler({ agent: fakeAgent() })
  await new Promise(r => setTimeout(r, 50))

  assert.equal(counter.calls, 0, 'dispose 后不得再发起审查（避免在已失活 scope 上做副作用）')
})

test('[advisor-run] enabled:false 不注册任何监听器', () => {
  const ctx = fakeCtx(concernLlm({ calls: 0 }))
  const handle = registerAdvisorRuntime(ctx, { enabled: false })
  assert.equal(ctx.handlers.size, 0)
  assert.equal(typeof handle.dispose, 'function')
  // 关掉的 runtime 也必须能被诊断面读到「关」，否则 doctor 会把它显示成未接线。
  assert.equal(handle.status().enabled, false)
})

test('[advisor-run] agent 已销毁后不再发起审查', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-gone')

  ctx.handlers.get('agent/disposed')({ agent })
  ctx.handlers.get('agent/turn-stopping')({ agent })
  await new Promise(r => setTimeout(r, 50))

  assert.equal(counter.calls, 0, 'agent/disposed 之后的 turn 边界不得再调模型')
})

test('[advisor-run] transcript 不可读时为 skip，不是 FAILED 噪声', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-throws')
  // 真实会话在关机竞争里会这样抛：读已销毁 agent 的 transcript。
  agent.session.deriveMessages = () => { throw new Error('cannot get required service "agents" in inactive context') }

  ctx.handlers.get('agent/turn-stopping')({ agent })
  await new Promise(r => setTimeout(r, 50))
  assert.equal(counter.calls, 0, '读不到 transcript 应跳过审查')
})

test('[advisor-run] 回注时 agent 已失活 → 丢弃而非 FAILED（实驱定位的真实缺陷）', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-dead')
  // 会话关闭时 agent.steer 会抛 inactive context；此时建议只能丢弃。
  agent.steer = () => { throw new Error('cannot get required service "agents" in inactive context') }

  const logs = []
  const origError = console.error
  console.error = (...args) => { logs.push(args.join(' ')) }
  try {
    ctx.handlers.get('agent/turn-stopping')({ agent })
    await new Promise(r => setTimeout(r, 80))
  } finally {
    console.error = origError
  }

  assert.equal(counter.calls, 1, '建议已经算出来了（这一步是异步的，无法预知会话会关闭）')
  // 不得报 review FAILED（那会把"送不到"误报成"审查失败"）；应记为丢弃 skip。
  assert.equal(logs.some(l => l.includes('review FAILED')), false, `不应报 FAILED：\n${logs.join('\n')}`)
  assert.equal(logs.some(l => l.includes('no longer accepts messages')), true, `应记为丢弃 skip：\n${logs.join('\n')}`)
})

// ── 会话身份 + 诊断状态（2026-10-15 实机定位的静默失效） ────────────────────────
// 实机现象：advisor「没有动作」。根因是复核请求不带 sessionId，而默认路由的
// provider（opencode-go）要求会话亲和头——端点回 400 `missing x-opencode-session`，
// 运行时只往 stderr 写 trace。这两组测试把「带上身份」和「失败可见」钉住。

test('[advisor-run] 复核请求带主会话 id（会话亲和 provider 的硬要求）', async () => {
  const seen = []
  const llm = {
    stream: (options) => {
      seen.push(options)
      return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })()
    },
  }
  const ctx = fakeCtx(llm)
  registerAdvisorRuntime(ctx, { enabled: true })
  ctx.handlers.get('agent/turn-stopping')({ agent: fakeAgent('main-sid') })

  assert.equal(await waitFor(() => seen.length > 0), true, '应发起一次复核调用')
  assert.equal(seen[0].maxTokens, MAX_ADVISOR_OUTPUT_TOKENS, '审查输出必须有硬 token 上限')
  assert.equal(
    seen[0].sessionId,
    'session-main-sid',
    '缺 sessionId 时 OpenCode Go 会回 400 missing x-opencode-session —— 复核必须带上会话身份',
  )
})

test('[advisor-run] 复核调用失败时记录 failed + 原因 + 路由（诊断面据此回显）', async () => {
  const llm = {
    stream: () => (async function* () { throw new Error('Request is missing x-opencode-session') })(),
  }
  const ctx = fakeCtx(llm)
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  ctx.handlers.get('agent/turn-stopping')({ agent: fakeAgent('main-fail') })

  await waitFor(() => handle.status().outcome !== null)
  const status = handle.status()
  assert.equal(status.outcome, 'failed')
  assert.equal(status.reviews, 1, '真正打到模型的调用才计入 reviews')
  assert.match(status.detail, /x-opencode-session/)
  assert.equal(status.route, 'deepseek-official/deepseek-v4-flash')
  assert.equal(typeof status.lastReviewAt, 'string')
})

test('[advisor-run] 成功回注后状态记为 delivered，且 status 返回副本', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-ok')
  ctx.handlers.get('agent/turn-stopping')({ agent })

  await waitFor(() => agent.steered.length > 0)
  const status = handle.status()
  assert.equal(status.outcome, 'delivered')
  assert.match(status.detail, /concern/)
  status.reviews = 999
  assert.equal(handle.status().reviews, 1, 'status 必须是副本，调用方改不动运行时状态')
})

test('[advisor-run] 明确回 NONE → none（契约内的沉默，与"格式不符"分开记）', async () => {
  const llm = {
    stream: () => (async function* () {
      yield { type: 'text-delta', index: 0, text: 'ADVISOR: NONE' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })(),
  }
  const ctx = fakeCtx(llm)
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-none')
  ctx.handlers.get('agent/turn-stopping')({ agent })

  await waitFor(() => handle.status().outcome !== null)
  const status = handle.status()
  assert.equal(status.outcome, 'none', '13 字的 ADVISOR: NONE 是正常结局，不是格式失败')
  assert.match(status.detail, /NONE/)
  assert.equal(agent.injected.length + agent.steered.length, 0, '沉默不产生任何回注')
})

test('[advisor-run] 回答里没有信封 → no-emission，并把回答样本回显出来', async () => {
  const llm = {
    stream: () => (async function* () {
      yield { type: 'text-delta', index: 0, text: 'Looks fine to me.\nNothing  to\nraise.' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })(),
  }
  const ctx = fakeCtx(llm)
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  ctx.handlers.get('agent/turn-stopping')({ agent: fakeAgent('main-quiet') })

  await waitFor(() => handle.status().outcome !== null)
  const status = handle.status()
  assert.equal(status.outcome, 'no-emission')
  // 样本要单行化（诊断回显是一行），并带上模型真正说了什么。
  assert.match(status.detail, /Looks fine to me\. Nothing to raise\./)
})

test('[advisor-run] 负控制：请求不带 sessionId 时，provider 的 400 会被如实记为 failed', async () => {
  // 这条钉住因果链：把 sessionId 透传删掉，OpenCode Go 会拒（实测文本见下），
  // 而运行时必须把「调用失败 + 原因」记下来，而不是继续静默。
  const seen = []
  const llm = {
    stream: (options) => {
      seen.push(options)
      if (options.sessionId === undefined) {
        return (async function* () { throw new Error('400: Request is missing x-opencode-session') })()
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'ADVISOR: NONE' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const ctx = fakeCtx(llm)
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-no-sid')
  // 先证明带 identity 时不会被拒：
  ctx.handlers.get('agent/turn-stopping')({ agent })
  await waitFor(() => handle.status().outcome !== null)
  assert.equal(seen[0].sessionId, 'session-main-no-sid')
  assert.equal(handle.status().outcome, 'none', '带 sessionId 的调用成功（模型回 NONE → 契约内的沉默）')

  // 再把 identity 抽掉（模拟"忘了透传"），断言失败被如实记录：
  delete agent.session.header
  agent.session.deriveMessages = () => ([
    { role: 'user', content: [{ type: 'text', text: 'second turn please review' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'more work' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'even more work' }] },
  ])
  ctx.handlers.get('agent/turn-stopping')({ agent })
  await waitFor(() => handle.status().outcome === 'failed')
  const status = handle.status()
  assert.equal(status.outcome, 'failed')
  assert.match(status.detail, /x-opencode-session/)
  assert.equal(status.reviews, 2)
})

test('[advisor-run] 结局 dropped：建议算出但 agent 已不再接收', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  const agent = fakeAgent('main-drop')
  agent.steer = () => { throw new Error('cannot get required service "agents" in inactive context') }

  const origError = console.error
  console.error = () => {}
  try {
    ctx.handlers.get('agent/turn-stopping')({ agent })
    await waitFor(() => handle.status().outcome === 'dropped')
  } finally {
    console.error = origError
  }
  assert.equal(handle.status().outcome, 'dropped', '送不到 ≠ 审查失败，诊断面必须区分')
  assert.match(handle.status().detail, /concern/)
})

test('[advisor-run] 结局 guarded：同一建议在冷却窗口内被抑制', async () => {
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  const handle = registerAdvisorRuntime(ctx, { enabled: true })
  const msgs = [
    { role: 'user', content: [{ type: 'text', text: 'first ask' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'first work' }] },
  ]
  const agent = fakeAgent('main-guard')
  agent.session.deriveMessages = () => msgs

  ctx.handlers.get('agent/turn-stopping')({ agent })
  await waitFor(() => handle.status().outcome === 'delivered')

  // 让增量非空（否则第二轮会被记为"没有可审的增量"），但建议正文完全相同。
  msgs.push({ role: 'assistant', content: [{ type: 'text', text: 'second work' }] })
  ctx.handlers.get('agent/turn-stopping')({ agent })
  await waitFor(() => handle.status().outcome === 'guarded')

  assert.equal(handle.status().outcome, 'guarded')
  assert.equal(agent.steered.length, 1, '被节流的那条不得回注')
})

// ── 路由与作用域（2026-10-15 台账 P2-11 / P2-12） ───────────────────────────────

test('[advisor-run] 委派子会话不触发复核：advisor 只跟主会话', async () => {
  // `agent/turn-stopping` 是按 agent 派发的，所以子代理每个回合都会各自触发一次
  // ——不筛就会多花调用，并让「已审查 N 次」把主/子会话混在一起。
  const counter = { calls: 0 }
  const ctx = fakeCtx(concernLlm(counter))
  const handle = registerAdvisorRuntime(ctx, { enabled: true })

  const child = fakeAgent('child-origin')
  child.session.header = { id: 'session-child-origin', origin: 'subagent' }
  const resumedChild = fakeAgent('child-depth')
  resumedChild.session.header = { id: 'session-child-depth', delegationDepth: 1 }

  ctx.handlers.get('agent/turn-stopping')({ agent: child })
  ctx.handlers.get('agent/turn-stopping')({ agent: resumedChild })
  await new Promise(r => setTimeout(r, 60))

  assert.equal(counter.calls, 0, '两种子会话标记都不得触发复核调用')
  assert.equal(handle.status().outcome, null, '也不得污染主会话的状态计数')

  // 主会话照旧（同一条监听器、同一代接线）。
  const main = fakeAgent('main-scope')
  ctx.handlers.get('agent/turn-stopping')({ agent: main })
  assert.equal(await waitFor(() => counter.calls > 0), true, '主会话必须照样被审查')
  assert.equal(counter.calls, 1)
})

test('[advisor-run] advisorModel 只覆盖模型，不夺走 provider', async () => {
  // 旧实现把 provider 硬编码成 deepseek-official：填一个属于别的 provider 的模型
  // 名（本机默认路由是 opencode-go）就会被送到一条根本不认识它的路由上。
  const seen = []
  const llm = {
    stream: (options) => {
      seen.push(options)
      return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })()
    },
  }
  const ctx = fakeCtx(llm)
  const handle = registerAdvisorRuntime(ctx, { enabled: true, model: 'glm-5.3' })
  const agent = fakeAgent('main-route')
  agent.options = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }

  ctx.handlers.get('agent/turn-stopping')({ agent })
  assert.equal(await waitFor(() => seen.length > 0), true)
  assert.equal(seen[0].provider, 'opencode-go', 'provider 继承主会话')
  assert.equal(seen[0].model, 'glm-5.3', '模型被覆盖')
  await waitFor(() => handle.status().outcome !== null)
  assert.equal(handle.status().route, 'opencode-go/glm-5.3', '状态行回显真实路由')
})

test('[advisor-run] 同一 agent 上一轮审查未完成时不叠加新审查调用', async () => {
  let release
  const blocked = new Promise(resolve => { release = resolve })
  let calls = 0
  const llm = {
    stream: () => {
      calls += 1
      return (async function* () {
        await blocked
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const agent = fakeAgent('main-inflight')
  const msgs = [
    { role: 'user', content: [{ type: 'text', text: 'first turn' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'first work' }] },
  ]
  agent.session.deriveMessages = () => msgs
  const ctx = fakeCtx(llm)
  const h = registerAdvisorRuntime(ctx, { enabled: true })
  ctx.handlers.get('agent/turn-stopping')({ agent })
  msgs.push({ role: 'assistant', content: [{ type: 'text', text: 'second work while first review runs' }] })
  ctx.handlers.get('agent/turn-stopping')({ agent })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(calls, 1, 'in-flight 时不得并行再发起一次审查')
  release()
  await waitFor(() => h.status().outcome !== null)
  assert.equal(h.status().reviews, 1)
})
