/**
 * enhance-mode: the deep-work protocol as a **preset-scoped system-prompt
 * section**.
 *
 * Why a section and not a trigger: the old `ulw` / `ultrawork` mode armed
 * itself from the human’s own words, which made the contract invisible to
 * anyone who did not type the magic word and impossible to disable honestly.
 * The mode is now part of the Enhance agent preset’s composition: the preset
 * mounts this row (`@p-jiangh/dsh-enhance/enhance-mode`), the row registers
 * one static section, and every session created on that preset renders it as
 * part of the system prompt. A session on any other preset never sees it.
 *
 * Single source: `prompts/modes/enhance-mode.md` — the text is exactly what
 * follows the `<enhance-mode>` marker in that file, trimmed. It is mirrored
 * here as a module constant so runtime registration never depends on a
 * filesystem layout that changes after packaging; `tests/enhance-mode.test.mjs`
 * pins the two together, so editing the `.md` without updating this constant
 * goes red.
 *
 * @module dsh-enhance/enhance-mode
 */

import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name for the preset row that mounts the mode. */
export const name = 'dsh-enhance/enhance-mode'

/** The one service this row waits for before it can register its section. */
export const inject = ['systemPrompt']

/** Unique section name; a duplicate registration inside one scope throws. */
export const ENHANCE_MODE_SECTION = 'dsh-enhance/enhance-mode'

/**
 * Render order: the persona layer, after the work-rules section (`order: 0`)
 * and before tool guidance (1000+). Same-order sections tie-break by name.
 */
export const ENHANCE_MODE_ORDER = 1

/** The deep-work entry contract, verbatim from `prompts/modes/enhance-mode.md`. */
export const ENHANCE_MODE_TEXT = `<enhance-mode>

本模式用于非平凡工作：用可验证的交付推进，不以流程表演代替结果。项目自己的 AGENTS.md / README 与更具体约定优先。

## 开工
- 先读与任务直接相关的约定、源码、配置和测试，把已证实事实、假设、待用户裁决的问题分开。关键事实以文件和实际检查为准，不把会话记忆当证据。
- 非平凡任务先写轻量计划：目标、范围（做/不做）、关键步骤、每步验收方式与风险。低风险可逆细节直接推进；事实推翻计划时更新计划并说明。
- 能自行查证的事实先自己查，不把检索工作转嫁给用户。只在不可逆或高影响操作、口径/范围/优先级取舍、仓库无法回答的偏好上提问；一次列出阻塞问题和可行动选项，不猜也不无限追问。
- 小任务直接做。只有边界独立、可自包含交付且收益大于协调/合并成本时才委派；委派简报写清目标、范围与禁止项、验收判据、交付证据和返回格式。互有重叠的写任务串行；并行写任务必须有互不重叠的工作区或独立 worktree。

## 执行与交付
- 小步实施并立即验证；排障先复现，再定位根因，做最小修复并回归。沿用仓库现有模式，不留死代码或调试输出。
- 验证覆盖三层：代码层（类型、单测、契约）、行为层（真实命令或可观察输出满足验收）、业务/口径层（结论与数据来源确实回答用户问题）。能自动化的断言写成可复现的 verify；无法自动化的限制如实标明。
- 交付前用新证据复核，不沿用过期结论或完成口号。没有通过 verify、证据缺失或受保护文件变化时不得声称完成；失败时报告确切错误、影响和下一步。
- 收尾留下简短可复用的交接：当前状态、关键事实、已完成与证据、未完成/已知限制、下一步和复现命令。只记高价值且可核对的信息，不把长日志堆进上下文，也不用文档数量证明工作量。

</enhance-mode>`

/**
 * Register the enhance-mode prompt section in the calling context’s scope.
 *
 * Scoped registration is the whole mechanism: the preset mounts this row
 * inside its own scope, so the section is visible to that preset’s sessions
 * only — it shadows nothing globally and needs no per-session state.
 *
 * @param ctx - context with the `systemPrompt` service.
 * @returns the exact disposer that unregisters the section.
 */
export function registerEnhanceMode(ctx: Context): () => void {
  return ctx.effect(() => ctx.systemPrompt.section({
    name: ENHANCE_MODE_SECTION,
    order: ENHANCE_MODE_ORDER,
    text: ENHANCE_MODE_TEXT,
  }), 'dsh-enhance: enhance-mode section')
}

/**
 * Cordis plugin entry.
 *
 * Loaded as the preset’s `@p-jiangh/dsh-enhance/enhance-mode` row; the
 * loader mounts it inside the preset scope and this registration becomes part
 * of that scope’s system prompt.
 *
 * @param ctx - context with the `systemPrompt` service.
 */
export function apply(ctx: Context): void {
  registerEnhanceMode(ctx)
}
