/**
 * `dsh_enhance_doctor`: a model-facing diagnostic tool that reports the live
 * assembly state of the dsh-enhance bundle — whether the plugin is loaded, which
 * skills the registry currently supplies, which prompt section this bundle
 * contributes, and the effective configuration. Pure reads only; calling it
 * has no side effects.
 * @module dsh-enhance/doctor
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PROVIDER as BUNDLED_PROVIDER } from '../features/skills-provider.js'
import { inactiveAdvisorStatus, type AdvisorStatus } from '../features/advisor/runtime.js'
import { listMemory, type SessionAgent } from '../features/memory/service.js'

/** One skill visible to the session, with its registry labels. */
export interface SkillEntry {
  name: string
  /** Registration label (`bundled`, `user-agents`, …) — NOT an owner signal. */
  source: string
  /** Provider that owns the body; this is the accurate ownership signal. */
  provider: string
}

/** The doctor tool's canonical output value. */
export interface DoctorReport {
  /** Whether the dsh-enhance plugin row is loaded in this process. */
  pluginLoaded: boolean
  /** Skills the registry currently supplies, with their source label. */
  skills: SkillEntry[]
  /** The work-rules section name this bundle contributes. */
  workRulesSection: string
  /** The active plugin configuration. */
  config: {
    workRulesChars: number
    doctorTool: boolean
    guards: boolean
    workTracking: boolean
    worktree: boolean
    commands: boolean
    memory: boolean
  }
  /** Layered memory diagnostics (read-only; counts and fail-closed reasons). */
  memory: {
    enabled: boolean
    profileStatus: string
    projectStatus: string
    profileCanonRevision: number | null
    projectCanonRevision: number | null
    profileTopics: number
    projectTopics: number
    profileHandoffs: number
    projectHandoffs: number
    candidates: number
    conflicts: number
    issues: string[]
  }
  /**
   * Live advisor runtime state (the switch plus the last review's outcome and
   * its failure reason). Carried in the value — not passed alongside the
   * renderer — so it is covered by the tool's output schema and reaches every
   * consumer of the report, including `/doctor`.
   */
  advisor: AdvisorStatus
}

/**
 * Read the live report (pure reads; a failed skill discovery degrades to an
 * empty list instead of failing the whole report).
 * @param ctx - context with the `skills` registry.
 * @param config - the effective configuration, echoed back verbatim.
 * @param advisor - live advisor status; absent means no runtime is wired.
 * @returns the assembled report value.
 */
export async function collectDoctorReport(
  ctx: Context,
  config: DoctorReport['config'],
  advisor: AdvisorStatus = inactiveAdvisorStatus(false),
  agent?: SessionAgent,
): Promise<DoctorReport> {
  let skills: SkillEntry[] = []
  try {
    skills = (await ctx.skills.list({})).map(summary => ({
      name: summary.name,
      source: summary.source,
      provider: summary.provider,
    }))
  } catch {
    // A failed discovery is itself a diagnosis: report the empty list rather
    // than failing the whole call, so the model sees a degraded registry.
  }
  const memory: DoctorReport['memory'] = {
    enabled: Boolean(config.memory),
    profileStatus: 'disabled',
    projectStatus: 'disabled',
    profileCanonRevision: null,
    projectCanonRevision: null,
    profileTopics: 0,
    projectTopics: 0,
    profileHandoffs: 0,
    projectHandoffs: 0,
    candidates: 0,
    conflicts: 0,
    issues: [],
  }
  if (config.memory) {
    const listed = listMemory(ctx, agent)
    if (listed.ok) {
      const view = listed.value
      memory.profileStatus = view.profileStatus
      memory.projectStatus = view.projectStatus
      memory.profileCanonRevision = view.profile.canon?.revision ?? null
      memory.projectCanonRevision = view.project.canon?.revision ?? null
      memory.profileTopics = view.profile.topics?.length ?? 0
      memory.projectTopics = view.project.topics?.length ?? 0
      memory.profileHandoffs = view.profile.handoffs?.length ?? 0
      memory.projectHandoffs = view.project.handoffs?.length ?? 0
      memory.candidates = view.candidates.length
      memory.conflicts = view.candidates.filter(candidate => candidate.conflict).length
      if (view.profileIssue) memory.issues.push(`profile: ${view.profileIssue}`)
      if (view.projectIssue) memory.issues.push(`project: ${view.projectIssue}`)
    } else {
      memory.issues.push(`${listed.code}: ${listed.error}`)
    }
  }
  return {
    pluginLoaded: true,
    skills,
    workRulesSection: 'dsh-enhance/work-rules',
    config,
    advisor,
    memory,
  }
}

