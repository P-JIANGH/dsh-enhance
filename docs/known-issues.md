# dsh-enhance 已知问题清单（known issues）

> 建立日期：2026-09-30。来源：一次全仓库静态审查 + `pnpm test`/`pnpm build`/`pnpm typecheck` 实测 + 隔离 `$DSH_HOME` 的真实 LLM 实驱。
> 用法：本文件是**修复台账**。每项标注等级、证据、修复动作与状态。
> 等级定义：
> - **P0** — 阻断验证、或"文档承诺的机制在运行时不成立"（会造成虚假安全感）。
> - **P1** — 文档/契约与实现不一致，会误导使用者或后续开发。
> - **P2** — 未接线的能力、死代码、脆弱测试（不降低正确性，但降低可维护性）。
> - **P3** — 已定稿但未开工的功能（路线图，不在"修 bug"范围）。

## 当前基线

- **2026-12-27 基线（宿主 0.4.0-rc.1：alpha.1 → rc.1 对齐，已验收）**：逐条对照 `0.4.0-alpha.2` / `alpha.3` / `rc.1` 的升级指南后，唯一触及本插件源码的是 alpha.3 的 `llm-type-map-declarations`：`MessageSourceMap` 的合并入口从 `@deepseek-ai/dsh-llm` 根迁到 `@deepseek-ai/dsh-llm/types`，已改 `src/shared/provenance.ts` 并同步 `tests/host-contract.test.mjs` 的钉；Cordis `std:timer` 服务键、`ctx.agentLoop.create()` 移除、client-commands/input-trigger 组合、`ctx.sessionSearch`、`workspace/session-stop` 的 `sessionIds`、forge 子服务、PTC `executionMode` 移除与 compaction 压力/摘要窗口变更，经搜索与 rc.1 typings 的 `typecheck` 确认本插件未使用或不需要改配置。依赖对齐：`@deepseek-ai/dsh-*` → `0.4.0-rc.1`、`cordis ^4.3.0`、`schemastery ~3.21.0`（`pnpm-lock.yaml` 与 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 同步）。门禁：`tsc --noEmit` 0 · `node --test --test-isolation=none` **314/314** · `tsc` build 0 · `check:pack` PASS（98 文件）· **`qa:pack` 21/21** · **`qa:preset` 10/10（真实 0.4.0-rc.1 CLI 宿主，`enhance` 无 `broken`，rows=29）**。桌面端仍为 `0.4.0-alpha.1`，升级到 rc.1 后补桌面真机验收；浏览器半边未在 rc.1 上点开。

- **2026-12-24 修复（宿主 0.4.0-alpha.1：workflow/Ralph 移除导致 Enhance 预设 broken）**：真机 `qa:preset` 抓到的宿主原文为 `workflow-ptc (@deepseek-ai/dsh-workflow-ptc): never started` 与 `tool-workflow (@deepseek-ai/dsh-tool-workflow): never started`。0.4.0-alpha.1 按 `docs/upgrade-guide/v0.3.0-rc.3/workflow-ralph-removal` 移除了 `workflow`/`ralph` 工具、执行引擎与 `workflowEngine` 隔离，且不再发布 `@deepseek-ai/dsh-workflow-ptc`、`@deepseek-ai/dsh-tool-workflow`、`@deepseek-ai/dsh-experimental-ralph-bundle` 的 0.4.x 构建。修复：`scripts/sync-dsh-enhance-preset.mjs` 删除 `workflow-ptc` / `tool-workflow` 两行与 `delegation` 组的 `workflowEngine` 隔离并展平 delegation 子行，重新生成 `cordis.patch.yml`；`tests/presets-pin.test.mjs` 改为断言这些退役行不再出现。依赖对齐 `@deepseek-ai/dsh-*` → `0.4.0-alpha.1`、`cordis ^4.2.2-alpha.3`、`schemastery ~3.20.2-alpha.3`（`pnpm-lock.yaml` 与 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 同步）。其余 0.4.0-alpha.1 升级指南（`agentCarrier` / `parentAgentOptionsForDelegation` 导出移除、Cordis `EventOptions`、关联服务键 `:`、`JobRegistry.detach`、workspace 环境/身份等）经搜索与 alpha typings 的 `typecheck` 确认本插件未使用。门禁：`tsc --noEmit` 0 · `tsc` build 0 · `node --test --test-isolation=none` **253/253** · `check:pack` PASS（73 文件）· **`qa:pack` 21/21** · **`qa:preset` 10/10（真实 0.4.0-alpha.1 桌面宿主，`enhance` 无 `broken`，rows=29）**。未执行 `--accept`：巡检通道仍为 `next`（0.3.0-rc.5），alpha 不自动推进基线。未验证：桌面 GUI 的浏览器半边（Plugins 面板配置卡）未在 alpha 上点开。

- **2026-12-23 评审修复（宿主 0.3.0-rc.4；验证 `node --test --test-isolation=none` 253/253，`tsc --noEmit`/build 0，`node scripts/check-pack-payload.mjs` PASS 73 文件）**：
  1. 完成声明检测改为词边界 + 中英文否定/计划前缀识别（"not done yet"/"incomplete"/"尚未交付"不再误判）；`unmeasured`/`failed`/`tampered` 一律阻塞、不结算、不释放写令牌，仅 `passed` 结算；保护清单缺失未挂载哈希也记 `tampered`。
  2. `boulder_start` 的 `verify`/`protected_files` 绑定一次后不可替换、清单必须是仓库内可读相对路径；`boulder_complete` 复用同一 fail-closed 评估，不能再绕过门卫。门卫按 session 只记最近 turn（去掉无界 Set）。
  3. boulder 写路径改为 O_EXCL 锁文件内读-改-写 + 独立 reaper 锁安全接管陈旧锁（死 pid/超时）；真实双 Node 进程回归证明两个写者串行提交、无丢更新。
  4. 路径守卫按会话根解析相对路径并覆盖 write/edit/apply_patch 的结构化 `file_path`；写令牌仅在会话 cwd 实际位于已登记 worktree 内时豁免；默认 worktree base 改为仓库同级的 `<repo>-worktrees/`，`realPath` 对不存在目标解析最近存在的祖先。
  5. Advisor：单条增量严格截断到 8000 字符（超长单条裁剪尾部区间）、排除插件注入、压缩后游标回退；请求 `maxTokens=512`、正文上限 800 字符、每 agent 单并发、30s 真实滚动窗口、每会话注入总预算 6000 字符。
  6. 提示词：advisor 提示去掉“用工具核查”与“无工具”的矛盾，TS 常量与 `prompts/modes/advisor.md` 逐字单源并由测试锁定；重写 enhance-mode、work-rules、主 persona、reviewer/task persona，按 FDE 经验压缩规则、风险分级提问、任务书六要素、三层证据与简短交接；移除对未打包 docs 的引用。生成物 `cordis.patch.yml` 已同步。
  7. rules-injector 去掉永不失效的发现缓存；`check-pack-payload.mjs` 兼容 npm 12 的对象形态 `pack --json` 输出。文档（architecture/modes/roles/testing-plan/value-assessment/design-memory/README 中英文）同步实际实现边界。

