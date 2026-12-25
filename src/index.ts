/**
 * dsh-enhance: an oh-my-zsh-style enhancement bundle for DeepSeek Harness.
 * One installable plugin that contributes packaged skills, a persistent
 * work-rules prompt section, human commands, and a doctor tool. Everything is
 * configurable through the plugin row's `config`.
 *
 * The deep-work protocol is no longer a keyword-triggered injection: it ships
 * as `@p-jiangh/dsh-enhance/enhance-mode`, a system-prompt section row that
 * only the Enhance agent preset mounts (see `cordis.patch.yml`).
 * @module dsh-enhance
 */

import type { Context, Plugin } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-goal'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { registerDoctorTool } from './tools/doctor.js'
import { registerWorkRules } from './hooks/work-rules.js'
import { registerSkillsProvider } from './features/skills-provider.js'
import { registerToolGuards } from './tools/guard-register.js'
import { registerWriteTokenGuard } from './tools/write-token-guard.js'
import { registerBoulderTools } from './tools/boulder-tools.js'
import { registerWorktreeTools } from './tools/worktree-tools.js'
import { registerRulesInjector } from './hooks/rules-injector.js'
import { registerStartWorkHook } from './hooks/start-work.js'
import { registerDeliveryGateHook } from './hooks/delivery-gate.js'
import { registerMemoryPointer } from './features/memory/pointer.js'
import { registerMemoryTools } from './features/memory/tools.js'
import { registerMemoryCommands } from './features/memory/commands.js'
import { registerAdvisorRuntime } from './features/advisor/runtime.js'
import { registerHumanCommands, COMMAND_NAMES } from './features/commands.js'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The Loader committed a `volatile()`-only config change in place instead
     * of re-applying the plugin (`cordis-plugin-loader`'s `Entry._commitVolatile`).
     * Emitted on the owning plugin's own fiber, so only that plugin hears it.
     */
    'loader/volatile-update': (paths: string[][]) => void
  }
}

/** Cordis plugin name. */
export const name = 'dsh-enhance'

/**
 * Services this plugin waits for before activating.
 *
 * `commands` is the registry behind the UI `/` menu and `goals` is the native
 * same-session goal service; both belong to the shipped `dsh-base` bundle like
 * the other five, so requiring them adds no new class of deployment requirement
 * (a bundle-less deployment has no skills or tools either). Without `commands`
 * the human surface cannot exist; without `goals` the delivery gate would lose
 * its completion-claim disambiguator.
 */
export const inject = ['skills', 'systemPrompt', 'tools', 'agents', 'llm', 'commands', 'goals']

/** Default work-rules prose: general working discipline, project-agnostic. */
export const DEFAULT_WORK_RULES = `# 工作准则
1. 先核实再行动：先读仓库约定与相关文件/检查；关键事实以文件、配置和测试为准，不凭会话记忆或猜测。
2. 风险分级求证：能自行查证的不问；可逆低风险改动小步推进并说明假设；不可逆、改口径/范围/权限或高风险操作先征求用户决定。
3. 最小且对称：沿用现有模式与函数，改动聚焦可审查，不留死代码或调试输出。
4. 证据驱动交付：完成后跑相关检查，如实区分已验证、未验证与已知限制；失败给确切错误和下一步，不用口头完成代替证据。
5. 控制上下文与并行：只保留当前决策需要的信息；并行/委派仅在写入边界独立且收益大于协调成本时使用，交接简短且可复现。`

/**
 * Plugin configuration as a profile document writes it: plain values, every
 * field optional. This is the shape a user edits in the profile patch and the
 * shape `dsh_enhance_doctor` echoes back. At runtime the fields marked
 * `volatile()` in {@link Config} reach {@link apply} as accessors instead —
 * see {@link ResolvedConfig}.
 */