/** 顾问审查结局的中文名，用于诊断回显。 导出供单元测试。 */
export function advisorOutcomeLabel(status: AdvisorStatus): string {
  switch (status.outcome) {
    case 'delivered': return '已回注建议'
    case 'dropped': return '建议已丢弃'
    case 'guarded': return '被节流抑制'
    // 契约内的沉默（ADVISOR: NONE）与"回答里没有信封"必须分开念：前者是
    // 正常结局，后者才是格式问题——混成一句会让状态行说谎。
    case 'none': return '无建议（模型判定本轮干净）'
    case 'no-emission': return '未按格式回答'
    case 'skipped': return '已跳过'
    case 'failed': return '调用失败'
    default: return '尚未触发审查'
  }
}

/**
 * 渲染顾问旁审状态一行。诊断的价值在于**失败可见**：结局、路由与失败原因
 * 都回显出来，否则「advisor 没动作」只能靠猜（本包真实发生过：会话亲和的
 * provider 拒绝无 `sessionId` 的复核请求，而运行时只往 stderr 写 trace）。
 * @param status - 该运行时当前状态。
 * @returns 一行中文文本。
 */
export function renderAdvisorStatus(status: AdvisorStatus): string {
  if (!status.enabled) return '顾问旁审：关'
  if (status.outcome === null) return '顾问旁审：开 · 尚未触发审查（每个回合结束时会审查一次）'
  const bits = [`已审查 ${status.reviews} 次`, `最近：${advisorOutcomeLabel(status)}`]
  if (status.route !== null) bits.push(`路由=${status.route}`)
  if (status.detail !== null) bits.push(`说明=${status.detail}`)
  if (status.lastReviewAt !== null) bits.push(`时间=${status.lastReviewAt}`)
  return `顾问旁审：开 · ${bits.join(' · ')}`
}

/** One-line layered-memory diagnostic summary. */
export function renderMemoryStatus(memory: DoctorReport['memory']): string {
  if (!memory.enabled) return '分层记忆：关'
  const canon = (revision: number | null): string => revision === null ? '-' : `r${revision}`
  return `分层记忆：开 · Profile=${memory.profileStatus}(canon ${canon(memory.profileCanonRevision)}, topics ${memory.profileTopics}, handoffs ${memory.profileHandoffs})`
    + ` · Project=${memory.projectStatus}(canon ${canon(memory.projectCanonRevision)}, topics ${memory.projectTopics}, handoffs ${memory.projectHandoffs})`
    + ` · 候选 ${memory.candidates}（冲突 ${memory.conflicts}）`
}

/**
 * Render the report as plain text for the model (中文小节式). 导出供单元测试。
 * @param report - the assembled report.
 * @param humanCommands - command names this bundle registers, without the slash;
 *   empty when the human-command surface is off or the caller has none.
 */