- **2026-12-14 基线（宿主 0.3.0-rc.1：0.2→0.3 跨次升级，已验收）**：`pnpm typecheck` 0 · `pnpm build` 0 · `node --test --test-isolation=none` **231/231**（本轮会话是 full access，之前 3 例"沙箱禁管道"的假红随之消失）· `pnpm check:pack` PASS（73 文件）· **`pnpm qa:pack` 21/21** · **`pnpm qa:preset` 10/10（真实 0.3.0-rc.1 桌面宿主，`enhance` 无 `broken`，rows=31）**。
  上游变更（读 `docs/upgrade-guide` 的 v0.2.2-rc.5 → v0.3.0-alpha.1 各节后逐条对照本插件用到的面）：
  ① `SessionHeader.origin` 扩为 `'subagent' | 'side' | 'rewind'`（`dsh-session` 0.3.0）——`DelegationHeader` 跟着放宽，判定仍只认 `'subagent'`（`side` 是人类开的侧会话、`rewind` 是撤回后接替源会话的子会话，都按普通会话播种规则/巨石上下文）。
  ② `tool-fs.applyPatch` 改为默认跟随 `edit`（upgrade-guide v0.2.3-alpha.2/apply-patch-default-on）：Enhance 本体（`tool-fs` 不写 config）与 `Task` 子组合（`edit: true`）因此多出 `apply_patch`。处理：**接受**新工具，并把它加入 `WRITE_TOOLS`（否则写令牌被绕过）；`Task` 预设描述同步。`Scout/Librarian/Reviewer` 是 `edit: false`，不受影响。
  ③ 交付的 `dsh-headless` 自带 `agentPresets` 注册表（v0.2.3-alpha.2/headless-session-preset）：headless profile 里五条预设行不再 pending。`qa/pack-install-drive.mjs` 的期望按宿主版本分流（≥0.2.3-alpha.2 要求五条**全部激活**，旧宿主保留"正好五条 pending"），两个 QA 驱动的"宿主是 0.2.x"版本门改成 `≥0.2.0` 的语义比较（不是放宽断言：0.3.0 同样满足这两个驱动的前提）。
  ④ 依赖对齐：`@deepseek-ai/dsh-*` → `0.3.0-rc.1`、`cordis ^4.2.0`、`schemastery ~3.20.0`（lockfile 同步）。
  环境注记：DSH 0.2.3-alpha.1 起要求 Node ≥24.22.3，而本机 PATH 上的 node 是 24.13.0（nvm 只有 22.19 / 24.13）；门禁在这版 node 上全绿，宿主自带的 Electron node 是 24.22.3。浏览器半边（Plugins 面板上的配置卡）已由用户在桌面端 0.3.0-rc.1 上确认可正常渲染（6 个布尔开关 + advisor 模型文本框，对应 `Config` 的 7 个 `volatile()` 字段）；这项观察来自用户，不是自动化门禁。

- **2026-12-07 基线（宿主 0.2.2-rc.5：`list_agents` 子路径行让 preset broken，已修）**：`pnpm typecheck` 0 · `pnpm build` 0 · `node --test` **231 例 / 228 通过**（3 例是沙箱禁管道的环境限制——`runVerify`/git-runner 的 `execFile` 管道，正常终端全绿）· `pnpm check:pack` PASS（73 文件）· **`pnpm qa:preset` 10/10（真实 0.2.2-rc.5 宿主，`enhance` 无 `broken`）** · **`pnpm qa:pack` 21/21**。背景：新落地的巡检（`scripts/host-version-watch.mjs` + `docs/host-watch.md`）判定 registry `latest` 已到 `0.2.2-rc.5`，而仓库验收基线停在 `0.2.1-rc.5`。真机探针抓到的破性变更：`@deepseek-ai/dsh-tool-subagent-control@0.2.2` 把 `list_agents` **合并进根插件并删除 `./list-agents` 子路径导出**（0.2.1 的 exports 仍有该子路径），预设里那条 `tool-subagent-list-agents → '@deepseek-ai/dsh-tool-subagent-control/list-agents'` 行 import 不到，报 `…/list-agents: never started`，**一行失败把整条 `enhance` 预设标成 `broken`**（0.2.1 的历史重演）。修复：生成器删掉这条子路径行（根行 `tool-subagent-control` 在 0.2.2+ 自带 `list_agents`；**≤0.2.1 只少一个便利工具，不破预设**，与 `tool-schedule` 的"最老宿主必须存在"约束一致）；`devDependencies` 对齐 `0.2.2-rc.5`（`cordis ^4.1.0`、`schemastery ~3.19.0`，`pnpm-lock.yaml` 同步）。顺带修掉两处沙箱假红：新增 `qa/spawn-capture.mjs`（管道被拒时退回临时文件捕获，否则巡检定时任务在 DSH 会话里永远过不了 `check:pack`/`qa:pack`/`qa:preset`），`preset-mount-drive` 的链接断言改成"包身份可读"而不是 `lstat().isSymbolicLink()`（沙箱把 junction 报成目录）。证据：`.host-watch/evidence/` 的 `preset-mount-drive.md` / `pack-install-drive.md`（gitignored；关键结果已摘录到 `docs/host-watch.md` §4）。基线已推进：`host-baseline.json → verifiedHost=0.2.2-rc.5`（`--accept`）。

- **2026-11-13 基线（宿主 0.2.2-rc.1 破坏性变更修复）**：`pnpm typecheck` 0 · `pnpm build` 0 · `pnpm test` **213/213** · `pnpm check:pack` PASS（73 个文件）· `pnpm qa:pack` **21/21**（零 token）· `pnpm qa:preset` **PASS**（真实桌面宿主 **0.2.2-rc.1**，`enhance` 无 `broken`，`rows=31`）。桌面宿主更新到 0.2.2-rc.1 后 `preset-enhance` 再次"加载失败"、绑定它的会话打不开：`@deepseek-ai/dsh-tool-subagent-control` 在 0.2.2 **删掉了 `./list-agents` 子路径导出**（`registerListAgents()` 并入包自身的 `apply`，0.2.2 的 `standard` 预设也不再声明这个子行），而我们按 0.2.1 的 `standard` 预设声明的 `tool-subagent-list-agents` 行因此 import 不到模块 → 该 entry 永远拿不到 fiber → registry 报 `tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started` → 整条预设 `broken`（`agent-preset/invalid`）。修复：删掉该行（0.2.2 的 `tool-subagent-control` 主行自己也注册 `list_agents`）；**代价**是 ≤0.2.1 宿主上 `list_agents` 工具消失（那里由被删的子路径行提供），属降级、不是 broken。同轮把 `devDependencies` 从 `0.2.0-rc.2` 对齐到宿主实际携带的 **`@deepseek-ai/*@0.2.2-rc.1`（`cordis@4.1.0`）**，`@deepseek-ai/schemastery` 从 `~3.18.4` 升到 `~3.19.0`——0.2.2 的宿主包都依赖 3.19，留着 3.18 会在 pnpm 里并存两份副本，`tsc` 当场报 `TS2742 The inferred type of 'Config' cannot be named without a reference to …schemastery@3.19.0`。宿主 API（事件、服务、Config 字段）本轮无其它破坏性变更：对齐后 `typecheck`/`test`（含 `tests/host-contract.test.mjs` 的事件绑定核对）全绿。证据：`.dsh-enhance/evidence/preset-mount-drive.md`（修复前 RED 与修复后 GREEN 两次真机运行原文）、`.dsh-enhance/evidence/pack-install-drive.md`。

