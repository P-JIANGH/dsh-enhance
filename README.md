# dsh-enhance

[![CI](https://github.com/P-JIANGH/dsh-enhance/actions/workflows/ci.yml/badge.svg)](https://github.com/P-JIANGH/dsh-enhance/actions/workflows/ci.yml)

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的 oh-my-zsh 风格增强插件。一次安装即可获得：打包的技能、持久的 work-rules 提示词段、doctor 工具，以及不断增长的 v2 能力面：工作追踪（boulder + 写令牌；goal 用**原生**服务）、守卫 + delivery-gate 纪律、worktree、advisor 伴随审核运行时，以及一个把 scout / librarian / reviewer / task 作为子代理派发的编排预设 **Enhance**（id `enhance`）——它还常驻一段深度工作协议（enhance-mode）作为预设作用域内的系统提示词段。

本项目仅称为 **dsh-enhance**。

> English: [README.en.md](README.en.md).

## 你能获得什么

| 能力 | 作用 | 关闭方式 |
|---|---|---|
| **打包技能**（`code-review`、`git-workflow`、`tdd`） | 随包内置的技能包，通过标准的 `skill` 工具暴露 | 始终开启 |
| **work-rules 段** | 常驻系统提示词段（`dsh-enhance/work-rules`），内容为通用工作纪律 | `workRules: ''` |
| **doctor 工具** | `dsh_enhance_doctor` 报告实时装配状态（已加载插件、已注册技能、生效配置），并给出可执行的下一步建议 | `doctorTool: false` |
| **人类指令**（`/doctor`、`/boulder`） | UI `/` 菜单里属于本包的入口：`/doctor` 复用同一份装配诊断，`/boulder` 显示工作追踪状态。结果只在 UI 渲染——**不进模型历史、不消耗 token** | `commands: false` |
| **守卫 + delivery-gate** | write-existing / path-traversal / bash-read 守卫、rules 注入器（只读 `.dsh-enhance/rules/`）、完成声明 delivery-gate：绑定 `verify` + **受保护文件 manifest（sha256 快照，改动即 `tampered`）**，原生 goal 未完成时判为进展汇报 | `guards: false` |
| **工作追踪** | boulder（CAS）+ 写令牌 + start-work / delivery-gate 钩子。**目标（goal）归原生**：`create_goal`/`get_goal`/`update_goal` + `dsh-goal-round-driver`（目标未完成自动续轮） | `workTracking: false` |
| **worktree** | `worktree_create/list/cleanup` 工具 + boulder 联动 | `worktree: false` |
| **增强模式段（enhance-mode）** | 一段深度工作协议，由本包以 `@p-jiangh/dsh-enhance/enhance-mode` 行贡献，**只挂在 Enhance 预设作用域内**：选了该预设的会话每个都常驻这段系统提示词；没选的会话完全看不到。没有关键词触发，也没有"退出模式"的动作 | 不在预设里，就不出现（`cordis.patch.yml` 的 `preset-enhance` 行） |
| **Advisor** | 伴随审查子代理跟随每个主会话（**不审委派子会话**——否则一次派 4 个子代理会各自多花一轮调用）：接收每轮增量 transcript，把建议 steers/injects 回注（`nit` / `concern` / `blocker`）。**它的状态是可见的**：`dsh_enhance_doctor` 与 `/doctor` 会回显「审查了几次 / 最近一次结局 / 路由 / 失败原因」——**明确回 `ADVISOR: NONE`（模型判定本轮干净）**、调用失败、回答里没有信封、被节流、送不出去都各有分开的结局，不再是静默 | `advisor: false` |
| **工作模式** | 面向用户的主预设是 **Enhance**（预设 id `enhance`）：常驻深度工作提示词段 + 纪律 + 打包技能 + 交付门卫，且**保留编排**——它把 scout/librarian/reviewer/task 接线为受作用域限制的子代理，因此"一个会话只有一个预设"也能分派专职子代理 | 新建会话时选 **Enhance** |
| **Agent 预设** | 本插件只出 **1 个**：`Enhance`（id `enhance`，编排者 + 常驻 enhance-mode 段）。预设由 bundle 补丁层声明（`cordis.patch.yml`），**不需要安装动作**；名册里另外那些（standard / ptc / minimal / cordis）是上游自带的 | 见 `docs/modes.md` |
| **界面配置页** | 内置「插件」面板里本插件那一行有「配置」入口：6 个开关 + 顾问模型就地改，**保存即生效**（写入 profile 补丁的 user 层，每项可单独恢复默认） | 无需配置；只有 `workRules` 仍需在 YAML 里改 |

## 如何体验（装完之后你会看到什么）

插件是 **profile 级 bundle**：profile 启动时挂载，**所有会话共享**，因此不需要选预设也已经生效（`dsh_enhance_doctor` 会报「插件已加载：是」）。能力分三层落地，先分清哪一层在哪儿看得见：

| 你看到的 | 怎么触发 | 需要什么 |
|---|---|---|
| **`/` 菜单里的打包技能** `code-review` / `git-workflow` / `tdd` | 在输入框打 `/`；或直接手打 `/tdd`——手打的同名 token 会把技能正文确定性注入该轮 | 插件已挂载 |
| **`/` 菜单里的本包指令** `/doctor`、`/boulder` | 在输入框打 `/` 选择后回车（两条都无入参→回车即执行） | `commands: true`（默认） |
| **预设**：**Enhance**（id `enhance`，编排者 + 常驻 enhance-mode 段） | 新建会话时用会话标题旁的预设菜单选择；或在设置的预设名册区块里设为默认。预设由 bundle 补丁声明，装好插件就在 | 插件已挂载（预设行随 bundle 一起生效） |
| **模型侧工具** `dsh_enhance_doctor`、`boulder_*`、`worktree_*`（目标用原生的 `create_goal`/`get_goal`/`update_goal`） | 让模型使用即可（也可以直接说「跑一下 dsh_enhance_doctor」） | 对应开关（默认全开） |
| **本插件的配置页** | 侧边栏「插件」面板 → `@p-jiangh/dsh-enhance` 包 → 它那一行的「配置」 | 桌面端 / loopback Web（浏览器半侧随包发布）。**若包里没有「配置」入口**：多半是 profile 仍按旧名安装（改名后的已知形态），见 [docs/installing-plugins.md](docs/installing-plugins.md) §7 与 [known-issues.md](docs/known-issues.md) P0-15 |

两个容易误解的点：

- **预设是「会话创建时固定」的**：上游明确拒绝给已存在的会话换预设（会话历史是在前一个预设的工具面下产生的）。要试 **Enhance**，请**新建会话**再选；改「默认预设」也只对之后新建的会话生效。
- **enhance-mode 不是指令、也不是触发词**，而是 Enhance 预设作用域内的常驻系统提示词段：只有选了该预设的会话有它。**需要 dsh ≥ 0.2.0 的行式预设注册表**（见 `docs/installing-plugins.md`）。

## 安装

需要 `dsh` CLI（npm：`@deepseek-ai/dsh`）。**把命令里的 `<your-profile>` 换成你实际在跑的那个 profile**：桌面端 GUI 用 `desktop`，loopback Web 用 `web`，无头用 `headless`。

```sh
# 1) 发行版 tarball（推荐：免构建、免额外放行；实测 9 秒装完）
#    版本号换成最新的那个（见 Releases 页）；附件名 = 包名去 scope 符号 + `-<version>.tgz`
dsh plugin --profile <your-profile> add \
  https://github.com/P-JIANGH/dsh-enhance/releases/download/v0.1.3/p-jiangh-dsh-enhance-0.1.3.tgz

# 2) GitHub Packages（registry 来源，已发布 0.1.3）
#    需要 GitHub classic token 勾 `read:packages`，并在 ~/.npmrc 写 scope 行与鉴权行；
#    见 docs/installing-plugins.md §3.2（npmjs 上仍未发布）
dsh plugin --profile <your-profile> add @p-jiangh/dsh-enhance

# 3) GitHub 源码（跟最新 master；包通过 `prepare` 自构建，需要先按下面的说明放行构建脚本）
dsh plugin --profile <your-profile> add github:P-JIANGH/dsh-enhance

# 4) 本地 checkout
dsh plugin --profile <your-profile> add ./path/to/dsh-enhance

# 5) 实时调试链接（指向你的 checkout；改 src/ 后执行 `pnpm build`）
dsh plugin --profile <your-profile> add link:<checkout>
```

> **profile 名写错的后果（值得先看一眼）**：`dsh plugin` 在 profile 不存在时会**静默新建**一个（无报错）。所以把示例名照抄成 `dsh-enhance` 会真的建出这个 profile——插件"装上了"，但桌面端加载的是 `desktop`，**你在界面上什么也看不到**。先确认名字：`ls $DSH_HOME/profiles`（默认 `~/.dsh/profiles`）。
>
> **桌面端的 profile 由应用独占管理**：`dsh --profile desktop …` 会被拒绝（`profile "desktop" is managed exclusively by the Electron application`）。给 GUI 装插件要在**应用的插件面板**里做；CLI 只管 `web` / `headless` / 自建 profile。

> 包名是 `@p-jiangh/dsh-enhance`：**不是**裸名 `dsh-enhance`（那在 npm 上是另一个、与本项目无关的名字）。上面**第 2 种**（GitHub Packages）是唯一需要在命令里写包名的；其余四种都由 `dsh plugin` 按路径/URL/仓库解析。

> **源码装（第 3 种）的两点摩擦**：① pnpm ≥10 会拦住 git 依赖的 `prepare` 构建，必须把 `dsh plugin` 报错里给你的那个 key 加进 profile 的 `pnpm-workspace.yaml` 的 `allowBuilds`；② 该 key 里**带 commit 号**，所以每次升级都要换一行，而且 key 含 `:` 与 `#`，在 YAML 里**必须加引号**：
> ```yaml
> allowBuilds:
>   "@p-jiangh/dsh-enhance@git+https://github.com/P-JIANGH/dsh-enhance.git#<commit>": true
> ```
> 嫌麻烦就用第 1 种（tarball 里已经带了构建产物 `lib/`）。
>
> **网络**：部分网络环境直连 `github.com` 不通。git 可按 URL 定向设代理（只影响 GitHub）：`git config --global http.https://github.com.proxy http://127.0.0.1:<port>`；pnpm 拉 tarball 则认 `HTTPS_PROXY` 环境变量。

本插件是一个补丁层：它向 profile 中插入一行 `dsh-enhance` 插件。验证方式：

```sh
dsh --profile <your-profile> --dump-config   # 找 "# == " 层头；层头用的是 profile 记录的 bundle 名（新装即 @p-jiangh/dsh-enhance）
```

### 预设（无需安装动作）

预设由 bundle 的补丁层声明，**不是目录**：`cordis.patch.yml` 插入本插件行、**四条角色子预设**与 `preset-enhance` 行（`@deepseek-ai/dsh-agent-preset`）。profile 挂上本 bundle，**Enhance** 就出现在预设名册里；没有 `/presets install`、没有 `postinstall`，插件绝不在启动时写你的家目录。

`config.plugins` 就是该会话 agent 的**全部**构成（**没有继承**）：Enhance 预设里逐条写明了 persona（`@deepseek-ai/dsh-persona` 的 `prefix`，即 persona 正文）、`agent-instructions`（AGENTS.md 指令链）、工具行、四条受限子代理与 `@p-jiangh/dsh-enhance/enhance-mode` 段行。

> **为什么名册里还有 Scout / Librarian / Reviewer / Task（2026-10-19 起）**：dsh `0.2.1` 删除了 `@deepseek-ai/dsh-tool-subagent` 的 `persona` 与 `toolFilter` 配置字段（宿主要求把人格与工具面写进 Agent 预设，再用 `agentPreset` 选择）。于是这四条角色组合各自成为一条真实预设：它们既被 `subagent_scout` / `subagent_librarian` / `subagent_reviewer` / `subagent_task` 四个工具使用，也可以被你自己直接选中（选中即得到一个窄工具面的会话：只读或可写）。宿主会把**每一条**注册的预设都列进名册，没有隐藏字段 —— 这是机制的直接后果，不是本插件"多出四个预设"。

> **0.3.0 的三处宿主变化（2026-12-14 起，已在 0.3.0-rc.1 上验收）**：① `SessionHeader.origin` 新增 `side` / `rewind`（子代理判定仍只认 `subagent`）；② `tool-fs.applyPatch` 默认跟随 `edit`，所以开着 `edit` 的工具面（Enhance 本体与 `Task` 子组合）现在也会出现 `apply_patch`——本插件已把它纳入写令牌守卫（`WRITE_TOOLS`）；③ 交付的 `dsh-headless` 自带 `agentPresets` 注册表，headless profile 里五条预设行不再是 pending。

> **0.4.0-alpha.1 移除了 workflow/Ralph 工具（2026-12-24 起；devDependencies 对齐 `0.4.0-alpha.1`，巡检基线仍为 `0.3.0-rc.5`）**：上游删除了 `workflow` 与 `ralph` 工具、执行引擎及 `workflowEngine` 隔离，也不再为 `@deepseek-ai/dsh-workflow-ptc` / `@deepseek-ai/dsh-tool-workflow` 发布 0.4.x 构建。预设若还声明这些行会报 `never started`，一行失败即让整条 Enhance 预设 `broken`。本插件已移除这两行与 delegation 组的 `workflowEngine` 隔离并展平 delegation 子行（预设行数 31 → 29）。
> **0.2.2 的 `list_agents` 位置变了（2026-12-07 起）**：`@deepseek-ai/dsh-tool-subagent-control` 在 `0.2.2` 把 `list_agents` 合并进**根插件**，并删除了 `./list-agents` 子路径导出；预设若还声明 `…/list-agents` 那一行，import 失败会报 `…/list-agents: never started`，**一行失败即把整条预设标成 broken**。本插件的预设已不再声明该子路径行：0.2.2+ 由根插件提供 `list_agents`；`≤0.2.1` 上只是少这一个便利工具（不破预设，与"最老宿主必须存在"的 `tool-schedule` 约束同源）。

> **兼容性（必须知道）**：`@deepseek-ai/dsh-agent-preset` 只存在于 **dsh ≥ 0.2.0** 的行式预设注册表里。老 CLI（如 nvm 里的 `0.1.0-rc.6`，其机制是已退役的目录式 `dsh-agent-presets`）解析不到这一行，它会成为 inactive entry（启动时给一条告警），**不是**静默生效；本插件不为此发明条件插入机制。
>
> **预设的可选范围随宿主版本变化**：`agentPresets` 服务原先只有 Web 组合（`@deepseek-ai/dsh-web-app`）提供，所以 **≤0.2.3-alpha.1 的纯 headless / acp / sdk profile** 会为本插件的**五条预设行**各打印一条
> `preset-enhance… (@deepseek-ai/dsh-agent-preset): pending (waiting for service: agentPresets)`——那是上游预设行在等它们的服务，不是安装失败。**0.2.3-alpha.2 起交付的 `dsh-headless` 自带该注册表**，headless 里五条预设行随之激活。`pnpm qa:pack` 按宿主版本钉住两种期望：新宿主上"五条全部激活"（任何一条 pending 即回归），旧宿主上"未激活的正好是这五条"；`pnpm qa:preset` 则在 Web/桌面组合里断言五条**都真的挂载成功**。

> 工作模式 C（Advisor 目标回归）需要 `preset-advisor` 与 `prompts/agents/advisor.persona.md`，**尚未实现**（见 `docs/modes.md` §5/§7）；当前 advisor 运行时是通过插件 Config 默认开启的伴随机制，不需要预设。

## 配置

插件行接受一个 `config` 块——可在你的 profile 的 `cordis.patch.yml` 或 home `$DSH_HOME/cordis.patch.yml` 中覆盖：

```yaml
- id: dsh-enhance
  name: '@p-jiangh/dsh-enhance'
  config:
    workRules: |
      # 团队规则
      Always run the full test suite before pushing.
    doctorTool: true
```

| 字段 | 默认 | 含义 |
|---|---|---|
| `workRules` | 内置纪律文案 | 提示词段文本；空字符串则移除该段 |
| `doctorTool` | `true` | 注册 `dsh_enhance_doctor` 工具 |
| `commands` | `true` | 注册人类指令 `/doctor`、`/boulder` 到 UI 指令表 |
| `guards` | `true` | 守卫钩子 + rules 注入器 + delivery-gate 的总开关 |
| `workTracking` | `true` | boulder 状态、写令牌、start-work / delivery-gate 钩子的总开关（目标是原生服务，不受此开关影响） |
| `worktree` | `true` | `worktree_create/list/cleanup` 工具（需要 workTracking） |
| `advisor` | `true` | Advisor 伴随审查运行时 |
| `advisorModel` | — | advisor 的独立审查模型；**只覆盖模型**，provider 仍继承主 agent 的路由 |

### 在界面里改（不用手写 YAML）

除 `workRules` 之外的 7 个字段都标了 `volatile()`，因此**内置「插件」面板**里本插件那一行会有一个「配置」入口：勾选/取消即时生效（写完立刻重建接线，不需要重启），改动落到你 profile 的 `cordis.patch.yml`（`user` 层），每行旁的「恢复默认」会把覆盖删掉、退回组合默认。

- 面板位置：侧边栏「插件」→ 找到 `@p-jiangh/dsh-enhance` 包 → 它那一行（设置弹窗里也有只读清单可查）。
- 一条纪律：**同一个字段只有一个写者**。用界面改了之后，就别再同时手工在补丁里写同一个键——界面会把你的覆盖读成 user 层，两边同时写会互相覆盖。
- 已知限制（上游）：非 loopback 的浏览器拿不到持久设置，页面会显示为只读/不可用；桌面端与 loopback Web 正常。
- 机制与真机证据（`describe`/`update` 往返、命名空间键、为什么必须重挂）：[docs/design-web-settings-card.md](docs/design-web-settings-card.md) §8–§10。

## 开发

```sh
pnpm install
pnpm build          # tsc → lib/
pnpm typecheck
pnpm test           # node --test
pnpm sync:enhance-preset   # 从 dsh-enhance persona + 子代理行重新生成 cordis.patch.yml
pnpm qa:pack        # 打包安装验收（零 token）：真 tarball → 一次性 profile → 断言装配与模块加载
pnpm watch:host     # 宿主版本巡检（零 token，latest 通道）：exit 10 = dsh 宿主有新版本 → docs/host-watch.md
pnpm watch:host:next  # 同一巡检的 next 通道（定时任务跟这条；内测期桌面/CLI 推的是 next）
```

包是 ESM。**依赖规则**（改 manifest 前先读这条，它是有依据的约定而不是偏好）：

| 包 | 声明 | 为什么 |
|---|---|---|
| `@deepseek-ai/schemastery` | `dependencies` | 上游一等公民插件也这么声明。它是**纯数据**库：宿主用全局符号 `Symbol.for('schemastery')` 判定原生 schema（`dsh-app-boot` 的 `isNativeConfigSchema`），同版本的副本是安全的。 |
| `@deepseek-ai/cordis` | `peerDependencies`（optional） | 宿主就是 cordis，profile 永远不会去装它；我们只做**类型**导入，运行时不解析。 |
| `@deepseek-ai/dsh-llm` | `peerDependencies`（optional） | 我们确实在运行时用它（`createUserMessage` / `BlockAssembler`），但它带**模块级身份**，一个 profile 里只能有宿主那一份。 |
| 其它 `@deepseek-ai/dsh-*` | 仅 `devDependencies` | 纯类型导入（构建时擦除），版本对齐宿主实际携带的 `0.4.0-alpha.1`（`cordis ^4.2.2-alpha.3`、`schemastery ~3.20.2-alpha.3`）。 |

**绝不能**把服务类宿主包（`dsh-llm` / `dsh-agent` / `dsh-tools` / `cordis` …）写成 `dependencies`：那会在 profile 里 hoist 出第二份副本并**优先遮蔽**宿主那份，破坏模块级身份。宿主的运行时解析器本来就免费供给它们（`dsh-app-boot` 的 `createRuntimeResolution`：*"The runtime resolution supplies packages carried by the installation and selected bundles"*）。`pnpm qa:pack` 在**真 tarball 安装**上钉住了这条边界——仓库里的 `link:` 形态会掩盖它。

贡献者的工作纪律：先读 `AGENTS.md`；改动 prompts 或 roles 之前先查看 `docs/architecture.md` 与 `docs/roles.md`；persona 文本单源维护在 `prompts/agents/`（绝不手改生成的 `cordis.patch.yml`——字节锁定测试强制这一约定）。

## 设计文档

- `AGENTS.md` — 如何在本仓库工作。
- `docs/architecture.md` — 架构与 M1–M8 里程碑计划。
- `docs/releasing.md` — **发布流程 runbook**（发布前必须全绿的门、打标签、Release 要点、明确不做的事）。
- `docs/value-assessment.md` — **存在价值评估**：逐面与上游原生能力对照，结论是把它定位为「政策包 + 验收脚手架」，长期应做减法而不是扩张。
- `docs/roles.md` — 6 角色智能体集。
- `docs/modes.md` — 三种工作模式（dsh-enhance 万能 / Planner 计划实施 / Advisor 目标回归）及它们如何编排这些角色。
- `docs/prompts-review/` — 逐提示词审查稿：persona/review 源 + 约束映射 + 规模校验 + 实驱状态。
- `docs/borrowing-analysis.md` — 从 MIT 生态（lazycodex、oh-my-pi）借用的模式及其落点。
- `docs/archive/` — 被取代/过时但保留作历史的文档。

## 路线图（v2 里程碑）

**v1 的范围就是下面 M1–M6 加界面配置页**：一个装上去就能用的能力包（技能 / 提示词段 / 工具 / 命令 / 守门 / 工作追踪 / worktree / Enhance 预设 / 设置面）。M7 及以下未开工项是 **v2**，不是"v1 没做完"。

- **M1 ✅ 骨架**：`src/` 按能力目录重组；`prompts/agents/` 单源 + 生成 + 字节锁定；persona 预设落地。
- **M2 ✅ 提示词审查**：所有提示词经审查并中文化；采用 6 角色体系。
- **M3 ✅ 守卫 + delivery-gate**：write-existing/path-traversal/bash-read 守卫、rules-injector、delivery-gate 状态机 + verify 绑定 + 防篡改 + 完成报告。
- **M4 ✅ 工作追踪**：boulder（CAS、work 合并）、写令牌、start-work + delivery-gate 钩子。**goal 存储与 `goal_*` 工具已退役**（原生 `ctx.goals` 覆盖，见 `docs/value-assessment.md` §3）。
- **M5 ✅ worktree**：WorktreeManager（create/list/find/cleanup/reuse）、命名 + 路径校验、boulder 联动、worktree_create/list/cleanup 工具。
- **M6 ✅ enhance-mode**：深度工作协议改为 **Enhance 预设作用域内的常驻系统提示词段**（`@p-jiangh/dsh-enhance/enhance-mode`）；关键词触发（`ulw`/`ultrawork`）与目录式预设投递一并退役。
- **M7 LSP / comment-check（v2）**：计划中。
- **M8 团队模式（v2）**：**不建议自研**——上游已有 Agent Teams（成员 / 共享任务板 / 邮箱，见 `docs/value-assessment.md` §3）。

v2 候选（已定稿未开工，见 `docs/known-issues.md` 的 P3 表）：模式 B（Planner 预设）、模式 C（Advisor 预设）、delivery-gate 的 verify 模板库、UI 旗舰（Chat Node / turn-tail 状态条）、`playbooks/` 上手层、skills 池扩充、10 篇提示词的逐条实驱验证。

## 许可证

MIT

