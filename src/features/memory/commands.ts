/**
 * Human `/memory` command (design-memory §7.2). UI-only output (never enters
 * the model history). Parsing is pure in `command-parse.ts`; every mutation
 * goes through `service.ts` locks/token checks.
 *
 * @module dsh-enhance/features/memory/commands
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import { parseMemoryCommand } from './command-parse.js'
import {
  appendHumanHandoff, approveMemoryCandidate, decideMemoryTopic, editMemoryCanon, forgetMemoryHandoff,
  forgetMemoryStream, forgetMemoryTopic, listMemory, rejectMemoryCandidate, resolveMemoryCandidate,
  showMemoryCandidate, type CandidateShowValue, type MemoryListView, type MemoryOpResult,
} from './service.js'

/** Command name registered on the host human command surface. */
export const MEMORY_COMMAND_NAME = 'memory'

function failureText(result: { code: string; error: string }): string {
  return `[${result.code}] ${result.error}`
}

function renderScope(label: string, view: MemoryListView['profile']): string[] {
  const lines = [`## ${label}（${view.status}）`]
  if (view.canon) {
    lines.push(`Canon revision ${view.canon.revision}（${view.canon.clauses.length} 条）：`)
    for (const clause of view.canon.clauses) {
      lines.push(`- [${clause.id}] (${clause.topics.join(', ')}) ${clause.text}`)
    }
  }
  if (view.topics && view.topics.length > 0) {
    lines.push(`Topic current：`)
    for (const topic of view.topics) {
      const conflict = topic.conflictsWith && topic.conflictsWith.length > 0 ? ' ⚠ 与 Canon 冲突' : ''
      lines.push(`- ${topic.topic}: ${topic.text}${conflict}`)
    }
  }
  if (view.handoffs && view.handoffs.length > 0) {
    lines.push(`Handoffs（默认读取相关 stream）：`)
    for (const handoff of view.handoffs) lines.push(`- [${handoff.id}] stream=${handoff.stream} #{handoff.seq} ${handoff.summary} → ${handoff.next}`)
  }
  if (view.streams && view.streams.length > 0) {
    lines.push(`streams: ${view.streams.map(stream => `${stream.id}(${stream.count})`).join(', ')}`)
  }
  return lines
}

/** Render the read-only `/memory list` view as Chinese UI text. */
export function renderMemoryList(view: MemoryListView): string {
  const lines = ['# 分层记忆（只读）']
  lines.push(`Project：${view.workspaceKey ?? '不可用'}，root=${view.root ?? '无'}，file=${view.memoryFile ?? '无'}`)
  if (view.projectIssue) lines.push(`Project 原因：${view.projectIssue}`)
  if (view.profileIssue) lines.push(`Profile 原因：${view.profileIssue}`)
  lines.push(...renderScope('Profile', view.profile))
  lines.push(...renderScope('Project', view.project))
  lines.push(`待审候选（${view.candidates.length}）：`)
  if (view.candidates.length === 0) lines.push('- 无')
  for (const candidate of view.candidates) {
    lines.push(`- [${candidate.id}] ${candidate.scope}/${candidate.layer} topics=${candidate.topics.join(',')}${candidate.conflict ? ' ⚠冲突' : ''}：${candidate.text}`)
  }
  if (view.streamHandoffs) {
    lines.push(`指定 stream handoffs（${view.streamHandoffs.length}）：`)
    for (const handoff of view.streamHandoffs) lines.push(`- [${handoff.id}] ${handoff.stream} #{handoff.seq} ${handoff.summary} → ${handoff.next}`)
  }
  return lines.join('\n')
}

/** Render `/memory show <id>` with clauses, conflicts and copyable commands. */
export function renderCandidateShow(value: CandidateShowValue): string {
  const lines = [
    `# 记忆候选 ${value.id}`,
    `scope=${value.scope} layer=${value.layer} topics=${value.topics.join(',')}`,
    `文本：${value.text}`,
    `基线 token（审批/裁决必须带上）：${value.expect}`,
    '适用 Canon clauses：',
  ]
  if (value.applicableClauses.length === 0) lines.push('- 无')
  for (const clause of value.applicableClauses) {
    lines.push(`- [${clause.scope}:${clause.id}] (${clause.topics.join(', ')}) ${clause.text}`)
  }
  if (value.conflicts.length === 0) {
    lines.push('当前冲突：无')
    lines.push(`下一步：/memory approve ${value.id} --expect ${value.expect}`)
  } else {
    lines.push('当前冲突：')
    for (const item of value.conflicts) {
      lines.push(`- ${item.scope}@canon-r${item.canonRevision}: ${item.clauseIds.join(', ')}`)
    }
    lines.push(`下一步：/memory resolve ${value.id} keep-canon --expect ${value.expect}`)
    lines.push(`或：/memory resolve ${value.id} overwrite-canon --expect ${value.expect}`)
  }
  lines.push(`拒绝：/memory reject ${value.id}`)
  return lines.join('\n')
}