- **2026-10-19 基线（宿主 0.2.1-rc.2 破性变更修复）**：`pnpm typecheck` 0 · `pnpm test` **210/210** · `pnpm qa:pack` 21/21（零 token）· `pnpm qa:preset` 新增（零 token，真实宿主）。桌面宿主在 2026-10-17 更新到 **0.2.1-rc.2** 后，`preset-enhance` 显示"加载失败"、绑定该预设的会话打不开：`@deepseek-ai/dsh-tool-subagent@0.2.1-rc.2` 删除了 `persona` 与 `toolFilter` 两个 config 字段，四个 `dsh-enhance-subagent-*` 行随即抛 `tool-subagent: persona is no longer supported; configure persona and tool plugins in an Agent Preset and select it with agentPreset (spawn only)`；registry 只要有一行 failed 就把整条预设标 `broken`（选择器报加载失败），`retain()` 抛 `agent-preset/invalid`（会话打不开）。修复：四条角色组合各生成一条真实子预设（`dsh-enhance-{scout,librarian,reviewer,task}`，order 11–14），人格 + `agent-instructions` + `time-context` + 角色工具面 + 压缩组；工具行改用 `agentPreset` 选择，旧 `toolFilter` 的 allow 列表由工具配置在 **0.2.1 宿主机上**精确复现（read-only 角色 `tool-fs{write:false,edit:false,readImage:false}`；librarian 加 `tool-web{search,fetch:false}`；task 加 write/edit 与 `tool-todo`）——**0.2.0 宿主上这套映射不生效**：`dsh-tool-fs@0.2.0-rc.2` 的 Config 没有 `read`/`readImage`/`write`/`edit`（无条件注册全部 fs 工具），`dsh-tool-subagent@0.2.0-rc.2` 的 Config 没有 `agentPreset`；schemastery 放行并保留未知键，所以那四条工具会退化成"继承父预设的完整工具面"，**不会让预设 broken**（已在 nut 复核里以源码 + 真机 0.2.1 行为交叉验证；0.2.0 真机本机不存在，属源码级分析）。同时按 0.2.1 的 `standard` 预设补齐 `time-context` / `command-goal` / `present`，删除 persona 的 `{{cwd}}` suffix 与已消失的 `backgroundMode`，并同步 0.2.1 的 plan-mode 段文本；`tool-schedule` 刻意不声明（**没有 `@deepseek-ai/dsh-tool-schedule@0.2.0-rc.2` 构建**，声明了在 0.2.0 宿主上会让该行 import 失败 → 整条预设 broken）。**代价**：宿主把每一条注册的预设都列进名册（无隐藏字段），所以 Scout/Librarian/Reviewer/Task 会与 Enhance 一起出现在选择器里，且各可单独选中——这推翻了 2026-10-09"只保留 Enhance 一个预设"的形态，但那是 0.2.0 机制下的选择。证据：`.dsh-enhance/evidence/preset-021-fix.md`（RED/GREEN 原文）、`.dsh-enhance/evidence/preset-mount-drive.md`。**未变**：插件行 id、工具名、命令、段落名、Config 字段、设置面 key 全部照旧；`devDependencies` 仍钉 `0.2.0-rc.2`（本轮修复不依赖类型变化，typecheck 在两个版本上均通过）。

- **2026-10-15 基线（本轮收尾）**：`pnpm typecheck` 0 · `pnpm build` 0 · `pnpm test` **209/209** · `pnpm check:pack` PASS（73 个文件）· **`pnpm qa:pack` 21/21**（零 token，P2-10 修好后这条入口本身可用，不再需要绕道 `node qa/pack-install-drive.mjs`）。本机三个 profile（`desktop`/`dsh-enhance`/`web`）的安装名从旧名改为真名 `@p-jiangh/dsh-enhance`（P0-15，GUI 已复核）。同轮把 P2-11（advisor 也审委派子会话）与 P2-12（`advisorModel` 夺走 provider）一并修掉。

- **2026-10-10 包名改为 `@p-jiangh/dsh-enhance`（原 `@dsh-enhance/dsh-enhance`）**：GitHub Packages 的文档规则是"scope 对应**仓库所有者**"（*"a package named `@my-org/test`"* 发布会落到仓库 `my-org/test`）且 scope 必须全小写；本仓库是 `P-JIANGH/dsh-enhance`，所以用户名 scope `@p-jiangh` 天然匹配 —— 于是**既不需要建组织，也不需要 PAT**：用 Actions 自带的 `GITHUB_TOKEN`（`packages: write`）发布，见 `.github/workflows/publish-github-packages.yml`（手动触发，且**断言当前提交就是 `v<version>` tag**）。**未变**的东西同样重要：插件行 id `dsh-enhance`、段落名 `dsh-enhance/work-rules` 与 `dsh-enhance/enhance-mode`、工具名、配置命名空间（`ctx.configForms.get('dsh-enhance')`）与设置页认领 key（`<包名>#<行 id>`）里的**行 id**——所以用户按 id 写的补丁覆盖不受影响；但 **key 里的包名会随安装名变化**，这就是 P0-15。**本文件的历史条目保留旧名原样**（历史只标注不重写，与本文件对旧品牌 `oh-my-dsh` 的处理一致）。

- **2026-10-09 发布后 L3 真机验收**：对象是 **Release 附件本身**（sha256 `7D20FE1B…`，与本地 `npm pack` 逐字节一致）。headless 组合（`qa-gh4`）真实会话 exit 0：doctor 报插件已加载 + **打包技能（3）** + work-rules 段 + 开关全开，advisor 运行时真跑了一次审查；预设作用域（`qa-l3p` + 探针）exit 0：名册只有 `preset=enhance default=true broken=-`、全部行 `=true`，真实会话 `session-443bec83` 的 system prompt 含**完整 26 行 `<enhance-mode>`**、persona 前缀在、`{{cwd}}` 已替换、全日志无 ultrawork/ulw。原始证据：`.dsh-enhance/evidence/l3-acceptance-published-artifact.md`、`.dsh-enhance/evidence/pack-install-drive.md` 与 `dsh-enhance-drive-llm-*.md`。

- **2026-10-09 发布收尾轮基线**：`pnpm typecheck` 0 · `pnpm build` 0 · `pnpm test` **185/185** · `pnpm qa:pack` **21/21**（零 token 打包安装验收）· `pnpm check:pack` PASS（73 个文件，必需项齐备、无陈旧产物）· `git status` 干净。本轮的关键动作是**把 devDeps 从 `0.1.2-alpha.4` 对齐到宿主实际携带的 `@deepseek-ai/*@0.2.0-rc.2`（`cordis@4.0.4`）**——对齐后 `tsc` 当场报出两个真缺陷（P0-10），并连带修掉署名（P0-11）、打包边界（P0-12）与 QA 启动器（P0-13）；新增两道门：`pnpm qa:pack` 与 `tests/host-contract.test.mjs`。

