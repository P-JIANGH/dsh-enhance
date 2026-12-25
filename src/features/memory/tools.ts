/**
 * Model-facing layered memory tools (design-memory v4 §13):
 * `dsh_enhance_memory_handoff`, `dsh_enhance_memory_propose`,
 * `dsh_enhance_memory_overview`, `dsh_enhance_memory_read`,
 * `dsh_enhance_memory_list` (pending candidates only). All are top-level-session
 * only; writes go through `service.ts` (lock → load → pure layer → atomic save),
 * reads never auto-inject into the conversation.
 *
 * Every tool declares a complete object-root `output.schema` covering both the
 * success and failure shapes returned by execute.
 *
 * @module dsh-enhance/features/memory/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { JsonSchemaNode, ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import { isDelegatedSession } from '../../shared/session-scope.js'
import { boulderRootOf } from './boulder-ref.js'
import { checkWorkEvidence } from './boulder-ref.js'
import { appendProjectHandoff, listMemory, overviewMemory, proposeMemory, readMemory } from './service.js'

const SCOPE_STATUS = ['available', 'empty', 'unavailable', 'corrupt', 'invalid', 'unknown-schema', 'oversize', 'disabled']

const CONFLICT_ITEM_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    scope: { type: 'string', enum: ['profile', 'project'] },
    canonRevision: { type: 'number' },
    clauseIds: { type: 'array', items: { type: 'string' } },
  },
  required: ['scope', 'canonRevision', 'clauseIds'],
  additionalProperties: false,
}

const STREAM_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: { id: { type: 'string' }, count: { type: 'number' }, latestSeq: { type: 'number' } },
  required: ['id', 'count', 'latestSeq'],
  additionalProperties: false,
}

const NULLABLE_STRING: JsonSchemaNode = { oneOf: [{ type: 'string' }, { type: 'null' }] }
const NULLABLE_NUMBER: JsonSchemaNode = { oneOf: [{ type: 'number' }, { type: 'null' }] }

const OVERVIEW_SCOPE_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: SCOPE_STATUS },
    canonRevision: NULLABLE_NUMBER,
    canonClauseCount: { type: 'number' },
    canonTopics: { type: 'array', items: { type: 'string' } },
    canonTopicsTruncated: { type: 'boolean' },
    topics: { type: 'array', items: { type: 'string' } },
    handoffCount: { type: 'number' },
    handoffStreams: { type: 'array', items: STREAM_SCHEMA },
  },
  required: ['status', 'canonRevision', 'canonClauseCount', 'canonTopics', 'topics', 'handoffCount', 'handoffStreams'],
  additionalProperties: false,
}

const PROJECT_OVERVIEW_SCOPE_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    ...(OVERVIEW_SCOPE_SCHEMA.properties as Record<string, JsonSchemaNode>),
    activeStream: NULLABLE_STRING,
  },
  required: [...(OVERVIEW_SCOPE_SCHEMA.required as string[]), 'activeStream'],
  additionalProperties: false,
}

const READ_ENTRY_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    layer: { type: 'string', enum: ['canon', 'topic', 'handoff'] },
    scope: { type: 'string', enum: ['profile', 'project'] },
    id: { type: 'string' },
    text: { type: 'string' },
    topics: { type: 'array', items: { type: 'string' } },
    topic: { type: 'string' },
    conflictsWith: { type: 'array', items: CONFLICT_ITEM_SCHEMA },
    overridesProfile: { type: 'array', items: { type: 'string' } },
    overriddenByProject: { type: 'array', items: { type: 'string' } },
    canonRevision: { type: 'number' },
    seq: { type: 'number' },
    stream: { type: 'string' },
    summary: { type: 'string' },
    next: { type: 'string' },
    open: { type: 'string' },
  },
  required: ['layer', 'scope', 'id'],
  additionalProperties: false,
}

function toolOutput(properties: Record<string, JsonSchemaNode>, required: string[]): ToolDefinition['output'] {
  return {
    schema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  }
}

function topLevelError(exec: ToolExecution): string | undefined {
  if (!exec.agent) return 'memory tools are only available in a top-level session'
  if (isDelegatedSession(exec.agent.session.header)) return 'memory tools are only available in a top-level session'
  return undefined
}

function handoffTool(ctx: Context): ToolDefinition {
  return {
    name: 'dsh_enhance_memory_handoff',
    description: 'Append a Project Handoff (latest N per stream) to layered memory. Call at task boundaries, after delivery, or when the user asks to hand off; do not summarize every turn. Only top-level sessions; Project only.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'What was done / conclusion; together with next+open must be <= 600 chars.' },
        next: { type: 'string', description: 'Next step.' },
        open: { type: 'string', description: 'Open questions (optional).' },
        stream: { type: 'string', description: 'Stable task-stream slug; default is boulder active_work_id at header.cwd, else main.' },
        conflictsWith: { type: 'array', items: { type: 'string' }, description: 'Optional canon clause ids this handoff knows may conflict.' },
      },
      required: ['summary', 'next'],
      additionalProperties: false,
    },
    output: toolOutput({
      ok: { type: 'boolean' },
      id: { type: 'string' },
      seq: { type: 'number' },
      stream: { type: 'string' },
      evictedIds: { type: 'array', items: { type: 'string' } },
      error: { type: 'string' },
    }, ['ok']),
    async execute(args, exec) {
      const denied = topLevelError(exec)
      if (denied) return { ok: false, error: denied }
      const a = args as { summary?: unknown; next?: unknown; open?: unknown; stream?: unknown; conflictsWith?: unknown }
      if (typeof a.summary !== 'string' || typeof a.next !== 'string') return { ok: false, error: 'summary and next must be strings' }
      if (a.open !== undefined && typeof a.open !== 'string') return { ok: false, error: 'open must be a string' }
      if (a.stream !== undefined && typeof a.stream !== 'string') return { ok: false, error: 'stream must be a string' }
      if (a.conflictsWith !== undefined && (!Array.isArray(a.conflictsWith) || a.conflictsWith.some(id => typeof id !== 'string'))) {
        return { ok: false, error: 'conflictsWith must be an array of strings' }
      }
      const result = appendProjectHandoff(ctx, exec.agent, {
        summary: a.summary,
        next: a.next,
        ...(a.open !== undefined ? { open: a.open } : {}),
        ...(a.stream !== undefined ? { stream: a.stream } : {}),
        ...(a.conflictsWith !== undefined ? { conflictsWith: a.conflictsWith as string[] } : {}),
      })
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, ...result.value }
    },
    presentCall: () => ({ card: 'generic', title: '记录 Project Handoff', kind: 'other' }),
  }
}

function proposeTool(ctx: Context): ToolDefinition {
  return {
    name: 'dsh_enhance_memory_propose',
    description: 'Propose a Topic decision or Canon clause candidate for human review. Model proposals never take effect until a human runs /memory show then approve/resolve. Only top-level sessions; Project scope.',
    parameters: {
      type: 'object',
      properties: {
        layer: { type: 'string', enum: ['topic', 'canon'] },
        topic: { type: 'string', description: 'For layer=topic: single stable topic slug.' },
        topics: { type: 'array', items: { type: 'string' }, description: 'For layer=canon: 1..8 topic slugs covered by the clause.' },
        text: { type: 'string', description: 'Decision text (topic <=240 chars; canon <=2000).' },
        workId: { type: 'string', description: 'Optional boulder work id whose latest delivery verify passed; rejected otherwise.' },
      },
      required: ['layer', 'text'],
      additionalProperties: false,
    },
    output: toolOutput({
      ok: { type: 'boolean' },
      id: { type: 'string' },
      layer: { type: 'string', enum: ['topic', 'canon'] },
      scope: { type: 'string', enum: ['project'] },
      conflict: { type: 'boolean' },
      conflicts: { type: 'array', items: CONFLICT_ITEM_SCHEMA },
      guidance: { type: 'string' },
      error: { type: 'string' },
    }, ['ok']),
    async execute(args, exec) {
      const denied = topLevelError(exec)
      if (denied) return { ok: false, error: denied }
      const a = args as { layer?: unknown; topic?: unknown; topics?: unknown; text?: unknown; workId?: unknown }
      if (a.layer !== 'topic' && a.layer !== 'canon') return { ok: false, error: 'layer must be topic or canon' }
      if (typeof a.text !== 'string') return { ok: false, error: 'text must be a string' }
      if (a.workId !== undefined) {
        if (typeof a.workId !== 'string') return { ok: false, error: 'workId must be a string' }
        const evidence = checkWorkEvidence(boulderRootOf(exec.agent?.session), a.workId)
        if (!evidence.ok) return { ok: false, error: `workId evidence rejected: ${evidence.reason}` }
      }
      if (a.layer === 'topic') {
        if (typeof a.topic !== 'string') return { ok: false, error: 'topic layer requires topic' }
        if (a.topics !== undefined) return { ok: false, error: 'topic layer must not pass topics[]' }
        const result = proposeMemory(ctx, exec.agent, { layer: 'topic', topic: a.topic, text: a.text })
        if (!result.ok) return { ok: false, error: result.error }
        return { ok: true, id: result.value.id, layer: result.value.layer, scope: result.value.scope, conflict: result.value.conflict, conflicts: result.value.conflictItems, guidance: result.value.guidance }
      }
      if (!Array.isArray(a.topics) || a.topics.some(topic => typeof topic !== 'string')) return { ok: false, error: 'canon layer requires topics: string[]' }
      if (a.topic !== undefined) return { ok: false, error: 'canon layer must not pass single topic' }
      const result = proposeMemory(ctx, exec.agent, { layer: 'canon', topics: a.topics as string[], text: a.text })
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, id: result.value.id, layer: result.value.layer, scope: result.value.scope, conflict: result.value.conflict, conflicts: result.value.conflictItems, guidance: result.value.guidance }
    },
    presentCall: () => ({ card: 'generic', title: '提交记忆候选', kind: 'other' }),
  }
}

const CANDIDATE_PREVIEW_MAX_CHARS = 120
const CANDIDATE_PAGE_DEFAULT = 10
const CANDIDATE_PAGE_MAX = 20

const CANDIDATE_SUMMARY_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    layer: { type: 'string', enum: ['topic', 'canon'] },
    scope: { type: 'string', enum: ['profile', 'project'] },
    topics: { type: 'array', items: { type: 'string' } },
    conflict: { type: 'boolean' },
    preview: { type: 'string' },
    status: { type: 'string', enum: ['candidate'] },
  },
  required: ['id', 'layer', 'scope', 'topics', 'conflict', 'preview', 'status'],
  additionalProperties: false,
}

const CANDIDATE_DETAIL_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    layer: { type: 'string', enum: ['topic', 'canon'] },
    scope: { type: 'string', enum: ['profile', 'project'] },
    topics: { type: 'array', items: { type: 'string' } },
    text: { type: 'string' },
    conflict: { type: 'boolean' },
    status: { type: 'string', enum: ['candidate'] },
  },
  required: ['id', 'layer', 'scope', 'topics', 'text', 'conflict', 'status'],
  additionalProperties: false,
}

function candidatePreview(text: string): string {
  const chars = Array.from(text)
  return chars.length <= CANDIDATE_PREVIEW_MAX_CHARS
    ? text
    : chars.slice(0, CANDIDATE_PREVIEW_MAX_CHARS).join('') + '…'
}

function listTool(ctx: Context): ToolDefinition {
  return {
    name: 'dsh_enhance_memory_list',
    description: 'List pending memory candidates only (not effective memory; use dsh_enhance_memory_overview/read for current Canon, Topics and Handoffs). Paged summaries by default; pass candidateId to fetch one pending candidate\'s full text. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        candidateId: { type: 'string', description: 'Optional pending candidate id: return its full text in candidate (and no summary page).' },
        candidateOffset: { type: 'integer', minimum: 0, description: `Zero-based summary page offset (default 0); total is candidateCount.` },
        candidateLimit: { type: 'integer', minimum: 1, maximum: CANDIDATE_PAGE_MAX, description: `Summary page size 1..${CANDIDATE_PAGE_MAX} (default ${CANDIDATE_PAGE_DEFAULT}).` },
      },
      additionalProperties: false,
    },
    output: toolOutput({
      ok: { type: 'boolean' },
      candidateCount: { type: 'number' },
      candidateOffset: { type: 'number' },
      candidateLimit: { type: 'number' },
      candidateNextOffset: { type: 'number' },
      candidateSummaries: { type: 'array', items: CANDIDATE_SUMMARY_SCHEMA },
      candidate: CANDIDATE_DETAIL_SCHEMA,
      error: { type: 'string' },
    }, ['ok']),
    async execute(args, exec) {
      const denied = topLevelError(exec)
      if (denied) return { ok: false, error: denied }
      const a = args as { candidateId?: unknown; candidateOffset?: unknown; candidateLimit?: unknown }
      if (a.candidateId !== undefined && (typeof a.candidateId !== 'string' || a.candidateId.length === 0)) {
        return { ok: false, error: 'candidateId must be a non-empty string' }
      }
      const offset = a.candidateOffset ?? 0
      const limit = a.candidateLimit ?? CANDIDATE_PAGE_DEFAULT
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
        return { ok: false, error: 'candidateOffset must be an integer >= 0' }
      }
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > CANDIDATE_PAGE_MAX) {
        return { ok: false, error: `candidateLimit must be an integer 1..${CANDIDATE_PAGE_MAX}` }
      }
      const result = listMemory(ctx, exec.agent)
      if (!result.ok) return { ok: false, error: result.error }
      const allCandidates = result.value.candidates
      if (a.candidateId !== undefined) {
        const found = allCandidates.find(candidate => candidate.id === a.candidateId)
        if (!found) return { ok: false, error: `pending candidate not found: ${a.candidateId}` }
        return { ok: true, candidateCount: allCandidates.length, candidate: found }
      }
      const page = allCandidates.slice(offset, offset + limit).map(candidate => ({
        id: candidate.id,
        layer: candidate.layer,
        scope: candidate.scope,
        topics: candidate.topics,
        conflict: candidate.conflict,
        preview: candidatePreview(candidate.text),
        status: candidate.status,
      }))
      const next = offset + page.length
      return {
        ok: true,
        candidateCount: allCandidates.length,
        candidateOffset: offset,
        candidateLimit: limit,
        candidateSummaries: page,
        ...(next < allCandidates.length ? { candidateNextOffset: next } : {}),
      }
    },
    presentCall: () => ({ card: 'generic', title: '读取分层记忆', kind: 'other' }),
  }
}

function overviewTool(ctx: Context): ToolDefinition {
  return {
    name: 'dsh_enhance_memory_overview',
    description: 'Read a compact index of layered memory: scope status, Canon revisions/counts/topic names, active topic names, handoff stream names/counts and pending-candidate count. No entry text. Call at task start, after resume/compaction, after changing workspace, or before relying on past decisions; then call dsh_enhance_memory_read for selected content. Read-only.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: toolOutput({
      ok: { type: 'boolean' },
      profileId: NULLABLE_STRING,
      workspaceKey: NULLABLE_STRING,
      root: NULLABLE_STRING,
      profileStatus: { type: 'string', enum: SCOPE_STATUS },
      projectStatus: { type: 'string', enum: SCOPE_STATUS },
      profileIssue: { type: 'string' },
      projectIssue: { type: 'string' },
      profile: OVERVIEW_SCOPE_SCHEMA,
      project: PROJECT_OVERVIEW_SCOPE_SCHEMA,
      candidateCount: { type: 'number' },
      error: { type: 'string' },
    }, ['ok']),
    async execute(_args, exec) {
      const denied = topLevelError(exec)
      if (denied) return { ok: false, error: denied }
      const result = overviewMemory(ctx, exec.agent)
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, ...result.value }
    },
    presentCall: () => ({ card: 'generic', title: '读取分层记忆索引', kind: 'other' }),
  }
}

function readTool(ctx: Context): ToolDefinition {
  return {
    name: 'dsh_enhance_memory_read',
    description: 'Read current effective layered-memory entries on demand by scope/layer/topics/ids and optional handoff stream. Returns only matching current Canon, Topic or Handoff — never candidates, audit history, archive or unrelated entries — in priority order (Canon, Topic, Handoff; Project before Profile). Paged by limit and a 4000-char page budget; follow nextCursor when present. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['profile', 'project', 'all'], description: 'Scope filter; default all.' },
        layer: { type: 'string', enum: ['canon', 'topic', 'handoff', 'all'], description: 'Layer filter; default all. Pending candidates are never returned here (use dsh_enhance_memory_list).' },
        topics: { type: 'array', items: { type: 'string' }, description: 'Optional topic slugs: match Canon clauses or Topic currents covering them; excludes handoffs.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Optional exact Canon/Topic/Handoff ids.' },
        stream: { type: 'string', description: 'Optional handoff stream slug. Without it, reads main plus the active boulder stream. Applies to handoff entries only.' },
        cursor: { type: 'integer', minimum: 0, description: 'Zero-based offset into matched entries; default 0.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum entries per call, 1..20; default 10. Page may stop earlier at the 4000-char budget.' },
      },
      additionalProperties: false,
    },
    output: toolOutput({
      ok: { type: 'boolean' },
      workspaceKey: NULLABLE_STRING,
      root: NULLABLE_STRING,
      profileStatus: { type: 'string', enum: SCOPE_STATUS },
      projectStatus: { type: 'string', enum: SCOPE_STATUS },
      profileIssue: { type: 'string' },
      projectIssue: { type: 'string' },
      cursor: { type: 'number' },
      limit: { type: 'number' },
      matchedCount: { type: 'number' },
      entries: { type: 'array', items: READ_ENTRY_SCHEMA },
      nextCursor: { type: 'number' },
      error: { type: 'string' },
    }, ['ok']),
    async execute(args, exec) {
      const denied = topLevelError(exec)
      if (denied) return { ok: false, error: denied }
      const a = args as {
        scope?: unknown; layer?: unknown; topics?: unknown; ids?: unknown
        stream?: unknown; cursor?: unknown; limit?: unknown
      }
      if (a.scope !== undefined && typeof a.scope !== 'string') return { ok: false, error: 'scope must be a string' }
      if (a.layer !== undefined && typeof a.layer !== 'string') return { ok: false, error: 'layer must be a string' }
      if (a.topics !== undefined && (!Array.isArray(a.topics) || a.topics.some(topic => typeof topic !== 'string'))) {
        return { ok: false, error: 'topics must be an array of strings' }
      }
      if (a.ids !== undefined && (!Array.isArray(a.ids) || a.ids.some(id => typeof id !== 'string'))) {
        return { ok: false, error: 'ids must be an array of strings' }
      }
      if (a.stream !== undefined && typeof a.stream !== 'string') return { ok: false, error: 'stream must be a string' }
      if (a.cursor !== undefined && typeof a.cursor !== 'number') return { ok: false, error: 'cursor must be an integer >= 0' }
      if (a.limit !== undefined && typeof a.limit !== 'number') return { ok: false, error: 'limit must be an integer 1..20' }
      const result = readMemory(ctx, exec.agent, {
        ...(a.scope !== undefined ? { scope: a.scope as 'profile' | 'project' | 'all' } : {}),
        ...(a.layer !== undefined ? { layer: a.layer as 'all' | 'canon' | 'topic' | 'handoff' } : {}),
        ...(a.topics !== undefined ? { topics: a.topics as string[] } : {}),
        ...(a.ids !== undefined ? { ids: a.ids as string[] } : {}),
        ...(a.stream !== undefined ? { stream: a.stream } : {}),
        ...(a.cursor !== undefined ? { cursor: a.cursor } : {}),
        ...(a.limit !== undefined ? { limit: a.limit } : {}),
      })
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, ...result.value }
    },
    presentCall: () => ({ card: 'generic', title: '按需读取分层记忆', kind: 'other' }),
  }
}

/** Register the five memory tools; disabled registers nothing. */
export function registerMemoryTools(ctx: Context, enabled: boolean): () => void {
  if (!enabled) return () => {}
  const disposers = [
    ctx.tools.register(handoffTool(ctx)),
    ctx.tools.register(proposeTool(ctx)),
    ctx.tools.register(overviewTool(ctx)),
    ctx.tools.register(readTool(ctx)),
    ctx.tools.register(listTool(ctx)),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
