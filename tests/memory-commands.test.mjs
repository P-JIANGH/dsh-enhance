import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseMemoryCommand } from '../lib/features/memory/command-parse.js'
import { registerMemoryCommands } from '../lib/features/memory/commands.js'
import { listMemory, proposeMemory } from '../lib/features/memory/service.js'

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'dsh-enhance-memcmd-'))
  const home = join(base, 'home')
  const cwd = join(base, 'work')
  mkdirSync(cwd)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const commands = []
  const wd = { get: (session) => session.header.cwd, host: () => undefined }
  const ctx = {
    profileContext: { name: 'test-profile' },
    get: (name) => name === 'workingDirectory' ? wd : undefined,
    commands: { register(def) { commands.push(def); return () => {} } },
  }
  const dispose = registerMemoryCommands(ctx, true)
  const agent = { session: { header: { id: 'sess-1', cwd } } }
  const run = (rawInput) => commands[0].handler({ rawInput, agent })
  const cleanup = () => {
    dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(base, { recursive: true, force: true })
  }
  return { base, home, cwd, ctx, agent, commands, run, cleanup }
}

test('[memory/commands] pure parser covers every subcommand, quoting and errors', () => {
  assert.deepEqual(parseMemoryCommand(''), { ok: true, command: { kind: 'list' } })
  assert.deepEqual(parseMemoryCommand('list --stream w1'), { ok: true, command: { kind: 'list', stream: 'w1' } })
  assert.deepEqual(parseMemoryCommand('show p-1'), { ok: true, command: { kind: 'show', id: 'p-1' } })
  assert.deepEqual(parseMemoryCommand('approve p-1 --expect v1:0:0'), { ok: true, command: { kind: 'approve', id: 'p-1', expect: 'v1:0:0' } })
  assert.deepEqual(parseMemoryCommand('resolve p-1 overwrite-canon --expect v1:0:0'), { ok: true, command: { kind: 'resolve', id: 'p-1', action: 'overwrite-canon', expect: 'v1:0:0' } })
  assert.deepEqual(parseMemoryCommand('decide reply-style "Reply with conclusion first."'), {
    ok: true, command: { kind: 'decide', target: 'project', topic: 'reply-style', text: 'Reply with conclusion first.' },
  })
  assert.deepEqual(parseMemoryCommand("decide --profile reply-style 'Be concise.'"), {
    ok: true, command: { kind: 'decide', target: 'profile', topic: 'reply-style', text: 'Be concise.' },
  })
  assert.deepEqual(parseMemoryCommand('canon add --topics b,a --text "Use A."'), {
    ok: true, command: { kind: 'canon', target: 'project', op: 'add', topics: ['b', 'a'], text: 'Use A.' },
  })
  assert.deepEqual(parseMemoryCommand('canon edit c-1 --text "New text"'), {
    ok: true, command: { kind: 'canon', target: 'project', op: 'edit', clauseId: 'c-1', text: 'New text' },
  })
  assert.deepEqual(parseMemoryCommand('canon remove c-1 --profile'), {
    ok: true, command: { kind: 'canon', target: 'profile', op: 'remove', clauseId: 'c-1' },
  })
  assert.deepEqual(parseMemoryCommand('handoff --summary "Done." --next "Continue." --open "Q?" --conflicts c-1,c-2'), {
    ok: true, command: { kind: 'handoff', target: 'project', summary: 'Done.', next: 'Continue.', open: 'Q?', conflictsWith: ['c-1', 'c-2'] },
  })
  assert.deepEqual(parseMemoryCommand('handoff --profile --summary s --next n'), {
    ok: true, command: { kind: 'handoff', target: 'profile', summary: 's', next: 'n' },
  })
  assert.deepEqual(parseMemoryCommand('forget handoff h-1'), {
    ok: true, command: { kind: 'forget', what: 'handoff', name: 'h-1' },
  })
  assert.deepEqual(parseMemoryCommand('forget topic style --profile'), {
    ok: true, command: { kind: 'forget', what: 'topic', name: 'style', target: 'profile' },
  })
  assert.deepEqual(parseMemoryCommand('forget stream w1'), {
    ok: true, command: { kind: 'forget', what: 'stream', name: 'w1', target: 'project' },
  })
  for (const bad of [
    'approve p-1', 'resolve p-1 nope --expect x', 'show "unterminated', 'canon add --topics a --text',
    'handoff --profile --stream w1 --summary s --next n', 'wat',
  ]) {
    assert.equal(parseMemoryCommand(bad).ok, false, bad)
  }
})