- **2026-10-09 基线（模式段改造）**：`pnpm typecheck` 0 · `pnpm build` 0 · `pnpm test` **176/176** · `git status` 干净。深度工作模式从"关键词触发展开的注入"改为 **Enhance 预设作用域内的常驻系统提示词段**（`@dsh-enhance/dsh-enhance/enhance-mode`）；`skill-trigger` / `ulwTrigger` / `orient` 开场钩子 / 目录式预设投递链（`install-presets`、`/presets`、`postinstall`）一并退役。预设改为 bundle 补丁里的行：`cordis.patch.yml`（插件行 + `preset-enhance`）；同日稍后按用户要求只保留 Enhance 一个预设，`presets/roles.patch.yml`（五个角色预设）已删除——现在只剩 `cordis.patch.yml` 的一条 `preset-enhance`。
- **2026-09-30 复验**：`pnpm typecheck` 0 · `pnpm build` 0 · `pnpm test` 194/194。
- **真机预设验证（2026-10-09）**：官方 `dsh-headless` 一次性 runner **不消费 agent 预设**（源码原话 "which the one-shot runner does not compose"；`agents.create` 不带 preset），所以"用 headless CLI 断言预设会话的系统提示词"这条路径在本版本上不成立——不是预设行的问题。改用一次性探针（`.dsh-enhance/preset-probe`，gitignored）复刻 Web/桌面 surface 的绑定（`agentPresets.resolve` + `setup` 里 `agentPresets.mount`）：六个预设全部 `broken=-`（当时含 5 个角色预设；2026-10-09 用户要求只留 Enhance，故已删除）、`enhance` 为默认，真实会话 `session-454ff36e` 的 system-prompt 含完整 `<enhance-mode>`（26 行）与 persona prefix，且全日志无 `ultrawork`；对照组（headless qa 会话 `session-9dc3f130`，无预设）不含该段。**探针同时抓出两个真实缺陷**（见 P1-14「真机抓出的预设行缺陷」）。
- 实驱：`--dump` PASS；`--llm` PASS；`worktracking-drive` PASS；`delivery-gate-drive` PASS。
- **运行时矩阵（2026-09-30）**：以上实驱同时在 **nvm dsh 0.1.0-rc.6** 与 **桌面版 dsh 0.2.0-rc.2**（隔离 `$DSH_HOME` + `qa` profile）上通过。**注意（2026-10-09 起）**：预设行需要 **dsh ≥ 0.2.0** 的行式注册表；0.1.0-rc.6 上 `preset-enhance` 会成为 inactive entry（见 P1-14）。
- **人可见面（2026-09-30，P1-11）**：新增 `/doctor`、`/boulder` 人类指令；`/presets` 于 2026-10-09 退役（预设随 bundle 声明）。
- **旧名清零（2026-09-30，P1-12）**：仓库内 `oh-my-dsh` 只剩历史记录；环境侧 `~/.dsh/profiles/web` 已改 scoped 名，旧 profile `omd` 已迁移为 `dsh-enhance` 后删除（配置备份 `~/.dsh/profile-backups/`）。
- **按评估做减法（2026-09-30，P1-13）**：goal 存储/工具与 todo-continuation 已退役，`rules-injector` 不再读 `AGENTS.md`；`AGENTS.md` 新增「Non-goals（刻意不做）」一节。
- **预设可感知（2026-10-08，2026-10-09 重新落地）**：主预设对外命名 **Enhance**（id `enhance`，保留编排）并常驻 enhance-mode 段；投递方式改为 bundle 补丁里的 `preset-enhance` 行（原先的 `/presets install`、`postinstall`、`src/features/presets/install.ts` 均已退役）。
- **设置面可管理（2026-10-08，原 P3「Web 设置卡片」）**：7 个用户可见字段标 `volatile()` → 宿主 `SettingsForms` 以 `ns: dsh-enhance` 服务该条目；浏览器半侧 `client/client.js` 注册到内置「插件」面板的 `plugins.row.config`（key `@dsh-enhance/dsh-enhance#dsh-enhance`）。**写→读往返已在真机（桌面宿主 CLI + 隔离 home）四条全过**：describe ✓ / update ✓ / user 层 + revision 前进 ✓ / 二次启动仍生效 ✓ / 过期 revision 被拒 ✓。因 volatile 改动不重挂，功能接线改为收到 `loader/volatile-update` 时先卸后挂。见 [docs/design-web-settings-card.md](design-web-settings-card.md) §8–§10。
- **设置面真机往返（2026-10-08，桌面端 GUI，双向）**：重启后端侧 occupant 确认（`plugins.row.config` key `@dsh-enhance/dsh-enhance#dsh-enhance`，active）；用户在「插件」面板对 worktree 开关做了一次往返，三条独立信号一致 —— ① 桌面 profile 的 `cordis.patch.yml` 新增/整行删除那行 id 定向覆盖；② `dsh_enhance_doctor` 回显 `worktree` 关→开（其余不变，`工作准则 286 字` 说明 `workRules` 默认未被最小增量清掉）；③ 工具注册表里 `worktree_*` 消失→回来。**全程不需重启**。记录见 [docs/design-web-settings-card.md](design-web-settings-card.md) §10.5。
- **~~`ulw` 触发的读入面~~（2026-10-08，P1；2026-10-09 随机制退役关闭）**：`skill-trigger` 原先把 `agent/pre-step` 第一步的**全部** `messages` 当"用户提示词"扫 —— 真机会话日志显示这一步里除用户输入还有 `agent-instructions`（本仓库 AGENTS.md 里就写着 `ulw`）、`skill-catalog`、`runtime-context`、别的 agent 的消息，任何一个含触发词都会把会话静默推进深度工作模式。曾改为只读 `source.kind === 'user'` 并加回归钉；**现整套机制已删除**，读入面不复存在。
- **~~注入消息的来源署名~~（2026-10-08；2026-10-09 随注入退役）**：v4 会话格式拒绝 `kind:'plugin'`，要求 producer-owned kind（`plugin:<名字>`）。该约束随 `src/shared/provenance.ts` 与两处注入一起退役——现在本插件不再向会话注入用户角色消息。**（2026-10-09 更正：后半句是错的。** 同一次退役只删了触发机制与那两处调用，start-work / rules-injector / delivery-gate / advisor 四处**仍在**向会话注入用户角色消息，且全部盖着 `kind: 'user'`。`src/shared/provenance.ts` 已因署名需要恢复，见 **P0-11**。**）**
- **~~开场引导钩子在 0.2.0 上从未生效~~（2026-10-08，P1；2026-10-09 已按减法退役）**：`agent/session-start` 事件在桌面 0.2.0-rc.2 中不存在，桌面端从未注入过开场引导。**处置：退役该钩子**（而不是改绑 `agent/created`）：入口发现由预设菜单与 `/doctor` 承担，不需要再来一条开场消息。

---

## P0 — 阻断验证 / 机制不成立 —— 全部已修复

### ✅ P0-1 QA 驱动的同步标记已失效（doctor 中文化后）
- 证据：`SYNC_MARKERS` 含 `pluginLoaded: true`，但 doctor 已中文化为"插件已加载：是"，该标记永不命中。
- 修复：拆成「实质标记」（`插件已加载：是` / `pluginLoaded: true` / `dsh-enhance/work-rules`）+ 软标记；判定要求至少命中一条实质标记。

### ✅ P0-2 QA 驱动无法定位 dsh（`spawnSync dsh.cmd EINVAL`）
- 证据：只走 `where.exe dsh.cmd`；本机 dsh 不在 PATH → 回退裸 `dsh.cmd` → `EINVAL`。
- 修复：抽出 `qa/dsh-launch.mjs`，加 PATH 目录扫描 / nvm（`NVM_HOME`、`NVM_SYMLINK`、PATH 中的 nvm 根）/ node 同级全局 三级回退；定位失败提示 `DSH_BIN`。

### ✅ P0-3 隔离 QA profile 缺 headless app（"`--llm` 卡死"的真实原因）
- 证据：`.dsh-enhance/test-home/profiles/dsh-enhance` 的 bundles 只有 `dsh-base` + 本插件；对照组 `~/.dsh/profiles/omd` 含 `@deepseek-ai/dsh-headless`。补上后三个实驱立刻全 PASS。
- 修复：profile 补 `@deepseek-ai/dsh-headless`（隔离目录、已备份）；新增 `checkProfileApp()` 自检，缺 app 时直接报错而不是静默超时；[docs/testing-plan.md](testing-plan.md) §6 的错误归因已更正。

### ✅ P0-4 presets-pin 自证式断言，字节锁定名不副实
- 证据（实测）：篡改一个生成的预设文件后 `node --test tests/presets-pin.test.mjs` 仍 2/2 通过，标记被 `generate()` 静默覆写，工作树被写。
- 修复：生成器拆成纯 `render({...})` 与 `generate()`；测试改用 `render()` 与磁盘比对，并加"手改必须被发现"与"`render()` 按 mtime 断言不写盘"两条回归钉。新增 `.gitattributes` 固定 `presets/**`、`prompts/**`、`cordis.patch.yml` 为 LF。
- 复验：篡改后 pin 测试由"2/2 通过"变为"变红、exit 1"，且篡改保留。
- **2026-10-09 更新**：生成物从 `presets/<role>/` 目录改为 `cordis.patch.yml`（插件行 + `preset-enhance`）与 `presets/roles.patch.yml`（五个角色预设行）；篡改检测的对象随之改为这两个文件。**2026-10-09 退役注解**：`presets/roles.patch.yml` 已删除（用户要求只保留 Enhance 一个预设），篡改检测的对象现在只剩 `cordis.patch.yml`。

### ✅ P0-5 advisor 在上下文失活后仍触发审查
- 证据（实驱）：`[advisor] review FAILED ... cannot get required service "agents" in inactive context`。
- 修复：注册期捕获 `llm`；新增 `disposed` 标志，dispose 后短路并在 await 后二次检查；`agent/disposed` 清理游标。

### ✅ P0-6 §5.5.1 写令牌纪律在运行时完全不存在
- 证据（实驱）：`boulder_status` 的 `exec_holder` 恒为 `null`；`claimWriteToken`/`stealWriteToken`/`acquireLock` 无调用点。
- 修复：新增 `src/tools/write-token-guard.ts`（只拦 `write`/`edit`，只在"活跃 work 且无独立 worktree"时生效，空闲则惰性抢占，被他人持有则拒绝并给指引）；令牌记录 `exec_holder_at` + `exec_holder_pid`，**进程已死即刻可接管**（实驱证明 headless 退出不触发 `agent/disposed`，只靠 30 分钟时间戳会让令牌泄漏）；`start-work` 抢占并注入令牌状态；会话销毁释放。
- 复验（实驱）：会话内 `boulder_status` 显示本会话持有令牌；合法工作区内写成功（不误伤）；越界写被拦；退出后无活进程占用令牌。

