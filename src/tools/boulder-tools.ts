/**
 * Model-facing boulder tools (architecture §5.3/§5.5). Reads/writes are thin
 * wrappers over the shared store so the CAS/atomic guarantees hold. Only
 * registered when workTracking is enabled.
 *
 * Goals are deliberately **not** here: they belong to the native `ctx.goals`
 * service (`create_goal` / `get_goal` / `update_goal`, driven by
 * `dsh-goal-round-driver`). Duplicating that API on this tool plane produced two
 * near-identical goal vocabularies over two different stores — see
 * `docs/value-assessment.md` §3.
 *
 * These tools are authored as raw {@link ToolDefinition}s (not `defineTool`) so
 * their `output.schema` can carry the enforced JSON-Schema subset with object
 * roots, `required` arrays, and `oneOf` unions — matching the lossless values
 * `execute` actually returns (the harness rejects tools whose declared schema
 * does not cover the canonical output).
 * @module dsh-enhance/tools/boulder-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { type JsonValue } from '@deepseek-ai/dsh-util-values'
import type { JsonSchemaNode, ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import { isAbsolute, resolve } from 'node:path'
import { readBoulder, mutateBoulderState, upsertWork, type BoulderState } from '../features/boulder/store.js'
import { releaseWriteToken, readWriteToken } from '../features/boulder/write-token.js'
import { assessDelivery, hashFiles } from '../features/delivery-gate/index.js'
import { isContainedRobust } from '../shared/path.js'

/** Output schema for one boulder work record (mirrors {@link BoulderWork}). */
const WORK_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    plan_name: { type: 'string' },
    status: { type: 'string', enum: ['planned', 'active', 'blocked', 'completed'] },
    worktree_path: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    goal_id: { type: 'string' },
    verify: { type: 'string' },
    protected_files: { type: 'array', items: { type: 'string' } },
    protected_hashes: { type: 'object' },
    updated_at: { type: 'integer' },
    session_ids: { type: 'array', items: { type: 'string' } },
    task_sessions: { type: 'array', items: { type: 'string' } },
    session_origins: { type: 'object' },
  },
  required: ['id', 'status', 'updated_at', 'session_ids'],
  additionalProperties: false,
}

/** Compact object-root output helper: `{ok:true}`-style simple results. */
function objectOutput(schema: Record<string, JsonSchemaNode>, required: string[]): ToolDefinition['output'] {
  return {
    schema: {
      type: 'object',
      properties: schema as Record<string, JsonSchemaNode>,
      required,
      additionalProperties: false,
    },
    // Render the canonical result as readable text so the model sees it.
    render: (_args, value) => {
      const lines = typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.entries(value as Record<string, unknown>).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        : [JSON.stringify(value)]
      return [{ type: 'text', text: lines.join('\n') }]
    },
  }
}

/**
 * Resolve the session's boulder store root. Prefers `agent.session.header.cwd`
 * (the session's repo root) so boulder.json is written per-project; falls back
 * to process cwd when no session context is present.
 */
export function repoBaseOf(exec: ToolExecution): string {
  return exec.agent?.session?.header?.cwd ?? process.cwd()
}

/** Validate + normalize a repo-relative protected-file manifest. */
function normalizeProtectedFiles(raw: unknown, base: string): string[] {
  if (!Array.isArray(raw)) throw new Error('protected_files must be an array of repo-relative paths')
  const out: string[] = []
  for (const value of raw) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('protected_files entries must be non-empty strings')
    const normalized = value.replace(/\\/g, '/')
    if (isAbsolute(value) || normalized.split('/').includes('..')) {
      throw new Error(`protected_files must stay inside the session repo: ${value}`)
    }
    if (!isContainedRobust(resolve(base, value), base)) {
      throw new Error(`protected_files resolves outside the session repo: ${value}`)
    }
    if (!out.includes(normalized)) out.push(normalized)
  }
  return out
}

function sameList(a: readonly string[] | undefined, b: readonly string[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i])
}