export function renderReport(
  report: DoctorReport,
  humanCommands: readonly string[] = [],
): string {
  const lines = [
    '# dsh-enhance 诊断',
    `插件已加载：${report.pluginLoaded ? '是' : '否'}`,
    `工作准则段落：${report.workRulesSection}`,
    '生效配置：' +
      `doctor 工具=${report.config.doctorTool ? '开' : '关'} ` +
      `工作准则长度=${report.config.workRulesChars} 字 ` +
      `守卫=${report.config.guards ? '开' : '关'} ` +
      `工作追踪=${report.config.workTracking ? '开' : '关'} ` +
      `worktree=${report.config.worktree ? '开' : '关'} ` +
      `人类指令=${report.config.commands ? '开' : '关'} ` +
      `advisor=${report.advisor.enabled ? '开' : '关'} ` +
      `记忆=${report.config.memory ? '开' : '关'}`,
    renderAdvisorStatus(report.advisor),
    renderMemoryStatus(report.memory),
  ]
  if (report.memory.issues.length > 0) {
    lines.push(`记忆账本问题：${report.memory.issues.join('；')}`)
    lines.push('下一步：检查 /memory 与记忆账本文件；坏 JSON/未知 schema/超限会按 scope fail closed，不覆盖原文件。')
  }
  // The human-command surface is the one entry point the user sees without the
  // model, so the diagnosis names it whenever it is live.
  if (report.config.commands && humanCommands.length > 0) {
    lines.push(`人类指令（${humanCommands.length}）：${humanCommands.map(n => `/${n}`).join('、')}（在输入框打 / 可见）`)
  }
  if (report.skills.length === 0) {
    lines.push('技能：无（检查插件装配是否完整）')
  } else {
    // Separate "what this bundle contributes" from "what else is visible": a
    // profile can expose several unrelated providers, and reporting them all as
    // this plugin's skills is exactly the misattribution users notice.
    const ours = report.skills.filter(s => s.provider === BUNDLED_PROVIDER)
    const others = report.skills.filter(s => s.provider !== BUNDLED_PROVIDER)
    lines.push(ours.length > 0
      ? `本插件打包技能（${ours.length}）：${ours.map(s => s.name).join('、')}`
      : '本插件打包技能：无（检查插件装配是否完整）')
    if (others.length > 0) {
      lines.push(`会话内其它来源技能：${others.length} 个（非本插件提供，如需详情见 skill 工具）`)
    }
  }
  const next = suggestNext(report.config, report.advisor)
  if (next.length > 0) {
    lines.push('下一步建议：')
    for (const s of next) lines.push(`- ${s}`)
  }
  return lines.join('\n')
}

/** 可执行下一步建议，由现有 config 开关 + advisor 运行时状态驱动。 导出供单元测试。 */
export function suggestNext(config: DoctorReport['config'], advisor: AdvisorStatus): string[] {
  const out: string[] = []
  if (!config.guards) out.push('守卫已关闭：开启 guards 以启用写保护与交付门。')
  if (!config.workTracking) out.push('工作追踪已关闭：开启后可建 goal/boulder 追踪工作进度。')
  if (!config.worktree) out.push('worktree 已关闭：开启后可为每项工作建立独立工作区。')
  if (!config.commands) out.push('人类指令已关闭：开启后可在输入框打 / 直接调用 /doctor、/boulder。')
  if (config.memory && !config.commands) out.push('分层记忆已开启但人类指令已关闭：/memory 不可用，无法在界面批准/裁决/编辑候选与 Canon；请开启 commands 或关闭 memory。')
  if (!advisor.enabled) out.push('advisor 已关闭：开启后每轮结束有伴随审查建议。')
  // A failed review is the one advisor state that needs action: say what broke,
  // because the runtime itself only traces to stderr.
  if (advisor.enabled && advisor.outcome === 'failed') {
    out.push(`advisor 审查调用失败：${advisor.detail ?? '原因未记录'}（换掉该路由或修好 provider 凭据后重试；成功后再看这一行）`)
  }
  if (out.length === 0) out.push('一切就绪：可用 /doctor 看装配、/boulder 看工作追踪；要常驻深度工作纪律就在新建会话时选「Enhance」预设。')
  return out
}