### ✅ P0-7 delivery-gate 只记报告、不改 work 状态，且状态机未接线
- 证据（实驱）：`completion_log` 写 `state:"passed"` 但 `works[id].status` 仍 `"active"`；静态：`detectCompletionClaim`/`deliveryGateStep`/`runVerify`/`buildReport` 在 `src/` 内无 import。
 - 修复（历史；2026-12-23 起 `unmeasured` 不再结算/放行）：钩子读最新 assistant 文本做完成声明判定（goal 未清 todo 作 c13 消歧，未清则交给 todo-continuation）；`deliveryGateStep` 维护 per-session 相位并按 `(session, turn)` 幂等；引入 `BoulderWork.verify` 可执行验证绑定（`boulder_start` 可传），命中时跑 `runVerify`，用 `buildReport` 写结构化报告（state/phase/claim）；无绑定记 `unmeasured`，verify 失败记 `failed` 且不结算、回注一次回归提醒（60s 冷却）；通过/unmeasured 时把 work 置 `completed`、清 `active_work`、释放令牌；`agent/disposed` 清 per-session 记忆。
- 复验（实驱）：证据显示 `status:"completed"`、`state:"unmeasured"`、`phase:"review"`、`claim` 留痕。

### ✅ P0-8 `--llm` 驱动的判定过脆（字面标记 vs 模型改写标点）
- 证据（实驱）：某轮模型把 doctor 的「插件已加载：是」复述成「插件已加载=是」，字面标记全部落空 → 驱动 exit 1，**假失败**（产品本身完全正常）。
- 修复：标记改为**正则**（`/插件已加载\s*[：:=＝]\s*是/` 等），并加入本插件运行时自己写进 stderr 的确定性痕迹 `/\[advisor\]/`——命中它即证明插件运行时真的在本会话跑起来了，不依赖模型措辞。

### ✅ P0-9 advisor 提示词要求用工具核查，但审查调用不提供任何工具
- 证据（实驱）：advisor 输出了原始工具调用标记（`<||DSML|| calls>…`），`parseAdvisorEmission` 解析为空 → 这条审查被整段丢弃。
- 根因：`ADVISOR_SYSTEM_PROMPT` 写着"verify doubts with read/grep/glob"，而 `registerAdvisorRuntime` 走的是 `ctx.llm.stream()` **独立单次调用，没有工具面**。
- 修复：提示词与实际能力对齐——明确"本次调用无工具，只依据增量证据推理；绝不输出工具调用语法；证据不足就 `ADVISOR:NONE`"。同步 `prompts/modes/advisor.md`（中文单源）。

### ✅ P0-10 另外两个默认开启的钩子也绑在 `agent/session-start` 上——在 0.2.x 从未触发
- 证据：把 devDeps 从 `0.1.2-alpha.4` 对齐到宿主实际携带的 `0.2.0-rc.2` 后，`tsc` 立刻报 `src/hooks/rules-injector.ts(65,17)` 与 `src/hooks/start-work.ts(24,17)`：`'"agent/session-start"' is not assignable to 'keyof Events'`。全树 grep 桌面 0.2.0-rc.2 宿主源码：`agent/session-start` **一次都不存在**；`agent/created` 才是 0.2.0 的创建事件（payload `{ agent, source: 'startup'|'resume'|'clear'|'compact', signal? }`）。
- 影响面：`workTracking`（start-work：续作上下文注入 + 写令牌认领）与 `guards`（rules-injector：`.dsh-enhance/rules/*.md` 注入）**两个默认开启的能力在 0.2.x 上等于不存在**，而且不报错——这解释了历史上"doctor 说守卫全开，但用户什么都感知不到"。P1-14/上文 P0 里退役 `orient.ts` 时只清了一个钩子，没有清查同事件的其余监听者；本文件早期的记录当时就把该事件记为"不存在"。
- 修复：两个钩子改绑 `agent/created`，并守住该事件写明的两条契约——① 它**在 agent 创建完成之前被串行 await**（*"A throw or rejection fails creation and skips later listeners"*），所以监听器改成**同步**、整体 try/catch、并显式标注 `(): undefined`（声明返回类型不接受 `void`）；② 它**对子代理也触发**，而 start-work 会认领写令牌，所以先用 `isDelegatedSession`（`origin === 'subagent' || delegationDepth > 0`，`childSessionMeta` 在 in-process 与 fork 两个驱动里都写这两个标记）过滤掉子会话。播种改成幂等的：`hasInjectedText(agent.session.deriveMessages(), text)` 命中同一段文本就不重复注入（含实时状态的 start-work 块在状态变化时仍会重新注入）。
- 回归钉：`tests/host-contract.test.mjs` —— 把 `src` 里每个 `ctx.on('<ns>/<name>')` 与**已安装上游 typings** 对照（`agent/*` → `dsh-agent`，`tools/*` → `dsh-tools`，`loader/volatile-update` 是宿主供给包的单条白名单）；并自带负控制断言（必须判否 `agent/session-start`），否则"自证式 pin"一文不值（P0-4 的教训）。探针文件实测能让它变红并点名。

### ✅ P0-11 五处注入全部冒名"用户输入"（`source: { kind: 'user' }`）
- 证据：`src` 里 5 个 `createUserMessage(...)` 调用点（start-work、rules-injector、delivery-gate 的 steer、advisor 的 deliver、advisor 的审查请求）都写 `source: { kind: 'user' }`。而 `@deepseek-ai/dsh-llm` 的 `MessageSourceMap` 文档写得很明确：*"Merge-extensible sum type — each producer declares its own `kind` in its own module; there is no shared catch-all `plugin` kind … **user messages carry any producer's kind**, and consumers fall through unknown kinds."* —— `user` 是一句**具体声明**（"这是人打的"），不是插件注入的默认值。
- 为什么危险：任何 `switch (source.kind)` 的消费者都会把插件文本读成人类指令。本项目**已经栽过一次**（被注入的 token 让新会话自己进入深度工作模式，见 2026-10-08 的 `ulw` 读入面条目）——当时的修复只覆盖了触发读入面依赖的两处，随机制退役又一起删除，这 5 处从未被覆盖。
- 运行时边界是**读出来的，不是猜的**：全仓库唯一的消息来源校验是 v4 准入函数（`dsh-session-format-v3-to-v4` 的 `source()`），其文档注释写着 *"Native source admission **preserves unknown attribution** and refuses retired plugin wrappers"*——规则只是"非空字符串 `kind` 且不等于字面量 `'plugin'`"，**没有 kind 注册表、没有注册步骤**；同包的来源转换对直接 kind 原样保留（只重写 `kind: 'plugin'`），所以 resume 回放也不会丢。当前格式包（`dsh-session-format`）与 JSONL 持久化层**从不检查** `source.kind`。
- 修复：恢复 `src/shared/provenance.ts`（按上游文档声明的合并扩展点声明 `plugin:dsh-enhance`，导出 `CONTEXT_SOURCE_KIND`），5 处全部改盖自己的章；`tests/host-contract.test.mjs` 钉住"`createUserMessage(` 调用数 == `kind: CONTEXT_SOURCE_KIND` 数"与"`src` 里没有 `kind: 'user'`"。