test('[memory/commands] decide conflict -> show token -> approve rejected -> stale rejected -> overwrite works', async () => {
  const env = setup()
  try {
    let r = await env.run('list')
    assert.equal(r.kind, 'success')
    assert.match(r.text, /# 分层记忆/)
    r = await env.run('decide reply-style "Reply concisely."')
    assert.equal(r.kind, 'success')
    assert.match(r.text, /已写入 project/)
    r = await env.run('list')
    assert.match(r.text, /reply-style: Reply concisely\./)
    r = await env.run('canon add --topics style --text "Use English." --profile')
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /已更新 profile Canon/)

    r = await env.run('decide style "Use Chinese."')
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /已生成候选/)
    const mine = listMemory(env.ctx, env.agent)
    assert.equal(mine.ok, true)
    assert.equal(mine.value.candidates.length, 1)
    const id = mine.value.candidates[0].id

    r = await env.run(`show ${id}`)
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /Use Chinese\./)
    assert.match(r.text, /Use English\./)
    assert.match(r.text, /基线 token.*v1:1:0/)
    assert.match(r.text, new RegExp(`/memory resolve ${id} keep-canon --expect v1:1:0`))
    assert.match(r.text, new RegExp(`/memory resolve ${id} overwrite-canon --expect v1:1:0`))

    r = await env.run(`approve ${id} --expect v1:1:0`)
    assert.equal(r.kind, 'error')
    assert.match(r.text, /CONFLICT/)
    r = await env.run(`resolve ${id} keep-canon --expect v1:0:0`)
    assert.equal(r.kind, 'error')
    assert.match(r.text, /STALE/)
    r = await env.run(`resolve ${id} overwrite-canon --expect v1:1:0`)
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /overwritten/)
    const after = listMemory(env.ctx, env.agent)
    assert.equal(after.ok, true)
    assert.equal(after.value.project.canon.clauses[0].text, 'Use Chinese.')
    assert.equal(after.value.profile.canon.clauses[0].text, 'Use English.')
    assert.equal(after.value.candidates.length, 0)
  } finally { env.cleanup() }
})

test('[memory/commands] handoff/list/forget/reject/canon edit flows', async () => {
  const env = setup()
  try {
    let r = await env.run('handoff --summary "Did X." --next "Do Y." --stream w1')
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /已写入 project Handoff/)
    r = await env.run('list --stream w1')
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /指定 stream handoffs（1）/)
    r = await env.run('forget stream w1')
    assert.equal(r.kind, 'success', r.text)
    r = await env.run('canon add --topics reply --text "Be brief."')
    assert.equal(r.kind, 'success', r.text)
    const idClause = listMemory(env.ctx, env.agent).value.project.canon.clauses[0].id
    r = await env.run(`canon edit ${idClause} --text "Be very brief."`)
    assert.equal(r.kind, 'success', r.text)
    assert.match(r.text, /已更新 project Canon/)
    r = await env.run('decide other "Other."')
    assert.equal(r.kind, 'success', r.text)
    r = await env.run('forget topic other')
    assert.equal(r.kind, 'success', r.text)
    const proposal = proposeMemory(env.ctx, env.agent, { layer: 'topic', topic: 'x', text: 'y' })
    assert.equal(proposal.ok, true)
    r = await env.run(`reject ${proposal.value.id}`)
    assert.equal(r.kind, 'success', r.text)
    assert.equal(listMemory(env.ctx, env.agent).value.candidates.length, 0)
    const nothing = []
    registerMemoryCommands({ commands: { register(def) { nothing.push(def); return () => {} } } }, false)
    assert.equal(nothing.length, 0)
  } finally { env.cleanup() }
})
