// 分层记忆零 token 验收（design-memory v4 pull-first）。
//
// 完全使用临时隔离 home/工作目录与编译后的 lib 模块：不建真实会话、不调 LLM、
// 不读写真实 $DSH_HOME/profile。验证：
//   1. 开启记忆只注册一个静态系统提示指针，不绑定 agent/created、不写模型消息；
//   2. /memory canon add --profile 与 /memory decide 冲突 → 待裁决 candidate；
//   3. overview 是轻量索引（无正文），read 只返回当前有效条目且不含候选；
//   4. list 仅分页候选摘要，candidateId 取全文；/memory show token 与错 token 仍有效；
//   5. resolve overwrite-canon 只改 Project Canon，之后 overview/read 读到最新内容；
//   6. /memory 命令与工具读取都不产生自动注入的模型消息。
//
// 运行：node qa/memory-drive.mjs（先构建 lib：node node_modules/typescript/bin/tsc -p tsconfig.json）

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerMemoryTools } from '../lib/features/memory/tools.js'
import { registerMemoryCommands } from '../lib/features/memory/commands.js'
import {
  MEMORY_POINTER_SECTION, MEMORY_POINTER_TEXT, registerMemoryPointer,
} from '../lib/features/memory/pointer.js'

const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-memory-drive-'))
const home = join(base, 'home')
const cwd = join(base, 'work')
mkdirSync(cwd, { recursive: true })
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home

const defs = new Map()
const sections = []
const registeredEvents = []
const injectedMessages = []
let command
const wd = { get: (session) => session.header.cwd, host: () => undefined }
const ctx = {
  profileContext: { name: 'qa-memory' },
  get: (name) => name === 'workingDirectory' ? wd : undefined,
  tools: { register(def) { defs.set(def.name, def); return () => {} } },
  commands: { register(def) { command = def; return () => {} } },
  systemPrompt: { section(def) { sections.push(def); return () => {} } },
  effect(run) { return run() },
  on(event) { registeredEvents.push(event); return () => {} },
}
const agent = {
  session: { header: { id: 'qa-session', cwd }, deriveMessages: () => [] },
  inbox: { nextStep: [], nextTurn: [] },
  inject(message) { injectedMessages.push(message) },
}
const exec = { agent, signal: { aborted: false } }
const run = (rawInput) => command.handler({ rawInput, agent })

try {
  registerMemoryTools(ctx, true)
  registerMemoryCommands(ctx, true)
  registerMemoryPointer(ctx, true)
  assert.deepEqual([...defs.keys()].sort(), [
    'dsh_enhance_memory_handoff', 'dsh_enhance_memory_list', 'dsh_enhance_memory_overview',
    'dsh_enhance_memory_propose', 'dsh_enhance_memory_read',
  ])
  assert.deepEqual(registeredEvents, [], 'pull model binds no agent lifecycle listener')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, MEMORY_POINTER_SECTION)
  assert.equal(sections[0].text, MEMORY_POINTER_TEXT)
  assert.equal(sections[0].interpolate, false)

  let r = await run('canon add --topics style --text "Use English." --profile')
  assert.equal(r.kind, 'success', r.text)
  r = await run('decide style "Use Chinese."')
  assert.equal(r.kind, 'success', r.text)
  assert.match(r.text, /已生成候选/)
  assert.equal(injectedMessages.length, 0, 'commands never write model messages')

  const overview = defs.get('dsh_enhance_memory_overview')
  const read = defs.get('dsh_enhance_memory_read')
  const list = defs.get('dsh_enhance_memory_list')
  const beforeIndex = await overview.execute({}, exec)
  assert.equal(beforeIndex.ok, true)
  assert.equal(beforeIndex.candidateCount, 1)
  assert.equal(beforeIndex.profile.canonRevision, 1)
  assert.deepEqual(beforeIndex.profile.canonTopics, ['style'])
  assert.equal(beforeIndex.project.canonRevision, null)
  assert.equal(JSON.stringify(beforeIndex).includes('Use English.'), false, 'overview never includes entry text')

  const beforeRead = await read.execute({ layer: 'canon' }, exec)
  assert.equal(beforeRead.ok, true)
  assert.equal(beforeRead.matchedCount, 1)
  assert.equal(beforeRead.entries[0].scope, 'profile')
  assert.equal(beforeRead.entries[0].text, 'Use English.')
  assert.equal(JSON.stringify(beforeRead).includes('Use Chinese.'), false, 'pending candidate is not effective memory')

  const listed = await list.execute({}, exec)
  assert.equal(listed.ok, true)
  assert.equal(listed.candidateCount, 1)
  assert.equal(listed.candidateSummaries.length, 1)
  assert.equal(listed.candidateSummaries[0].preview, 'Use Chinese.')
  assert.equal(listed.profile, undefined, 'list is candidate-only')
  const id = listed.candidateSummaries[0].id
  const detail = await list.execute({ candidateId: id }, exec)
  assert.equal(detail.ok, true)
  assert.equal(detail.candidate.text, 'Use Chinese.')

  r = await run(`show ${id}`)
  assert.equal(r.kind, 'success', r.text)
  const token = /基线 token（审批\/裁决必须带上）：(\S+)/.exec(r.text)?.[1]
  assert.ok(token, `show must print a token:\n${r.text}`)
  assert.match(r.text, /Use English\./)
  assert.match(r.text, /Use Chinese\./)

  r = await run(`approve ${id} --expect v1:0:0`)
  assert.equal(r.kind, 'error')
  assert.match(r.text, /STALE/)
  const still = await list.execute({}, exec)
  assert.equal(still.candidateCount, 1, 'wrong token must not retire or mutate the candidate')
  assert.equal(still.candidateSummaries.length, 1)

  r = await run(`resolve ${id} overwrite-canon --expect ${token}`)
  assert.equal(r.kind, 'success', r.text)
  assert.match(r.text, /overwritten/)

  const afterIndex = await overview.execute({}, exec)
  assert.equal(afterIndex.ok, true)
  assert.equal(afterIndex.candidateCount, 0)
  assert.equal(afterIndex.profile.canonRevision, 1)
  assert.equal(afterIndex.project.canonRevision, 1)
  assert.deepEqual(afterIndex.project.canonTopics, ['style'])
  assert.equal(JSON.stringify(afterIndex).includes('Use Chinese.'), false, 'overview remains text-free')

  const afterRead = await read.execute({ layer: 'canon' }, exec)
  assert.equal(afterRead.ok, true)
  assert.equal(afterRead.matchedCount, 2)
  assert.deepEqual(afterRead.entries.map(entry => entry.scope), ['project', 'profile'])
  assert.deepEqual(afterRead.entries.map(entry => entry.text), ['Use Chinese.', 'Use English.'])
  assert.equal(sections.length, 1, 'memory mutations never update the static pointer')
  assert.equal(injectedMessages.length, 0, 'overview/read/list never push automatic model messages')
  assert.equal((await list.execute({}, exec)).candidateCount, 0)

  console.log('[memory-drive] OK isolated home:', home)
  console.log('[memory-drive] OK static pointer + no auto injection/listeners + five tools')
  console.log('[memory-drive] OK overview/read pull current content; list candidate-only; tokens/UI isolation')
  console.log('[memory-drive] ok=true checks=6')
} catch (error) {
  console.error('[memory-drive] FAIL', error)
  process.exitCode = 1
} finally {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(base, { recursive: true, force: true })
}