### ✅ P0-12 宿主供给的包被写成 dependency：真装会在 profile 里 hoist 出第二份并遮蔽宿主
- 证据（宿主源码 `.dsh-enhance/asar-host/.../dsh-app-boot/lib/index.js:477-481`）：*"Pnpm-managed entries in the profile's `node_modules` resolve first. **The runtime resolution supplies packages carried by the installation and selected bundles** to Node's ESM and CommonJS resolvers."* 即 `dsh-llm` / `schemastery` 本来就免费供给插件；自己声明成 dependency 反而会被装进 profile 并**优先解析**。同类项目 `vcxmug/dsh-enhance` 的 README 记录了确切后果（`dsh-tools` 的模块级身份被副本破坏 → 冷启动后每次工具调用死在 `reading 'prepare'`）。
- 为什么一直没被发现：仓库里所有测试都跑在 `link:` 形态（profile 的 `node_modules/@dsh-enhance/dsh-enhance` 是指向本 checkout 的 junction），解析落到**本 checkout 自己的** `node_modules`——`link:` 安装根本不会把包的依赖装进 profile。这是"测试全绿但仍然会坏"的典型。
- 修复（收敛到上游一等公民的约定，而不是偏好）：`@deepseek-ai/schemastery` 保持 `dependencies`（一等公民插件也这么声明；它是纯数据库，宿主用全局符号 `Symbol.for('schemastery')` 判定原生 schema，跨副本安全），`@deepseek-ai/cordis` 与 `@deepseek-ai/dsh-llm` 是 **optional peer**（前者只做类型导入；后者带模块级身份，只能有宿主那一份）。顺带消掉了 `pnpm` 每次安装都打印的 `missing peer @deepseek-ai/cordis` 告警。
- 验收：新增 `qa/pack-install-drive.mjs`（`pnpm qa:pack`，**零 token**）——真 `npm pack` → 真装进一次性 profile → 21 条断言：宿主必须 0.2.x、插件是真实目录而非链接、复制进 profile 的只有 `schemastery`/`cosmokit`（**没有任何服务类宿主包**）、安装无 peer 告警、`--dump-config` 里有插件行/`preset-enhance`/`enhance-mode`/四条子代理行且无失败诊断、真启动能解析全部静态 import 且本插件行**处于激活状态**。

### ✅ P0-13 QA 启动器在真机上一直退回 nvm 的旧 CLI（0.1.0-rc.6）
- 证据：`resolveDsh()` 的 PATH 扫描认不出桌面 shim（`<root>/resources/runtime/cli/bin/dsh.cmd` 边上没有 `lib/bin.js`），于是 `where.exe dsh` 命中的桌面 shim 被跳过，一路退到 nvm 的 `0.1.0-rc.6`；而后者连行式预设注册表都没有——**实驱一直在和与文档不符的运行时说话**。第二个原因更隐蔽：`desktopLaunchFrom` 要求 `<root>/resources/app.asar/…/dsh-desktop-host/lib/cli.js` **作为文件可见**，但真实安装里 `app.asar` 是 **121MB 的文件**，Node 的 `existsSync` 永远看不见里面（ENOTDIR），而 Electron 自己能读。
- 修复：新增纯函数 `desktopRootFromShims()`（从 PATH 命中里认出桌面布局）并在 `resolveDsh` 的两处 shim 扫描前先试桌面路径；`desktopLaunchFrom` 接受"打包形态"（`app.asar` 是文件即布局成立，与官方 shim 原文调用一致）。`resolveDsh()` 现在返回 `kind: 'desktop'`（`DeepSeek Harness.exe --expose-internals <asar>/…/cli.js`），所有实驱默认跑 0.2.0-rc.2。`tests/qa-launch.test.mjs` +3 例（含打包布局用例）。
### ✅ P0-14 CRLF 检出让**全部**打包技能消失（CI 第一次跑抓到的真 bug）
- 证据（GitHub Actions run #1，Windows runner）：`provider lists the three packaged skills` 得到 `[]`（期望 `['code-review','git-workflow','tdd']`），相邻的"skills 目录存在"却通过；本机同一提交全绿。
- 根因：`parseSkillBody` 的 frontmatter 围栏正则按 `\n` 锚定（`/^---\n([\s\S]*?)\n---\n?/`），而 `core.autocrlf=true`（git-for-Windows 默认，CI 的 Windows runner 亦然）会把 `SKILL.md` 取成 CRLF → 匹配失败 → `name`/`description` 为空 → `list()` 的 `if (!parsed.name || !parsed.description) continue` 把**每一个**技能都跳过。表现极具欺骗性：目录在、插件行激活、doctor 报"插件已加载"，而实贡献为零。
- 为什么本机看不见：本机工作树恰好是 LF（文件是我们自己写的，属性也没把 skills 钉住）；`npm pack` 出的 tarball 因此也是 LF，**只有 `github:` 源码装在 Windows 上会撞上**——而它正是 v1 的第二条分发路径。
- 修复：① `parseSkillBody` 先 `raw.replace(/\r\n?/g, '\n')` 再解析（缺陷在解析器，任何给它 CRLF 的来源都该能工作）；② `.gitattributes` 加 `skills/** text eol=lf` 让检出确定化；③ `createSkillsProvider(control, root = SKILLS_ROOT)` 增加可注入 root（只为测试能在**不写工作树**的前提下端到端跑 CRLF 树——项目纪律：测试不得改工作树）；④ CI 增加"把 skills 改写成 CRLF 再跑单测"的步骤，使这条守门不依赖任何人怎么检出。
- 本机复现：把三个 `SKILL.md` 就地改成 CRLF（blob 与工作树 CR 计数均核对为 0→CRLF），修复后单测 8/8、全套 192/192 通过；修复前同样的字节就是 CI 上的 `[]`。

### ✅ P0-15 包改名后设置面「配置」入口静默消失（profile 仍按旧名安装）
- 现象：插件"已加载"、打包技能、预设、`/doctor`、`/boulder` 全在，**只有「插件」面板里那一行的「配置」入口不见了**（不是报错，是入口不存在）。
- 证据链（三段，全部在真宿主上读出）：
  1. 宿主插件管理器用 **profile manifest 里的安装名**当 bundle 名：`dsh-plugin-manager/lib/index.js` 的 `listBundles()` 从 `manifest.dsh.profile.bundles` ∪ `dependencies` ∪ 安装锚点取 `names`，然后 `bundles.push({ name, … })`；
  2. 浏览器半侧按 `<bundle>#<rowId>` 查台账：`dsh-client-ui-plugin-manager/lib/client.js` 的 `rowConfigKey(bundle, rowId) => \`${bundle}#${rowId}\`` 与 `has: (row) => ledger.rows.has(rowConfigKey(pkg.name, row.rowId))` —— 台账里没有这个 key 就**没有**「配置」控件；
  3. 本机 `~/.dsh/profiles/desktop/package.json` 的 dependency 与 bundles 行都还是旧名 `@dsh-enhance/dsh-enhance`（`link:<旧 checkout>`），profile 里根本没有 `node_modules/@p-jiangh`（从 profile 目录 `require.resolve('@p-jiangh/dsh-enhance/package.json')` = `MODULE_NOT_FOUND`）。
- 于是宿主查 `@dsh-enhance/dsh-enhance#dsh-enhance`，而 `client/client.js` 认领 `@p-jiangh/dsh-enhance#dsh-enhance` → 永不命中。
- **为什么其它功能照常（这条极具误导性）**：Node 的**包自引用**（package.json 的 `name` + `exports`）让 bundle 补丁里的 `@p-jiangh/dsh-enhance` 与 `…/enhance-mode` 两行仍能解析——从包内实测 `import.meta.resolve('@p-jiangh/dsh-enhance/enhance-mode')` = `file:///<旧 checkout>/lib/enhance-mode.js`。所以死在"按包名做 key"的只有设置面，没有任何报错。
- 修复：① 三个 profile（`desktop`/`dsh-enhance`/`web`）的 dependency + bundles 行改为真名并重跑 pnpm 链接（`package.json`/`pnpm-lock.yaml` 各留 `.bak-rename-20261015`）；② 本文档与 `docs/installing-plugins.md` 记下这条迁移要求（**包改名 = 已装的 `link:`/tarball profile 都要按新名重装**）。
- 验收（可复跑）：`createRequire('<profile>/package.json').resolve('@p-jiangh/dsh-enhance/package.json')` → `<旧 checkout>/package.json`（三个 profile 全 OK）；宿主 key 计算与 `client/client.js` 的 `ROW_CONFIG_KEY` 逐 profile 相符。GUI 侧入口需**重启桌面端**后才可见（bundle 名在启动时读入）。
- **真机验收（2026-10-15，重启桌面端后）**：用户确认「插件」面板里 `@p-jiangh/dsh-enhance` 那一行**重新出现「配置」入口，且点进去能改开关**——设置面的写→读往返恢复（`docs/design-web-settings-card.md` §10.5 记录的那套往返此前正是这样被验证的）。至此 P0-15 闭环。