export interface Config {
  /** Work-rules prose for the persistent prompt section. Empty text drops the section at render. */
  workRules?: string
  /** Register the model-facing dsh_enhance_doctor diagnostic tool. */
  doctorTool?: boolean
  /**
   * Register the human-command surface (`/doctor`, `/boulder`) into the UI
   * command registry. Results render in the UI only — no model tokens, no
   * session-log payload. Default on.
   */
  commands?: boolean
  /**
   * Master switch for the security/quality guard hooks (write-existing,
   * path-traversal, bash-file-read, output truncator, rules injector) and the
   * delivery gate. Architecture §5.2/§5.3. Default on.
   */
  guards?: boolean
  /**
   * Master switch for work tracking (boulder storage, write token, start-work /
   * delivery-gate hooks). Architecture §5.5. Goals are the native `ctx.goals`
   * service and are unaffected by this switch. Default on.
   */
  workTracking?: boolean
  /**
   * Worktree support (architecture §5.6): worktree_create/list/cleanup tools and
   * the start-work "you are in a worktree" continuation note. Requires
   * workTracking (boulder records own the worktree_path). Default on.
   */
  worktree?: boolean
  /**
   * Advisor companion-review runtime (the 6th agent / advisor mode): spawns a
   * peer-shadow sub-agent per main session that reviews transcript increments
   * and steers/injects suggestions back. Default on.
   */
  advisor?: boolean
  /** Independent model for the advisor sub-agent. Undefined → inherit the main route. */
  advisorModel?: string
  /** Layered memory (design-memory v4 pull-first): static pointer + on-demand overview/read. Default off. */
  memory?: boolean
}

/**
 * Runtime schema for the plugin row.
 *
 * The eight user-facing fields are `volatile()` — seven boolean switches plus the
 * advisor-model text field: the Host's configuration form
 * owns them, renders them on the Plugins page (`plugins.row.config`, keyed by
 * `<package>#<row id>`, see `docs/design-web-settings-card.md`), and writes a
 * change back into this profile's patch, which hot-reloads this entry — so a
 * toggle takes effect without a restart. `workRules` stays a plain document
 * value: it is long prose, not a switch, and is edited in the patch itself.
 */
export const Config = z.object({
  workRules: z.string().default(DEFAULT_WORK_RULES),
  doctorTool: z.boolean().default(true).volatile(),
  commands: z.boolean().default(true).volatile(),
  guards: z.boolean().default(true).volatile(),
  workTracking: z.boolean().default(true).volatile(),
  worktree: z.boolean().default(true).volatile(),
  advisor: z.boolean().default(true).volatile(),
  advisorModel: z.string().volatile(),
  memory: z.boolean().default(false).volatile(),
})

/** One `volatile()` field as schemastery resolves it: an accessor the settings surface updates in place. */
interface VolatileField<T> {
  /** @returns the field's current value. */
  get(): T
}

/**
 * Plugin configuration as the Loader hands it to `apply`: the plain document
 * fields, and an accessor for each `volatile()` field. Upstream
 * `dsh-agent-loop` reads its own volatile `maxParallelToolCalls` the same way.
 */
export interface ResolvedConfig {
  /** @see Config.workRules */
  workRules?: string
  /** @see Config.doctorTool */
  doctorTool?: VolatileField<boolean>
  /** @see Config.commands */
  commands?: VolatileField<boolean>
  /** @see Config.guards */
  guards?: VolatileField<boolean>
  /** @see Config.workTracking */
  workTracking?: VolatileField<boolean>
  /** @see Config.worktree */
  worktree?: VolatileField<boolean>
  /** @see Config.advisor */
  advisor?: VolatileField<boolean>
  /** @see Config.advisorModel */
  advisorModel?: VolatileField<string>
  /** @see Config.memory */
  memory?: VolatileField<boolean>
}

/**
 * Read one configuration field, whichever shape it arrived in.
 * @param field - a plain document value, a `volatile()` accessor, or absent.
 * @returns the field's current plain value.
 */
function fieldValue<T>(field: T | VolatileField<T> | undefined): T | undefined {
  if (field === undefined) return undefined
  if (typeof field === 'object' && field !== null && typeof (field as VolatileField<T>).get === 'function') {
    return (field as VolatileField<T>).get()
  }
  return field as T
}

/** One generation of the feature wiring: re-mounted whenever a `volatile()` field changes. */
const Features: Plugin<ResolvedConfig> = {
  name: 'dsh-enhance/features',
  apply: applyFeatures,
}