/** boulder_complete output: ok plus a machine-readable gate state/reason. */
function completeOutput(): ToolDefinition['output'] {
  return objectOutput({
    ok: { type: 'boolean' },
    state: { type: 'string' },
    reason: { type: 'string' },
  }, ['ok', 'state'])
}

/** Session id for write-token scoping (the session header id, or a key fallback). */
function sessionKey(exec: ToolExecution): string {
  return String(exec.agent?.session?.header?.id ?? 'session')
}

/**
 * Register the boulder + goal tools.
 * @param ctx - context with the `tools` registry.
 * @param enabled - whether to register (guards the workTracking switch).
 * @returns the exact disposer.
 */
export function registerBoulderTools(ctx: Context, enabled: boolean): () => void {
  if (!enabled) return () => {}
  const d: Array<() => void> = []

  const start: ToolDefinition = {
    name: 'boulder_start',
    description: '开始或更新一项受追踪的工作（boulder）。记录计划名、状态、一个新会话或已有会话、可选的 goal id、可执行 verify 脚本（交付门卫用它判定是否达标），以及受保护文件清单（交付门卫在交付时比对其 sha256，防止改动证据文件）。',
    parameters: {
      type: 'object',
      properties: {
        work_id: { type: 'string' },
        plan_name: { type: 'string' },
        goal_id: { type: 'string' },
        verify: { type: 'string' },
        protected_files: { type: 'array', items: { type: 'string' } },
      },
      required: ['work_id'],
      additionalProperties: false,
    },
    output: objectOutput({ ok: { type: 'boolean' }, active_work: WORK_SCHEMA }, ['ok', 'active_work']),
    async execute(args, exec) {
      const a = args as {
        work_id: string
        plan_name?: string
        goal_id?: string
        verify?: string
        protected_files?: string[]
      }
      const base = repoBaseOf(exec)
      const session = sessionKey(exec)
      const workId = typeof a.work_id === 'string' ? a.work_id.trim() : ''
      if (!workId) throw new Error('boulder_start: work_id must be a non-empty string')
      if (a.verify !== undefined && (typeof a.verify !== 'string' || !a.verify.trim())) {
        throw new Error('boulder_start: verify must be a non-empty script path')
      }
      // §5.2.2-2: the manifest is mounted here — snapshot its hashes now, so the
      // gate compares against the state the work started from, not against itself.
      const suppliedFiles = a.protected_files !== undefined
        ? normalizeProtectedFiles(a.protected_files, base)
        : undefined
      const before = readBoulder(base).state.works[workId]
      if (suppliedFiles !== undefined && before?.protected_files !== undefined && !sameList(before.protected_files, suppliedFiles)) {
        throw new Error(`boulder_start: protected_files is already bound for work ${workId} and cannot be replaced`)
      }
      let mountedHashes: Record<string, string> | undefined
      if (suppliedFiles !== undefined && suppliedFiles.length > 0 && before?.protected_files === undefined) {
        mountedHashes = await hashFiles(suppliedFiles, base)
        const missing = suppliedFiles.filter(p => typeof mountedHashes?.[p] !== 'string')
        if (missing.length > 0) {
          throw new Error(`boulder_start: protected_files must exist and be readable at mount: ${missing.join(', ')}`)
        }
      }
      const committed = mutateBoulderState(base, (s: BoulderState) => {
        const current = s.works[workId]
        if (a.verify !== undefined && current?.verify !== undefined && a.verify !== current.verify) {
          throw new Error(`boulder_start: verify is already bound for work ${workId} and cannot be replaced`)
        }
        if (suppliedFiles !== undefined && current?.protected_files !== undefined && !sameList(current.protected_files, suppliedFiles)) {
          throw new Error(`boulder_start: protected_files is already bound for work ${workId} and cannot be replaced`)
        }
        const patch = {
          id: workId,
          status: 'active' as const,
          updated_at: Date.now(),
          session_ids: [session],
        } as Parameters<typeof upsertWork>[1]
        if (a.plan_name !== undefined) patch.plan_name = String(a.plan_name)
        if (a.goal_id !== undefined) patch.goal_id = String(a.goal_id)
        if (a.verify !== undefined) patch.verify = a.verify
        if (suppliedFiles !== undefined) {
          patch.protected_files = suppliedFiles
          patch.protected_hashes = current?.protected_files !== undefined
            ? current.protected_hashes
            : mountedHashes
        }
        upsertWork(s, {
          ...patch,
        })
        s.active_work_id = workId
      })
      if (!committed) throw new Error('boulder_start: timed out waiting for the boulder lock')
      const { state } = readBoulder(base)
      return { ok: true, active_work: state.works[workId] as unknown as JsonValue }
    },
  }
  d.push(ctx.tools.register(start))

  const status: ToolDefinition = {
    name: 'boulder_status',
    description: '报告当前 boulder 状态：写令牌持有者与进行中的工作项。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: objectOutput({
      exec_holder: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      active_work_id: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      works: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            status: { type: 'string', enum: ['planned', 'active', 'blocked', 'completed'] },
            updated_at: { type: 'integer' },
          },
          required: ['id', 'status', 'updated_at'],
          additionalProperties: false,
        },
      },
    }, ['exec_holder', 'active_work_id', 'works']),
    async execute(_args, exec) {
      const base = repoBaseOf(exec)
      const { state } = readBoulder(base)
      const holder = readWriteToken(state)
      return {
        exec_holder: holder ?? null,
        active_work_id: state.active_work_id ?? null,
        works: Object.values(state.works).map(w => ({ id: w.id, status: w.status, updated_at: w.updated_at })),
      }
    },
  }
  d.push(ctx.tools.register(status))

  const complete: ToolDefinition = {
    name: 'boulder_complete',
    description: '在 verify 通过且受保护清单未变时结算工作并释放本会话的写令牌；未测量、失败或篡改会拒绝完成。',
    parameters: {
      type: 'object',
      properties: { work_id: { type: 'string' } },
      required: ['work_id'],
      additionalProperties: false,
    },
    output: completeOutput(),
    async execute(args, exec) {
      const a = args as { work_id: string }
      const base = repoBaseOf(exec)
      const session = sessionKey(exec)
      const workId = typeof a.work_id === 'string' ? a.work_id.trim() : ''
      const work = readBoulder(base).state.works[workId]
      if (!workId || !work) return { ok: false, state: 'failed', reason: `unknown work: ${workId || '(empty)'}` }
      const report = await assessDelivery(work, base, { text: 'boulder_complete' })
      if (report.state !== 'passed') {
        mutateBoulderState(base, (s: BoulderState) => {
          s.completion_log = [...(s.completion_log ?? []), {
            work_id: workId,
            at: Date.now(),
            state: report.state,
            phase: 'review',
            claim: 'boulder_complete',
          }]
        })
        return { ok: false, state: report.state, reason: `交付门卫未放行：${report.state}（需 verify 通过且 protected_files 未变）` }
      }
      const committed = mutateBoulderState(base, (s: BoulderState) => {
        if (!s.works[workId]) throw new Error(`boulder_complete: work ${workId} disappeared before settlement`)
        s.completion_log = [...(s.completion_log ?? []), {
          work_id: workId,
          at: Date.now(),
          state: report.state,
          phase: 'review',
          claim: 'boulder_complete',
        }]
        upsertWork(s, { id: workId, status: 'completed', updated_at: Date.now(), session_ids: [session] })
        if (s.active_work_id === workId) delete s.active_work_id
      })
      if (!committed) return { ok: false, state: report.state, reason: 'timed out waiting for the boulder lock' }
      releaseWriteToken(base, session)
      return { ok: true, state: report.state }
    },
  }
  d.push(ctx.tools.register(complete))

  return () => { for (const fn of d) fn() }
}