### ✅ P0-16 advisor 在要求会话亲和的 provider 上静默失效（复核请求不带 sessionId）
- 现象：Enhance 模式下 advisor「没有动作」——没有任何建议回注，也没有任何提示。
- 证据链：
  1. 运行时会话：本机默认路由是 `opencode-go / deepseek-v4.1-flash`（profile 的 `agent-default-model`，会话日志 `request/header` 实测一致）；
  2. 同一路由上，`@deepseek-ai/dsh-experimental-auto-review` 的复核请求被端点拒为 `400 … Request is missing x-opencode-session`（本会话日志 25 次、逐字可见）——它构造 `GenerateOptions` 时同样不带 `sessionId`；
  3. 机制在宿主侧：`@earendil-works/pi-ai/dist/providers/opencode-headers.js` 的 `withSessionHeader` **只在 `options.sessionId` 存在时**加该头（注释原文 *"Adds OpenCode's required per-conversation routing header before API dispatch"*），而 `dsh-llm-pi-ai` 对 `streamSimple` 的 `sessionId` 是**透传**（`…options.sessionId === void 0 ? {} : { sessionId: String(options.sessionId) }`）；`GenerateOptions.sessionId` 的官方注释是"loop 为请求路由盖的会话身份"；
  4. 本包 `src/features/advisor/runtime.ts` 的复核请求恰好不带它，而失败只写 `console.error`（stderr，用户看不到）→ 表现就是"什么都不发生"；
  5. 交叉验证：两个 GUI 会话（本会话 + 53 轮大会话）日志里 `source.kind = plugin:dsh-enhance` 的消息 **0 条**；而 2026-10-09 的真机实驱（路由 `deepseek-official`，**不要求**该头）里 advisor 正常产出 `ADVISOR: nit`（`answerLen=418`）——所以不是机制坏了，是这条路由上它必挂。
- 修复：① 复核请求带主会话身份（`agent.session.header.id`，读不到就不带）；② 每个决策点记录结局（`delivered`/`dropped`/`guarded`/`none`/`no-emission`/`skipped`/`failed` + 原因 + 路由 + 时间），由 `dsh_enhance_doctor` 与 `/doctor` 回显，失败时给可执行建议——「没动作」从静默变成可读的一行；③ `runReviewCall` 把失败消息交回来，而不是用 `null` 把"调用失败"和"没有建议"混为一谈。
- **修复后的真机复验（2026-10-15，重启桌面端后同一会话）**：`顾问旁审：开 · 已审查 1 次 · 最近：本次无建议 · 路由=opencode-go/deepseek-v4.1-flash · 说明=模型未给出 ADVISOR 信封（回答 13 字）`——**400 消失、调用真的跑通**，路由/次数/时间都记上了；同时暴露出这条文案自身的缺陷：`parseAdvisorEmission` 对"明确回 `ADVISOR: NONE`（13 字，正是该长度）"与"回答里根本没有信封"都返回 `null`，而文案把两者说成同一件事（状态行说谎）。已修：新增 `declaresNoEmission()` 判别器 + `none` 结局（"契约内的沉默"），`no-emission` 改为"未按格式回答"并回显回答样本（≤160 字）——`ADVISOR: NONE` 是 `prompts/modes/advisor.md` 明写的"在正轨"回执，属正常结局。
- 验收：`tests/advisor.test.mjs` +9 例（请求带 `sessionId`、**负控制**：不带时把 provider 的 400 如实记为 `failed`、失败记 `failed`+原因+路由、成功记 `delivered`、送不到记 `dropped`、被节流记 `guarded`、明确回 NONE 记 `none`、无信封记 `no-emission` 且回显样本、`declaresNoEmission` 判别）；`tests/doctor.test.mjs` +4 例（未触发审查/失败回显+可执行建议/成功回注/沉默与格式不符分开念）；`tests/tool-output-schema.test.mjs` +1 例 doctor 覆盖（含**负控制**：缺 `advisor.outcome`、多出未声明字段都必须被判违规——先读过宿主 `dsh-tools/lib/types/json-schema.js` 的值校验器：它是显式 frame 栈、**递归进入嵌套对象**、`oneOf` 要求恰好命中一支，所以嵌套 `required` 不是摆设）。`node --test` **207/207**。
- 关联（非本包）：`@deepseek-ai/dsh-experimental-auto-review` 在同一路由上有同类缺陷，且它拦的是**工具调用**（本会话被拒 25 次，报同样的 `MissingSessionID`）。规避：把默认模型换成 `deepseek-official`，或在 profile 的 bundles 里去掉该实验包。
- **产品取舍（2026-10-15 用户确认）**：advisor **保持低噪声**——"审查了但没回建议"是它按契约沉默（`ADVISOR: NONE`，`prompts/modes/advisor.md` 明写的"在正轨"回执），不改成更主动的口径。因此"最近：无建议（模型判定本轮干净）"是**正常结局**，不是缺陷信号；只要它出现，就说明调用链（含会话亲和头）是通的。想更主动时的两条路记在 P2-11/P2-12 与本节：放宽提示词的口径，或换审查模型（先修 P2-12 的 provider 固定问题）。

### ✅ P0-17 0.2.2 删掉 `list-agents` 子路径：Enhance 预设整个变 `broken`，会话打不开（2026-11-13）
- 现象：桌面宿主升到 **0.2.2-rc.1** 后，选择器里 `Enhance` 报"加载失败"，新建/打开绑定该预设的会话失败。插件本身照常加载（`dsh_enhance_doctor` 报"插件已加载：是"），所以从插件行看一切正常——**坏的只有预设**。
- 证据（真机，零 token）：`node qa/preset-mount-drive.mjs` 在 0.2.2-rc.1 上 RED，宿主自己给出的 `broken` 原文只有一行：
  ```
  tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started
  ```
  `never started` 是 registry 对"这个 Loader entry 从来没拿到 fiber"的措辞（`dsh-agent-preset-registry` 的 `auditRows()`：`entry.fiber === undefined`）。根因在导出表：`@deepseek-ai/dsh-tool-subagent-control` 的 `exports` 在 0.2.0-rc.2 / 0.2.1-rc.2 里都有 `"./list-agents"`，**0.2.2-rc.1 只剩 `.` / `./src/*` / `./package.json` / `./locale/*.json`**——`registerListAgents()` 被并进了包自身的 `apply`（0.2.2 的 `dsh-web-app/presets/standard.patch.yml` 的 delegation 组里也只剩 `tool-subagent-control` / `tool-subagent` / `tool-subagent-fork` 三行，没有 `list-agents` 行）。于是那一行 import 不到模块、entry 无 fiber，registry 只要发现一行无 fiber 就把整条预设标 `broken`。
- 修复：从生成器（`scripts/sync-dsh-enhance-preset.mjs` 的 `toolPlane()`）删掉 `tool-subagent-list-agents` 行并重新生成 `cordis.patch.yml`。0.2.2 的 `tool-subagent-control` 主行自己注册 `list_agents`，所以目标能力不丢。
- 代价（如实记）：**≤0.2.1 宿主上 `list_agents` 工具会消失**——那些版本的 `list_agents` 只由子路径插件提供，主插件不注册它。这是"降级而非 broken"：预设仍可用，只是模型看不到子代理清单。之所以不做 `!!js` 条件行：Loader 的 `!!js` 只能对**已声明注入激活后**的 `ctx` 求值（`evaluate` = `new Function('ctx', 'with (ctx) return eval(expr)')`），那里没有同步的模块解析器，用动态 `import()` 得到的是永真的 Promise——写出来就是一条会说谎的注解。
- 验收：`pnpm qa:preset` GREEN（`enhance` 无 `broken`、`rows=31`、端口释放）；`pnpm qa:pack` 21/21；`pnpm test` **213/213**（+1 负向钉：`tests/presets-pin.test.mjs` 断言生成物里不得再出现 `dsh-tool-subagent-control/list-agents` 子路径、且主行仍在）；`tests/presets-pin.test.mjs` 的字节锁与"手改必须被发现"照旧。


