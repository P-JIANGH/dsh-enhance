/**
 * 人可见指令面（human commands）：把 dsh-enhance 的只读状态做成 `/` 菜单里的条目，
 * 让用户不必经过模型就能确认插件在工作。
 *
 * 为什么需要它：本包的能力面几乎全是「模型可见」的——提示词段、技能、模型工具、
 * 钩子；用户在 UI 里没有任何属于本包的入口（实机上表现为「装了插件但感知不到」）。
 * 上游 `@deepseek-ai/dsh-commands` 的 `ctx.commands.register` 正是补这一层的地方。
 *
 * 契约要点（上游 README / d.ts）：指令由 UI adapter 直接渲染，**不进入模型历史、
 * 不消耗 token**；未声明 `input` 的指令在客户端是 `execute` 派发（回车即执行）；
 * 同一层重名会在注册时失败——所以名字必须先确认无冲突（当前上游占用
 * compact / feedback / goal / plan / export / permission）。
 *
 * @module dsh-enhance/features/commands
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import { collectDoctorReport, renderReport, type DoctorReport } from '../tools/doctor.js'
import { inactiveAdvisorStatus, type AdvisorStatus } from './advisor/runtime.js'
import { readBoulder } from './boulder/store.js'
import { readWriteToken } from './boulder/write-token.js'

/** 本包注册的指令名（不含前导斜杠）。 */
export const COMMAND_NAMES: readonly string[] = ['doctor', 'boulder']

/** 人可见指令面的选项。 */
export interface HumanCommandOptions {
  /** 总开关：false 时一条都不注册（doctor 回显里显示为「指令=关」）。 */
  enabled: boolean
  /** 工作追踪开关：关闭时不注册 `/boulder`——它没有可读的状态。 */
  workTracking: boolean
  /** 分层记忆开关（/doctor 的人类指令清单据此列出 /memory）。 */
  memory?: boolean
  /** `/doctor` 回显用的生效配置（与模型侧 doctor 工具同一份）。 */
  doctorConfig: DoctorReport['config']
  /**
   * advisor 运行时的实时状态读取器：`/doctor` 用它回显最近一次审查的结局与
   * 失败原因（与模型侧 doctor 工具同一来源）。缺席时按「未接线」显示。
   */
  advisorStatus?: () => AdvisorStatus
}

/** 取会话仓库根：优先会话自身 cwd，缺失时退回进程 cwd。 */
function repoBaseOf(agent: { session?: { header?: { cwd?: string } } } | undefined): string {
  return agent?.session?.header?.cwd ?? process.cwd()
}

/**
 * 渲染 boulder 工作追踪状态（只读）。
 *
 * 状态文件路径一并给出，用户才能自己去看 `.dsh-enhance/boulder.json`
 * （该目录被 `.gitignore` 覆盖，不会污染仓库根）。
 *
 * @param repoRoot - 仓库根；状态文件为 `<repoRoot>/.dsh-enhance/boulder.json`。
 * @returns 可直接渲染到 UI 的中文文本。
 */
export function renderBoulderStatus(repoRoot: string): string {
  const { state, file } = readBoulder(repoRoot)
  const holder = readWriteToken(state)
  const works = Object.values(state.works).sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))
  const lines = [
    '# dsh-enhance 工作追踪',
    `状态文件：${file}`,
    `写令牌持有者：${holder ?? '无'}`,
    `进行中的工作：${state.active_work_id ?? '无'}`,
  ]
  if (works.length === 0) {
    lines.push('工作项：无（模型侧可用 boulder_start 开始一项受追踪的工作）')
  } else {
    lines.push(`工作项（${works.length}）：`)
    for (const w of works) {
      const bits = [`[${w.status}]`]
      if (w.goal_id) bits.push(`goal=${w.goal_id}`)
      if (w.verify) bits.push(`verify=${w.verify}`)
      if (w.worktree_path) bits.push(`worktree=${w.worktree_path}`)
      lines.push(`- ${w.id} ${bits.join(' ')} 更新于 ${new Date(w.updated_at ?? 0).toISOString()}`)
    }
  }
  const reports = (state.completion_log ?? []).length
  if (reports > 0) lines.push(`交付报告（completion_log）：${reports} 条`)
  return lines.join('\n')
}

/**
 * 注册人可见指令（`/doctor`、`/boulder`）。
 *
 * 两条都是纯读：`/doctor` 复用模型侧诊断的同一份报告与渲染器，`/boulder` 读
 * `.dsh-enhance/boulder.json`。注册为**全局**（apply 的普通 ctx），任何会话都可用。
 *
 * 预设不在这个面上：0.2.x 的预设是补丁里的一行（`cordis.patch.yml` 的
 * `preset-enhance`），由 bundle 声明，不再需要安装动作。
 *
 * @param ctx - 具备 `commands` 服务的上下文。
 * @param options - 开关与回显配置。
 * @returns 精确的 disposer：注销本次注册的每一条指令。
 */
export function registerHumanCommands(ctx: Context, options: HumanCommandOptions): () => void {
  if (!options.enabled) return () => {}
  const readAdvisor = options.advisorStatus ?? (() => inactiveAdvisorStatus(false))
  const disposers: Array<() => void> = [
    ctx.commands.register({
      name: 'doctor',
      description: '诊断 dsh-enhance 装配状态：插件加载、打包技能、工作准则段落、生效配置与顾问旁审状态（只读，不进入模型历史）',
      async handler(invocation) {
        const report = await collectDoctorReport(ctx, options.doctorConfig, readAdvisor(), invocation.agent)
        const names = options.memory && options.enabled ? [...COMMAND_NAMES, 'memory'] : COMMAND_NAMES
        return { kind: 'success', text: renderReport(report, names) }
      },
    }),
  ]
  if (options.workTracking) {
    disposers.push(ctx.commands.register({
      name: 'boulder',
      description: '显示 dsh-enhance 工作追踪状态：写令牌持有者、进行中的工作与工作项（只读，不进入模型历史）',
      handler(invocation) {
        return { kind: 'success', text: renderBoulderStatus(repoBaseOf(invocation.agent)) }
      },
    }))
  }
  return () => { for (const dispose of disposers) dispose() }
}
