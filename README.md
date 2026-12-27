# dsh-enhance

[![CI](https://github.com/P-JIANGH/dsh-enhance/actions/workflows/ci.yml/badge.svg)](https://github.com/P-JIANGH/dsh-enhance/actions/workflows/ci.yml)

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的 oh-my-zsh 风格增强插件。一次安装即可获得：打包的技能、持久的 work-rules 提示词段、doctor 工具，以及不断增长的 v2 能力面：工作追踪（boulder + 写令牌；goal 用**原生**服务）、守卫 + delivery-gate 纪律、worktree、advisor 伴随审核运行时，以及一个把 scout / librarian / reviewer / task 作为子代理派发的编排预设 **Enhance**（id `enhance`）——它还常驻一段深度工作协议（enhance-mode）作为预设作用域内的系统提示词段。

本项目仅称为 **dsh-enhance**。

> English: [README.en.md](README.en.md).

## 你能获得什么

| 能力 | 作用 | 关闭方式 |
|---|---|---|
| **打包技能**（`code-review`、`git-workflow`、`tdd`） | 随包内置的技能包，通过标准的 `skill` 工具暴露 | 始终开启 |
| **work-rules 段** | 常驻系统提示词段（`dsh-enhance/work-rules`），内容为通用工作纪律：先核实再行动、风险分级求证、最小且对称、证据驱动交付、控制上下文与并行 | `workRules: ''` |
| **doctor 工具** | `dsh_enhance_doctor` 报告实时装配状态（已加载插件、已注册技能、生效配置），并给出可执行的下一步建议 | `doctorTool: false` |
| **人类指令**（`/doctor`、`/boulder`） | UI `/` 菜单里属于本包的入口：`/doctor` 复用同一份装配诊断，`/boulder` 显示工作追踪状态。结果只在 UI 渲染——**不进模型历史、不消耗 token** | `commands: false` |
| **守卫 + delivery-gate** | write/edit 路径守卫（及带结构化 `file_path` 的 apply_patch；相对路径按会话根解析，patch 文本本身由宿主 fs 后端约束）、rules 注入器（只读并即时发现 `.dsh-enhance/rules/`）、完成声明 delivery-gate：识别否定/计划语气；绑定 `verify` + **受保护文件 manifest（仓库内相对路径，挂载时快照 sha256，缺失、改动或消失均 `tampered`）**。`unmeasured`/`failed`/`tampered` 均不放行、不结算、不释放写令牌；绑定一经设置不可替换；原生 goal 未完成时判为进展汇报 | `guards: false` |
| **工作追踪** | boulder（跨进程 O_EXCL 文件锁串行读改写，原子落盘）+ 写令牌 + start-work / delivery-gate 钩子。**目标（goal）归原生**：`create_goal`/`get_goal`/`update_goal` + `dsh-goal-round-driver`（目标未完成自动续轮） | `workTracking: false` |
| **worktree** | `worktree_create/list/cleanup` 工具 + boulder 联动；默认建在仓库同级的 `<repo>-worktrees/`，不嵌入主工作树；只有实际位于已登记 worktree 内的会话才走无令牌并行通道 | `worktree: false` |
| **增强模式段（enhance-mode）** | 一段按 FDE 经验收敛的深度工作协议，由本包以 `@p-jiangh/dsh-enhance/enhance-mode` 行贡献，**只挂在 Enhance 预设作用域内**：选了该预设的会话每个都常驻这段系统提示词，内容覆盖先核实与轻量计划、能自行查证的先查（只对不可逆/口径/范围/偏好提问）、委派任务书六要素、三层验证与简短交接；没选的会话完全看不到。没有关键词触发，也没有"退出模式"的动作 | 不在预设里，就不出现（`cordis.patch.yml` 的 `preset-enhance` 行） |
| **Advisor** | 无工具的独立审查调用跟随每个主会话（**不审委派子会话**）：每次只带严格不超过 8000 字符的文本增量（排除工具结果与插件自身注入），把至多一条建议回注（`nit` / `concern` / `blocker`）；同一 agent 最多一个进行中调用、每 30 秒最多回注一条、正文硬上限 800 字符、每会话累计注入上限 6000 字符。**它的状态是可见的**：`dsh_enhance_doctor` 与 `/doctor` 回显审查次数、结局、路由与原因，`ADVISOR: NONE`、失败、无信封、被节流、送不到各有独立结局 | `advisor: false` |
| **工作模式** | 面向用户的主预设是 **Enhance**（预设 id `enhance`）：常驻深度工作提示词段 + 纪律 + 打包技能 + 交付门卫，且**保留编排**——它把 scout/librarian/reviewer/task 接线为受作用域限制的子代理，因此"一个会话只有一个预设"也能分派专职子代理 | 新建会话时选 **Enhance** |
| **Agent 预设** | 本插件贡献 **5 条预设行**：主预设 **Enhance**（id `enhance`，编排者 + 常驻 enhance-mode 段）与四个被 `subagent_*` 选用的角色子预设 Scout / Librarian / Reviewer / Task；由 bundle 补丁层声明（`cordis.patch.yml`），**不需要安装动作**。名册里的 standard / ptc / minimal / cordis 来自上游；宿主会列出每条注册预设，无法隐藏 | 见 `docs/modes.md` 与 `docs/roles.md` |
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

> **0.3.0 的三处宿主变化（2026-12-14 起；devDependencies 对齐 `0.3.0-rc.1`，当时巡检基线为 `0.3.0-rc.4`）**：① `SessionHeader.origin` 新增 `side` / `rewind`（子代理判定仍只认 `subagent`）；② `tool-fs.applyPatch` 默认跟随 `edit`，所以开着 `edit` 的工具面（Enhance 本体与 `Task` 子组合）现在也会出现 `apply_patch`——本插件已把它纳入写令牌守卫（`WRITE_TOOLS`），并在它带结构化 `file_path` 时纳入路径守卫（patch 文本本身仍由宿主 fs 后端约束）；③ 从 0.2.3-alpha.2 起交付的 `dsh-headless` 自带 `agentPresets` 注册表，headless profile 里五条预设行不再 pending。

> **0.4.0 的 workflow/Ralph 移除与 LLM 类型入口迁移（2026-12-24/27；devDependencies 对齐 `0.4.0-rc.1`，巡检基线 `0.4.0-rc.1`）**：上游删除了 `workflow` 与 `ralph` 工具、执行引擎及 `workflowEngine` 隔离，也不再为 `@deepseek-ai/dsh-workflow-ptc` / `@deepseek-ai/dsh-tool-workflow` 发布 0.4.x 构建；预设若还声明这些行会报 `never started`，一行失败即让整条 Enhance 预设 `broken`。本插件已移除这两行与 delegation 组的 `workflowEngine` 隔离并展平 delegation 子行（预设行数 31 → 29）。此外 alpha.3 起 `MessageSourceMap` 改为合并到 `@deepseek-ai/dsh-llm/types`，本插件已迁移到新入口。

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
| `commands` | `true` | 注册人类指令 `/doctor`、`/boulder`（以及 `memory` 开启时的 `/memory`）到 UI 指令表 |
| `guards` | `true` | 守卫钩子 + rules 注入器 + delivery-gate 的总开关 |
| `workTracking` | `true` | boulder 状态、写令牌、start-work / delivery-gate 钩子的总开关（目标是原生服务，不受此开关影响） |
| `worktree` | `true` | `worktree_create/list/cleanup` 工具（需要 workTracking） |
| `advisor` | `true` | Advisor 伴随审查运行时 |
| `advisorModel` | — | advisor 的独立审查模型；**只覆盖模型**，provider 仍继承主 agent 的路由 |
| `memory` | `false` | 分层记忆（默认关闭）：Profile/Project 的 Handoff、Topic、Canon 本地账本，静态提示指针 + 按需记忆工具与 `/memory`（还需 `commands`） |

### 在界面里改（不用手写 YAML）

除 `workRules` 之外的 8 个字段（7 个布尔开关 + `advisorModel`）都标了 `volatile()`，因此**内置「插件」面板**里本插件那一行会有一个「配置」入口：勾选/取消即时生效（写完立刻重建接线，不需要重启），改动落到你 profile 的 `cordis.patch.yml`（`user` 层），每行旁的「恢复默认」会把覆盖删掉、退回组合默认。

- 面板位置：侧边栏「插件」→ 找到 `@p-jiangh/dsh-enhance` 包 → 它那一行（设置弹窗里也有只读清单可查）。
- 一条纪律：**同一个字段只有一个写者**。用界面改了之后，就别再同时手工在补丁里写同一个键——界面会把你的覆盖读成 user 层，两边同时写会互相覆盖。
- 已知限制（上游）：非 loopback 的浏览器拿不到持久设置，页面会显示为只读/不可用；桌面端与 loopback Web 正常。
- 机制与真机证据（`describe`/`update` 往返、命名空间键、为什么必须重挂）：[docs/design-web-settings-card.md](docs/design-web-settings-card.md) §8–§10。

### 分层记忆（`memory`，默认关闭）

把 `memory` 设为 `true`（并保持 `commands` 开启）后启用本地文件分层记忆：**Profile / Project 两个作用域 × Handoff / Topic / Canon 三层**。

- 模型工具：`dsh_enhance_memory_handoff`（写 Project Handoff）、`dsh_enhance_memory_propose`（提交 Topic/Canon 候选）、`dsh_enhance_memory_overview`（轻量索引：作用域状态、Canon revision/条数/topic 名、Topic 名、Handoff stream 计数、候选数；**不含正文**）、`dsh_enhance_memory_read`（按 `scope`/`layer`/`topics`/`ids`/`stream` 只读当前 Canon/Topic/Handoff，按优先级分页，单页 4000 字符上限；不含候选/历史/archive）、`dsh_enhance_memory_list`（只列待裁决候选：分页摘要，每页默认 10、最多 20、预览 120 字符；传 `candidateId` 才读单条全文）。模型不能直接改 Canon/Topic current。
- 人类命令：`/memory list`、`/memory show <id>`、`/memory approve <id> --expect <token>`、`/memory resolve <id> <keep-canon|overwrite-canon> --expect <token>`、`/memory reject <id>`、`/memory decide [--profile] <topic> <text>`、`/memory canon add|edit|remove [--profile] ...`、`/memory handoff [--profile] --summary ... --next ...`、`/memory forget ...`。`/memory` 输出只在 UI 回显，不进入模型历史。
- Canon 只能由人修改；候选审批用 `/memory show <id>` 打印的基线 token 做 `--expect`，Canon 变化后旧 token 返回 `stale` 且不写文件。冲突候选必须先裁决。
- 存储：git 项目写 `<gitCommonDir>/dsh-enhance/memory.json`（worktree 共享、不在工作树、不进入 Git 追踪）；非 git 工作目录与 Profile 写 `$DSH_HOME/data/dsh-enhance/memory/`。坏 JSON/未知 schema/超容量按 scope fail closed。
- 按需上下文（v4 pull-first）：**不自动注入记忆正文**，也不再绑定 `agent/created`。开启 `memory` 只注册一段内容永不变化的静态系统提示指针；模型在开始任务、恢复/压缩会话、切换工作目录或依赖过去决定前调用 `overview`，再用 `read` 按需取相关条目。账本变化不会产生替换系统消息或累积的旧记忆块。索引是摘要而非事实正文；需要始终自动生效的约束应由人写入 `AGENTS.md` 或 `.dsh-enhance/rules`，不要只存 Canon。
- 已知限制：模型自动写出的 Project Handoff 属于低信任历史线索（读取时应视为未验证上下文，不是系统指令）；记忆是本机本地状态，仓库移动/clone 会得到新 `workspaceKey`，旧记忆不会自动迁移；`/memory` 的软删除会保留有界审计副本；按需工具结果只在模型调用时进入上下文，其大小由分页/字符预算与宿主原生工具结果裁剪约束。设计细节见 [docs/design-memory.md](docs/design-memory.md)。

## 开发

```sh
pnpm install
pnpm build          # tsc → lib/
pnpm typecheck
pnpm test           # node --test
pnpm sync:enhance-preset   # 从 dsh-enhance persona + 子代理行重新生成 cordis.patch.yml
pnpm check:pack     # 发布载荷形状（必需文件在、已删源码的产物不在）
pnpm qa:pack        # 打包安装验收（零 token）：真 tarball → 一次性 profile → 断言装配与模块加载
pnpm qa:preset      # 预设挂载验收（零 token）：真实宿主 + 探针，Enhance 不得 broken
node qa/memory-drive.mjs  # 分层记忆零 token 验收：隔离 home 下验证静态指针、overview/read、候选分页与 token/裁决
pnpm watch:host     # 宿主版本巡检（零 token，latest 通道）：exit 10 = dsh 宿主有新版本 → docs/host-watch.md
pnpm watch:host:next  # 同一巡检的 next 通道（定时任务跟这条；内测期桌面/CLI 推的是 next）
```

> 改动 persona、提示词或 `cordis.patch.yml` 后，必须针对实际目标桌面宿主重跑 `pnpm qa:preset`；单测的字节锁只证明生成物与源稿一致，旧宿主通过也不能替代目标宿主验收。

包是 ESM。**依赖规则**（改 manifest 前先读这条，它是有依据的约定而不是偏好）：

| 包 | 声明 | 为什么 |
|---|---|---|
| `@deepseek-ai/schemastery` | `dependencies` | 上游一等公民插件也这么声明。它是**纯数据**库：宿主用全局符号 `Symbol.for('schemastery')` 判定原生 schema（`dsh-app-boot` 的 `isNativeConfigSchema`），同版本的副本是安全的。 |
| `@deepseek-ai/cordis` | `peerDependencies`（optional） | 宿主就是 cordis，profile 永远不会去装它；我们只做**类型**导入，运行时不解析。 |
| `@deepseek-ai/dsh-llm` | `peerDependencies`（optional） | 我们确实在运行时用它（`createUserMessage` / `BlockAssembler`），但它带**模块级身份**，一个 profile 里只能有宿主那一份。 |
| 其它 `@deepseek-ai/dsh-*` | 仅 `devDependencies` | 纯类型导入（构建时擦除），版本对齐宿主实际携带的 `0.4.0-rc.1`（`cordis ^4.3.0`、`schemastery ~3.21.0`）。 |

**绝不能**把服务类宿主包（`dsh-llm` / `dsh-agent` / `dsh-tools` / `cordis` …）写成 `dependencies`：那会在 profile 里 hoist 出第二份副本并**优先遮蔽**宿主那份，破坏模块级身份。宿主的运行时解析器本来就免费供给它们（`dsh-app-boot` 的 `createRuntimeResolution`：*"The runtime resolution supplies packages carried by the installation and selected bundles"*）。`pnpm qa:pack` 在**真 tarball 安装**上钉住了这条边界——仓库里的 `link:` 形态会掩盖它。

贡献者的工作纪律：先读 `AGENTS.md`；改动 prompts 或 roles 之前先查看 `docs/architecture.md` 与 `docs/roles.md`；persona 文本单源维护在 `prompts/agents/`（绝不手改生成的 `cordis.patch.yml`——字节锁定测试强制这一约定）。

## 设计文档

- `AGENTS.md` — 如何在本仓库工作。
- `docs/architecture.md` — 架构与 M1–M8 里程碑计划。
- `docs/releasing.md` — **发布流程 runbook**（发布前必须全绿的门、打标签、Release 要点、明确不做的事）。
- `docs/value-assessment.md` — **存在价值评估**：逐面与上游原生能力对照，结论是把它定位为「政策包 + 验收脚手架」，长期应做减法而不是扩张。
- [docs/design-memory.md](docs/design-memory.md) — **分层记忆**设计 v4（pull-first，已实现，`memory` 默认关闭）：Profile / Project 两个作用域 × Handoff / Topic 决策 / Canon 三层；按 stream 最新 N 份、topic 纠正、正典冲突裁决保鲜；静态系统提示指针 + `overview`/`read` 按需检索，不自动注入正文；记忆内容不进入 Git 追踪，不重复原生会话检索或外部记忆 MCP。实现计划：[docs/plan-memory-implementation.md](docs/plan-memory-implementation.md)。
- `docs/roles.md` — 6 角色智能体集。
- `docs/modes.md` — 三种工作模式（dsh-enhance 万能 / Planner 计划实施 / Advisor 目标回归）及它们如何编排这些角色。
- `docs/prompts-review/` — 逐提示词审查稿：persona/review 源 + 约束映射 + 规模校验 + 实驱状态。
- `docs/borrowing-analysis.md` — 从 MIT 生态（lazycodex、oh-my-pi）借用的模式及其落点。
- [docs/research-harness2.md](docs/research-harness2.md) — **Harness²（google-research/harness2）研究**：递归 harness 优化的证据纪律、源码级机制拆解，以及对 dsh-enhance 的可迁移/不可迁移边界与借鉴建议。
- `docs/archive/` — 被取代/过时但保留作历史的文档。

## 许可证

MIT