---

## P1 — 文档与契约不一致 —— 全部已修复

### ✅ P1-8 orient/doctor 把不属于本插件的技能算作"打包技能"
- 证据（实驱，由主模型自己指出）：启动钩子把会话里 31 个技能（含 `user-agents` 用户池）全列成"打包技能"，而 doctor 只认 3 个 `bundled`。
- 第一次修复（不完整）：改为按 `summary.source === 'bundled'` 过滤。**真实环境应用后立刻发现这仍然错**——`source` 只是"注册表来源标签"，任何从磁盘根加载技能的 provider 都用它；desktop profile 里 `office-docx/pptx/xlsx`、`diagnose-windows-sandbox-acl` 的 source 同样是 `bundled`，但 provider 不是 dsh-enhance。doctor 实测显示 7 个 `bundled` 技能里只有 3 个是本插件的。
- 最终修复：改用 **`summary.provider === 'dsh-enhance'`**（`SkillSummary` 同时有 `source` 与 `provider`，provider 才是归属）；`skills-provider.ts` 导出 `PROVIDER` 常量；doctor 报告拆成「本插件打包技能（N）」与「会话内其它来源技能：N 个（非本插件提供）」两行，schema 增加 `provider` 字段。
- 测试：`tests/doctor.test.mjs` 补了"别的 provider 也标 bundled"这一真实回归场景（`tests/orient.test.mjs` 曾覆盖同一场景，2026-10-09 随 orient 钩子退役删除）。

### ✅ P1-9 patch 行用了裸包名 → 按文档装完加载器直接失败（"用不起来"的根因）
- 证据：真实实驱报 `Cannot find package 'dsh-enhance' imported from …` / `ERR_MODULE_NOT_FOUND`。上游惯例（`dsh-base` / `dsh-web-app` 的 patch）一律写完整包名（`'@deepseek-ai/dsh-*'`），而本仓库的 `cordis.patch.yml` 与预设生成器都写裸名 `dsh-enhance`——Cordis loader 把 `name` 当模块说明符从 profile 目录解析，因此 `dsh plugin add` 装完仍然解析不到，除非 profile 额外挂一个同名别名依赖。
- 修复：`cordis.patch.yml` 与两个预设生成器改用 `'@dsh-enhance/dsh-enhance'`（`id` 保持短名，因为 id 是给用户 patch 定位用的，name 才是 loader 导入的）；预设已重新生成。
- 复验：把隔离 profile 里的裸名别名依赖与 junction 都删掉、只留 scoped 名，`worktracking-drive` 与 `delivery-gate-drive` 实驱仍全 PASS。

### ✅ P1-10 boulder 状态落在仓库根，污染用户仓库且与文档不符
- 证据：[docs/architecture.md](architecture.md) §5.5 规定 `.dsh-enhance/boulder.json`，但 `readBoulder(storeDir)` 实际是 `join(storeDir,'boulder.json')`，所有调用方传的都是 `session.header.cwd`（仓库根）→ 落在 `<repo>/boulder.json`；而 `.gitignore` 只忽略 `.dsh-enhance/`（goal 走的是对的 `.dsh-enhance/goals/`）。任何用户用一次 boulder 工具，自己仓库根就多一个未跟踪文件。
- 修复：store 新增 `STATE_DIR='.dsh-enhance'` 与 `boulderFileFor(repoRoot)`，`readBoulder` 走它（全部生产调用点一次覆盖）；测试与两个驱动改用同一导出而不是写死路径；worktracking 实驱新增断言"仓库根无 boulder.json"。
- 影响：破坏性（旧位置的状态不会被读取）。v0.1 无外部用户，按 architecture 一次到位。

### ✅ P1-11 装完插件后 UI 里没有任何属于本包的入口（人可见面缺失）
- 证据（真实桌面版 0.2.0-rc.2 会话）：`dsh_enhance_doctor` 报「插件已加载：是」、3 个打包技能、守卫/工作追踪/advisor 全开，而用户「除了开场消息里的 `ulw` 之外什么都感知不到」。静态核实：`src/` 内 `commands.register` 出现 **0 次**——DSH 的人类指令面（`@deepseek-ai/dsh-commands` 的 `ctx.commands.register`，由 `dsh-client-ui-commands` 在 `/` 菜单渲染）本包从未使用；技能虽已注册（`dsh-client-ui-skill` 挂 `/` 触发器 + 手打 `/name` 会确定性注入正文），但除开场消息外没有任何提示。
- 预设证据（同一台机器）：`$DSH_HOME/.agent-presets/` 里只有 6 个**改名前的残留**（`planner/scout/librarian/task/reviewer/omd`，composition 首行 `name: oh-my-dsh`），而 `package.json.bak-preinstall` 证明 desktop profile **从未**依赖过 `oh-my-dsh` → 这 6 项不可解析，选中即挂载失败；仓库自带预设**一个都没装**。README 只教手工 `cp`，从未被执行。
- 修复 1（人可见面）：新增 `src/features/commands.ts`，用上游注册表注册两条只读指令 `/doctor`（复用同一份装配报告与渲染器）与 `/boulder`（读 `.dsh-enhance/boulder.json`）；新增 `Config.commands` 开关（默认开），doctor 回显 `人类指令=开/关` 并点名两条指令（orient 开场消息在 2026-10-09 退役，点名改由 doctor / 预设菜单承担）。指令结果由 UI adapter 直接渲染 → **零 token、不进模型历史**。名字先核对过上游占用（`compact`/`feedback`/`goal`/`plan`/`export`/`permission`）无冲突（同层重名会在注册时失败）。
- 修复 2（装机，**2026-10-09 已被取代**）：曾新增 `scripts/install-presets.mjs`（幂等、逐字节比对、覆盖/清理前整份备份到目标根**同级**的 `agent-presets-backup-<时间戳>/`，支持 `--dry-run`/`--check`/`--target`/`--prune-renamed`），并接入 `pnpm install:presets` / `pnpm check:presets`。**预演模式在第一次真写之前抓到真 bug**：同名预设同时进了「更新」与「残留清理」两个清单 → 会先装后删；当时已修（只有不在本包名册里的 id 才算残留）并加回归钉。整套目录装机链在 P1-14 中退役：预设现在是 bundle 补丁里的行，不再需要安装动作，也不会再写用户家目录。
- 解析依据（读上游代码，不是猜测；**0.2.0 起该依据随目录机制一起退役**）：旧 `dsh-agent-presets` 的 `PresetTree.import()` 对**裸包名**强制用 harness 自身 base 解析。现在的行式注册表用 `prepareProfileEntries` + 装载器解析基准，规则不同（见 P1-14）。
- 复验：`pnpm test` 171/171；对真实家目录执行安装 → 6 个预设就位且 `--check` 通过，`omd` 残留已备份清理（`~/.dsh/agent-presets-backup-2026-09-30-044128` 含 6 份旧副本）。

### ✅ P1-12 旧包名 `oh-my-dsh` 残留：两个 profile 已装不上插件，安装文档照着做必失败
- 证据（环境侧）：`~/.dsh/profiles/web` 与 `~/.dsh/profiles/omd` 的 `dependencies` 与 `dsh.profile.bundles` 都写 `oh-my-dsh`（各自的 `node_modules/oh-my-dsh` 只是指向本仓库的 junction），而仓库自带的 `cordis.patch.yml` 已改用 `@dsh-enhance/dsh-enhance`（P1-9）→ 这两个 profile 的 loader **解析不到** scoped 名，插件等于没装；旧 profile 名 `omd` 本身也是旧品牌。