async function runCommand(ctx: Context, agent: Parameters<typeof listMemory>[1], rawInput: string) {
  const parsed = parseMemoryCommand(rawInput)
  if (!parsed.ok) return { kind: 'error' as const, text: parsed.error }
  const cmd = parsed.command
  const success = (text: string) => ({ kind: 'success' as const, text })
  const error = (result: { code: string; error: string }) => ({ kind: 'error' as const, text: failureText(result) })
  if (cmd.kind === 'list') {
    const result = listMemory(ctx, agent, { ...(cmd.stream ? { stream: cmd.stream } : {}) })
    return result.ok ? success(renderMemoryList(result.value)) : error(result)
  }
  if (cmd.kind === 'show') {
    const result = showMemoryCandidate(ctx, agent, cmd.id)
    return result.ok ? success(renderCandidateShow(result.value)) : error(result)
  }
  if (cmd.kind === 'approve') {
    const result = approveMemoryCandidate(ctx, agent, cmd.id, cmd.expect)
    return result.ok ? success(`已批准 ${result.value.proposalId}（${result.value.outcome}，canon revision ${result.value.canonRevision}）`) : error(result)
  }
  if (cmd.kind === 'reject') {
    const result = rejectMemoryCandidate(ctx, agent, cmd.id)
    return result.ok ? success(`已拒绝候选 ${result.value.proposalId}（retired）`) : error(result)
  }
  if (cmd.kind === 'resolve') {
    const result = resolveMemoryCandidate(ctx, agent, cmd.id, cmd.action, cmd.expect)
    return result.ok ? success(`已裁决 ${result.value.proposalId}（${result.value.outcome}，canon revision ${result.value.canonRevision}）`) : error(result)
  }
  if (cmd.kind === 'decide') {
    const result = decideMemoryTopic(ctx, agent, cmd.target, { topic: cmd.topic, text: cmd.text })
    if (!result.ok) return error(result)
    if (result.value.kind === 'candidate') {
      return success(`命中当前 Canon，未写入 current；已生成候选 ${result.value.id}。请先 /memory show ${result.value.id}，再按 token 运行 /memory resolve。`)
    }
    return success(`已写入 ${cmd.target} 的 Topic current「${result.value.topic}」（${result.value.id}）`)
  }
  if (cmd.kind === 'canon') {
    const input = cmd.op === 'add'
      ? { op: 'add' as const, topics: cmd.topics, text: cmd.text }
      : cmd.op === 'edit'
        ? { op: 'edit' as const, clauseId: cmd.clauseId, ...(cmd.topics ? { topics: cmd.topics } : {}), ...(cmd.text !== undefined ? { text: cmd.text } : {}) }
        : { op: 'remove' as const, clauseId: cmd.clauseId }
    const result = editMemoryCanon(ctx, agent, cmd.target, input)
    if (!result.ok) return error(result)
    const affected = result.value.affectedTopics.length === 0
      ? ''
      : `；本 scope 现有 ${result.value.affectedTopics.length} 个 Topic current 与之冲突（不会自动修改）：${result.value.affectedTopics.map(t => `${t.topic}→[${t.clauseIds.join(',')}]`).join('、')}`
    return success(result.value.changed
      ? `已更新 ${cmd.target} Canon（revision ${result.value.canonRevision}）${affected}`
      : `未改变 ${cmd.target} Canon（revision ${result.value.canonRevision}）${affected}`)
  }
  if (cmd.kind === 'handoff') {
    const result = appendHumanHandoff(ctx, agent, cmd.target, {
      summary: cmd.summary, next: cmd.next,
      ...(cmd.open !== undefined ? { open: cmd.open } : {}),
      ...(cmd.stream !== undefined ? { stream: cmd.stream } : {}),
      ...(cmd.conflictsWith !== undefined ? { conflictsWith: cmd.conflictsWith } : {}),
    })
    return result.ok
      ? success(`已写入 ${cmd.target} Handoff ${result.value.id}（stream=${result.value.stream}，seq=${result.value.seq}，rollout=${result.value.evictedIds.length}）`)
      : error(result)
  }
  if (cmd.kind === 'forget') {
    if (cmd.what === 'topic') {
      const result = forgetMemoryTopic(ctx, agent, cmd.target ?? 'project', cmd.name)
      return result.ok ? success(`已遗忘 ${cmd.target ?? 'project'} Topic「${result.value.topic}」`) : error(result)
    }
    if (cmd.what === 'stream') {
      const result = forgetMemoryStream(ctx, agent, cmd.target ?? 'project', cmd.name)
      return result.ok ? success(`已遗忘 ${cmd.target ?? 'project'} stream「${cmd.name}」的 ${result.value.removed} 条 handoff`) : error(result)
    }
    const result = forgetMemoryHandoff(ctx, agent, cmd.name, { ...(cmd.target ? { target: cmd.target } : {}) })
    return result.ok ? success(`已遗忘 Handoff ${result.value.id}`) : error(result)
  }
  return { kind: 'error' as const, text: 'unsupported command' }
}

/** Register `/memory`; disabled registers nothing. */
export function registerMemoryCommands(ctx: Context, enabled: boolean): () => void {
  if (!enabled) return () => {}
  return ctx.commands.register({
    name: MEMORY_COMMAND_NAME,
    description: '分层记忆：列出/预览候选/按 token 批准或裁决/决定 Topic/编辑 Canon/写入 Handoff/遗忘（只在 UI 回显，不进入模型历史）',
    async handler(invocation) {
      return runCommand(ctx, invocation.agent, String(invocation.rawInput ?? ''))
    },
  })
}