/** The doctor tool's registration options. */
export interface DoctorToolOptions {
  /** The effective dsh-enhance configuration, reported back verbatim. */
  config: DoctorReport['config']
  /** Whether to register the tool at all (the `doctorTool` switch). */
  enabled: boolean
  /** Command names this bundle registers; empty when the surface is off. */
  humanCommands?: readonly string[]
  /**
   * Live advisor status reader. A function (not a value) because the tool reads
   * it when the model calls it — long after wiring, so the report shows the
   * runtime's *current* state. Absent → reported as off.
   */
  advisorStatus?: () => AdvisorStatus
}

/**
 * Register the doctor tool.
 * @param ctx - context with the `tools` registry.
 * @param options - effective configuration, the registration switch, the live
 *   advisor status reader, and the human-command names.
 * @returns the exact disposer that unregisters the tool.
 */
export function registerDoctorTool(ctx: Context, options: DoctorToolOptions): () => void {
  if (!options.enabled) return () => {}
  const alternates = options.humanCommands ?? []
  const readAdvisor = options.advisorStatus ?? (() => inactiveAdvisorStatus(false))
  const definition: ToolDefinition = {
    name: 'dsh_enhance_doctor',
    description: '诊断 dsh-enhance 增强包的装配状态：插件是否加载、注册的技能、工作准则段落、生效配置与顾问旁审（advisor）运行时状态，并给出可执行的下一步建议。只读；调用它即可确认插件工作正常。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          pluginLoaded: { type: 'boolean' },
          skills: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                source: { type: 'string' },
                provider: { type: 'string' },
              },
              required: ['name', 'source', 'provider'],
              additionalProperties: false,
            },
          },
          workRulesSection: { type: 'string' },
          config: {
            type: 'object',
            properties: {
              workRulesChars: { type: 'number' },
              doctorTool: { type: 'boolean' },
              guards: { type: 'boolean' },
              workTracking: { type: 'boolean' },
              worktree: { type: 'boolean' },
              commands: { type: 'boolean' },
              memory: { type: 'boolean' },
            },
            required: ['workRulesChars', 'doctorTool', 'guards', 'workTracking', 'worktree', 'commands', 'memory'],
            additionalProperties: false,
          },
          advisor: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              reviews: { type: 'number' },
              outcome: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              detail: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              route: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              lastReviewAt: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            },
            required: ['enabled', 'reviews', 'outcome', 'detail', 'route', 'lastReviewAt'],
            additionalProperties: false,
          },
          memory: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              profileStatus: { type: 'string' },
              projectStatus: { type: 'string' },
              profileCanonRevision: { oneOf: [{ type: 'number' }, { type: 'null' }] },
              projectCanonRevision: { oneOf: [{ type: 'number' }, { type: 'null' }] },
              profileTopics: { type: 'number' },
              projectTopics: { type: 'number' },
              profileHandoffs: { type: 'number' },
              projectHandoffs: { type: 'number' },
              candidates: { type: 'number' },
              conflicts: { type: 'number' },
              issues: { type: 'array', items: { type: 'string' } },
            },
            required: ['enabled', 'profileStatus', 'projectStatus', 'profileCanonRevision', 'projectCanonRevision', 'profileTopics', 'projectTopics', 'profileHandoffs', 'projectHandoffs', 'candidates', 'conflicts', 'issues'],
            additionalProperties: false,
          },
        },
        required: ['pluginLoaded', 'skills', 'workRulesSection', 'config', 'advisor', 'memory'],
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: renderReport(value as unknown as DoctorReport, alternates),
      }],
      presentationMeta: (_args, value) => value,
    },
    async execute(_args, exec) {
      return collectDoctorReport(ctx, options.config, readAdvisor(), exec?.agent)
    },
    presentCall: () => ({
      card: 'generic',
      title: '运行 dsh-enhance 诊断',
      kind: 'other',
    }),
  }
  return ctx.tools.register(definition)
}