/**
 * Apply the dsh-enhance bundle to one context.
 *
 * Every switch here gates a *registration* (tools, commands, hooks, the
 * advisor runtime). The Loader adopts a `volatile()` change without
 * re-applying this plugin: it commits the new value into the field accessors
 * in place and emits `loader/volatile-update` on this plugin's own fiber
 * (`cordis-plugin-loader`'s `Entry._commitVolatile`). Left alone, a toggle
 * would therefore stay inert until the next restart, so the feature wiring
 * lives in a child plugin that is unmounted and re-mounted on that event. A
 * deployment whose loader never emits the event degrades to exactly that: the
 * value is stored and applies at the next start.
 *
 * @param ctx - context with the `skills`, `systemPrompt`, `tools` and `commands` services.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  let mounted = ctx.plugin(Features, config)
  let queue: Promise<void> = Promise.resolve()
  ctx.on('loader/volatile-update', () => {
    queue = queue
      .then(async () => {
        const previous = mounted
        await previous.dispose()
        mounted = ctx.plugin(Features, config)
      })
      .catch((error: unknown) => {
        ctx.logger.warn('dsh-enhance: rebuilding the feature wiring after a settings change failed')
        ctx.logger.warn(error)
      })
  })
}

/**
 * Register the whole feature surface for the configuration as it stands now.
 * @param ctx - the child context owning this generation's registrations.
 * @param config - validated plugin configuration; volatile fields are read here.
 */
function applyFeatures(ctx: Context, config: ResolvedConfig): void {
  const workRules = config.workRules ?? ''
  const doctorTool = fieldValue(config.doctorTool) ?? true
  const commands = fieldValue(config.commands) ?? true
  const guards = fieldValue(config.guards) ?? true
  const workTracking = fieldValue(config.workTracking) ?? true
  const worktree = fieldValue(config.worktree) ?? true
  const advisor = fieldValue(config.advisor) ?? true
  const advisorModel = fieldValue(config.advisorModel)
  const memory = fieldValue(config.memory) ?? false

  registerSkillsProvider(ctx)
  if (workRules) registerWorkRules(ctx, workRules)

  // M3: tool guards (write-read/path-traversal) + rules injector.
  registerToolGuards(ctx, guards)
  registerRulesInjector(ctx, guards)
  // Layered memory is off by default; when on, contribute only a static
  // pointer section. Ledger contents are fetched on demand, never auto-injected.
  registerMemoryPointer(ctx, memory)
  registerMemoryTools(ctx, memory)
  registerMemoryCommands(ctx, memory && commands)

  // M4: boulder tools + start-work hook. Goals are native (`ctx.goals`), so this
  // bundle carries no goal storage and no goal tools of its own.
  registerBoulderTools(ctx, workTracking)
  registerStartWorkHook(ctx, workTracking)
  // §5.5.1: one writer per workspace — enforced at the tool pipeline, not just in
  // the state file. Only fires when an active boulder work has no worktree.
  registerWriteTokenGuard(ctx, workTracking)
  // M3: the delivery gate reads boulder + the native goal, so it rides the same switch.
  registerDeliveryGateHook(ctx, workTracking)

  // M5: worktree tools (depend on boulder linkage).
  registerWorktreeTools(ctx, workTracking && worktree)

  // §advisor: companion-review runtime (the 6th agent / advisor mode). The
  // handle doubles as the diagnostic surface's status source, so `/doctor` and
  // `dsh_enhance_doctor` can report *why* the advisor last did nothing.
  const advisorHandle = registerAdvisorRuntime(ctx, { enabled: advisor, model: advisorModel })

  // The human surface: the only entry point that needs no model turn at all.
  registerHumanCommands(ctx, {
    enabled: commands,
    workTracking,
    memory,
    doctorConfig: {
      workRulesChars: workRules.length,
      doctorTool,
      guards,
      workTracking,
      worktree,
      commands,
      memory,
    },
    advisorStatus: () => advisorHandle.status(),
  })

  registerDoctorTool(ctx, {
    config: {
      workRulesChars: workRules.length,
      doctorTool,
      guards,
      workTracking,
      worktree,
      commands,
      memory,
    },
    enabled: doctorTool,
    humanCommands: memory && commands ? [...COMMAND_NAMES, 'memory'] : COMMAND_NAMES,
    advisorStatus: () => advisorHandle.status(),
  })
}
