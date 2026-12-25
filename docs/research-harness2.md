# Harness² 研究：递归 harness 优化的证据纪律，以及对 dsh-enhance 的借鉴边界

> 调研日期：2026-12-24。外部对象：[google-research/harness2](https://github.com/google-research/harness2)（[GitCode 镜像](https://gitcode.com/GitHub_Trending/ha/harness2)），Apache-2.0，论文 [arXiv:2610.14224](https://arxiv.org/abs/2610.14224)。
>
> 源码快照：GitCode 镜像 `main` 的浅克隆 HEAD 为 `1cfe254e8d25b15f37048c3730134686abe60335`（2026-10-13，“Fix arXiv link”）；查询时 GitHub 上游 `main` 为 `6868817518876de8fd170c6a8354daca273b6191`（2026-11-02，`pushed_at` 同日），镜像落后于上游。本文行号均来自镜像快照的本地源码，不把未读的上游后续提交当作证据。
>
> 本仓库侧快照：当前工作树（分支 `host-upgrade/0.4.0-alpha.1`），其中分层记忆实现尚未提交。本文只新增研究文档，不改变运行时行为，也不把文中的借鉴建议当作已实现结论。
>
> 方法与限制：精读 harness2 的 README、`core/`、`substrate/`、`schedule.py`、`proposer.py`、`config.py` 与测试，并逐条对照本仓库文档和已接线源码（详见 §6）。**没有复现论文增益，也没有跑通真实 benchmark**：本机是 Windows，项目声明 POSIX-only、要求 Python 3.12；实际尝试的单测与零凭证 demo 均因缺少 `fcntl` 失败（§4.4）。下文区分「源码事实」与「分析/建议」。

## 1. 结论先行

1. **Harness² 是研究型方法框架，不是 DSH 插件或生产运行时。** 模型权重固定，它把模型外面的 prompt、guardrails、memory、skills、subagents、scripts、plugins 当作可编辑的 harness；优化的是 harness 而不是模型权重。论文报告的是三个专业 benchmark 上特定模型/配置的单步增益，不能外推为「装上就能提效」。
2. **对我们最有价值的是三条证据纪律，而非它的多 rollout 机器：**
   - 每个 harness 修改必须追溯到具体轨迹时刻；反复出现的失败强于单次偶然，单候选单 rollout 是弱证据；
   - **盲选通常只比较最终交付文本、不比较来历**；唯一例外是 benchmark 设 `state_deliverable` 且没有可用交付文本时，回退展示候选自身轨迹（§3.3）。不把「采用」当成修改有效的证明；
   - 反思必须区分「这次采用」与「哪一个修改造成了行为变化」，允许 `confounded`，宁可不写经验也不编造归因。
3. **本仓库已有的安全边界比 harness2 更保守，应保留而不是替换。** 交付门卫与 `boulder_complete` 对 `unmeasured`/`failed`/`tampered` 不结算、不放行且不主动释放写令牌（生命周期清理、死进程或超时接管仍会释放/替换令牌，§5.1）；分层记忆的 Canon/Topic 只能由人直接写入或批准生效，模型只写 Project Handoff 或候选。Harness2 的 library 会在采纳后**自动**写入未来任务会读的「经验」，没有人工批准，也没有形式化的事实校验；这不是本仓库应该照搬的部分。
4. **建议的借鉴顺序：**
   - P1（若接线计划中的独立 reviewer 二层审查）：使用**产物化证据包 + 产物中心清单**，不让实现者的完成声明进入审查前提；
   - P2（只有确实要做「经验/教训」记录时）：借用它的结构化归因字段，但只作为候选、保留人工审批，不自动晋升 Topic/Canon；
   - P3（可做在 QA，不进运行时）：借用账本的「精确数量 + 显式指纹 + 缺失不通过」不变量增强零 token 验收。
5. **明确不采纳：** 运行时自动改写 harness、自动经验库、按启用模式对每任务发起 `4×k` 量级逻辑 rollout 的成本模型、跨 harness 抽象层、无网络限制的执行器。它们与本仓库「政策包 + 验收脚手架」的定位和宿主边界不符（[value-assessment.md](value-assessment.md)）。

## 2. Harness² 是什么：定位、对象与分层

### 2.1 概念与两个递归层

README 的定义：harness 是模型之外让 agent 能工作的系统（提示词、工具、记忆、技能、编排等）；harnessing 是优化这个系统（harness2 `README.md:19-25`）。它保持模型权重不变，连接两层递归（`README.md:27-33`）：

- **任务级递归**：对当前任务执行对比式的 **Propose–Probe–Compose**：提出修改、在同一任务上探测候选修改的实际执行结果、根据执行间的行为对比合成新 harness，不用标准答案反馈。
- **Harnessing 级递归**：采纳后，把采用的 harness 和有证据支持的教训写入按领域持久化的改进库，供后续任务参考。

### 2.2 八类可编辑组件与实际 substrate 表面

README 把可编辑内容分为八类：system prompt、guardrails、memory、tool guidance、subagents、skills、scripts、plugins（`README.md:68-73`）。**源码并不把八类做成八个统一对象**；它按 solver substrate 的文件表面建模：`SurfaceSpec` + 允许路径的正则 + 每个 substrate 的校验（`harness2/core/tree.py:41-60`、`harness2/core/tree.py:336-390`）。实际允许面：

| README 概念组件 | OpenCode（`oc`，默认执行器） | Codex（`cx`，`--substrate cx`） |
|---|---|---|
| system prompt / guardrails / memory / tool guidance | 四个 always-on 文件：`systemprompt.md`、`guardrails.md`、`LongTermMEMORY.md`、`tool_descriptions/tool_guidance.md` | 单一 always-on `AGENTS.md` |
| skills | `skills/<name>/SKILL.md`（可带 skills 下的脚本） | `.agents/skills/<name>/SKILL.md` |
| subagents | `sub_agents/<name>/AGENT.md`，要求 frontmatter `mode: subagent` | `sub_agents/<name>/AGENT.md` |
| scripts | `scripts/<name>.py` | `scripts/<name>.py` |
| plugins / 中间件 | `plugin/<name>.ts` | `.codex/hooks.json` 生命周期 hooks；没有 plugin 目录 |

依据：`harness2/substrate/opencode.py:42-88`、`harness2/substrate/codex.py:39-103`。两侧约束并不相同：OpenCode always-on 上限 24,000 字符，Codex 为 8,000；后者还会拒绝空 `AGENTS.md`；skill 名、描述、触发句、脚本可编译、hooks JSON 结构都各有校验。对 dsh-enhance 的含义是：**「可编辑 harness」是 substrate 定义的文件/钩子表面，不是一个可以跨宿主直接搬用的中立格式**。

### 2.3 三轴分离：method / substrate / benchmark

`harness2/core/spec.py:15-19` 把 method（递归、提示词、选择、库）、substrate（agent 框架）与 benchmark（任务和适配器）分开。benchmark 适配器接口在 `harness2/core/spec.py:201-250`：核心是任务枚举、domain、任务提示、执行一次 rollout、是否交付、可读轨迹、基础 harness、树校验与后置评分；协议中任务源文件、逐文件产物提取（或仅文件名）等是可选能力。

关键边界：方法看到的 `RunView` 是运行结果摘要（label、run_id、run_dir、ok、delivered、cost_usd、wall_s、error），**不携带分数**（`spec.py:176-187`）；`BenchPrompts` 对六个可见文本字段（work、inv_levers、dom_levers、yardstick、domain_guidance、selection_checks）做禁用词检查，含 benchmark/evaluation/grader/rubric/score（`spec.py:89-127`），防止把评测口径写进给模型的工作说明。评测适配器的具体实现（JobBench、LAB、WorkBuddy-Bench）可以有各自数据、依赖和沙箱形态（README `docs/BENCHMARKS.md` 概述），但这些细节不是本文借鉴重点。

## 3. 方法机制精读

### 3.1 主链：候选、探测、合成、选择、反思

一次任务的主流程（`harness2/core/recursion.py:343-449`、`452-566`；`harness2/core/schedule.py:566-666`）：

1. 用未修改的基础 harness 跑 `k` 次共享参照 rollout（`base1..basek`）。
2. 每个模式独立做任务级递归：
   - **Parallel（`agg`）**：基于共享参照证据独立提出 `k` 个通用维度（INV）与 `k` 个领域维度（DOM）候选 harness；每个候选执行一次探测 rollout；然后 `k` 个独立合成者（`agg1..aggk`）读取完整候选池证据，各合成一个最终 harness；每个最终 harness 执行一次 rollout。
   - **Sequential（`seq`）**：做 `k` 轮。每轮围绕当前 checkpoint 提出 `inv_t` / `dom_t` 两个候选，探测 rollout；合成者结合基础证据、本轮候选和全部更早轮次，产生 `c_t`；`c_t` 的 rollout 成为下一轮的在策略证据，也是最终候选之一。
3. **选择**：从该模式恰好 `k` 个 finals 中选择一个提交（`selection_pool` 只收 `agg1..aggk` 或 `c1..ck`，`selection.py:93-111`）。
4. **采纳后反思**：在配置了该模式的 library 且选择成功时，反思整个任务记录，产出至多一条经验；符合字段要求的经验才写入 domain library（`selection.py:402-505`、`schedule.py:529-563`）。
5. **后置评分**：独立于方法，对选中的 submitted run 评分（§3.5）。

每一步的候选、harness、证据目录都落在任务工作目录，名称是确定的。`_run_stage` 对无效提案给一次带拒绝反馈的重试（`STAGE_ATTEMPTS=2`，`recursion.py:36`、`135-251`）；仍失败则回退到 fallback 树并把该阶段标为 `fell_back`/`kept_base`，不当作成功编辑。

**预算账本的口径。** `Ledger` 是**每模式**一本，断言 `R = 4×k` 次 rollout（`k` base + `2k` 候选 + `k` finals）与 `P = 3×k` 个逻辑递归 session（`2k` 提出者 + `k` 合成者），并先拒绝重复 label 再检查数量（`harness2/core/ledger.py:26-33,89-113`）。共享 base 只实际执行一次（`schedule.py:619-626`），但每个启用模式的 `Ledger` 都重新登记这 `k` 条（`recursion.py:359-361,468-470`）：CLI 默认单模式（`cli/_common.py` 的 `MODES_DEFAULT="parallel"`）是 `4×k`；同时启用两模式时，两本 Ledger 合计 `R=8×k`，实际唯一逻辑 rollout 为 `k + 2×(2k+k) = 7×k`、session 为 `6×k`。这是**递归阶段的逻辑阶段账本**：底层重试记在该条目的 `attempts` 里；选择和反思的 proposer 调用不进入这个 `Ledger`，它们另记在 `Selection.usd`（`selection.py:332-349,481-486`）。因此不要把它当作全流程原始 API 调用数或总账单。

### 3.2 证据树：模型读文件，不靠摘要转述

上下文不是把轨迹拼成一个大 prompt，而是写到磁盘的目录树，prompt 只给布局指针与任务说明（`harness2/core/context.py:15-26,60-102,521-546`）：

```text
context/task.md                  任务原文（不含评分标准/期望输出）
context/source/                  任务提供的源材料（按 leak_globs 过滤）
context/decisions/               上一阶段每轮的编辑/合成说明
context/rollouts/<label>.md      完整轨迹；按单条 observation 截断，但保留全部事件
context/deliverables/<label>/    每个 rollout 实际产出的文件（或只有文件名清单）
context/harness/                 当前可编辑 harness 树
context/pool/<label>/            候选 harness + rollout（合成/选择阶段）
context/library/                 本领域更早任务的经验库
```

`build()` 的约束值得注意：完整轨迹不按 prompt 预算裁剪；文档明确单条 observation 内的显式截断标记是渲染器自己的标记，不是 solver 行为，模型不得据此诊断 solver。传入 rollouts 但**没有任何一条**轨迹可渲染时会抛明确错误，不会拿空上下文继续；部分轨迹渲染失败仍记录在返回值的 `failed` 中并继续（`context.py:171-175`）。产物模式可由 benchmark 设为 `names`（只给文件名），避免依赖或泄露。

提出者的核心纪律写在 `prompts.py:858-877`：**每个编辑必须追溯到一个轨迹时刻**；优先顺序是（1）不同 rollout 之间的分歧（说明模型已能做到，只是缺指令），（2）反复出现的具体失败，（3）轨迹中可见但尚未实现的风险；不要修已经做对的，不要复述 harness 已经清楚写出的指令。合成阶段提醒：基础集的重复失败才是基础 harness 的属性，单个候选只有一次 rollout，其成败是弱证据；会把 rollout 弄成空产物的编辑视为不安全，除非其余证据压倒性支持并在 notes 说明理由（`prompts.py:925-931,893-961`）。这是「有证据的修改」的具体操作化，而不是口号。

防泄漏是**绊线**而非安全隔离：`assert_no_leak_paths` 用 benchmark 提供的 glob 匹配文件名（`context.py:399-416`）；`assert_no_grader_verdicts` 扫描硬编码的判分标记字符串/名称（`context.py:419-518`）。README 自己警告：所有 benchmark 公开，JobBench 的 `RUBRICS.json` 可被联网执行器抓到，发布版不限制网络，Codex 运行还关闭 sandbox；需要在网络层（egress/DNS）限制（`README.md:166-171`、`docs/EXPERIMENTS.md:93-109`）。这些检查只能拦住已知路径/标记，不能替代权限与网络隔离。

### 3.3 盲选：比较交付文本，带状态型回退

`run_selection` 的池子只包含模式 finals，不含基础参照；候选先按「`ok` 且 `delivered`，能渲染非空交付文本」过滤（不满足、产物为空或渲染异常都记入 `dropped`）。例外是适配器设了 `spec.state_deliverable` 且首轮池为空：此时改用候选自身轨迹，作为匿名候选文本写入选择上下文，并在 Selection 记 `evidence="trajectory"`（`selection.py:114-153`）。WorkBuddy 三个 subset 的 spec 都设 `state_deliverable=True`（`benchmarks/workbuddy.py:653-668`），resume 也识别这条证据路径（`schedule.py:398-402`）。候选 ID 是 `A..Z/AA...`，顺序由 `sha1(task_id|k|mode)` 确定性洗牌（`selection.py:71-76,183-219,268-357`）。

选择提示词在普通文件交付路径下要求：选择者只看到 `context/task.md`、源材料、匿名候选产物，**看不到产生它的 trajectory 或 harness**，不要依据听起来是否扎实。但这是提示词与常规上下文构造，不是代码强制不泄漏轨迹：`state_deliverable` 回退时传入的 artifacts 就是候选自身轨迹（`selection.py:134-152,288-305`）。检查顺序是交付齐全 → 形式符合要求 → 对照源材料核实主张 → 内部一致性 → 可操作性 → 无占位符/未完成（`prompts.py:1040-1102`）。常规交付文本路径下，这减少了身份/口才偏差，但判断的是**成品质量**，不是过程正确性；一旦走 `state_deliverable` 回退，选择器读的就是候选自身轨迹，成品与过程的分离被削弱，而且这是候选自己生成的记录，不能当成独立的执行证据。

失败语义同样重要：

- 没有任何候选产物时选择 `ok=False`，不编造一个成功。
- 选择器调用/格式失败时 `_fallback` 在 `finals` 池下挑排序后的第一个 final 并设 `fallback=True`，但**不把 `ok` 置真**（`selection.py:237-252,343-357`）。于是 `schedule` 记录错误、任务为 partial，不反思不入库，`judge` 也跳过失败选择（`schedule.py:550-563`、`core/judge.py:90-143`）。
- `k=1` 时 `run_one_mode` 走 `trivial_selection`（`schedule.py:513-528`、`selection.py:360-399`）：只有一个 final，**不调用选择器**，只要该 final 通过 `_render_pool`（有非空交付文本，或命中 `state_deliverable` 轨迹回退）就直接提交。也就是说 `k=1` 的成本和速度优势，换掉的是多候选盲选信号；这条路径的正确性依赖 composer 与后续库，而不是选择比较。

### 3.4 反思与经验库：采用 ≠ 修改有效

`reflect_adoption` 只在有该模式经验库且选择 `ok` 时运行。它再次构造完整证据树（所有候选轨迹、决策、被采用 harness 与基础 harness 对比、候选池），写 `adoption.json`（匿名 ID 到 rollout label 的映射），再让 proposer 做 `_distil`（`selection.py:402-505`）。反思提示词里最值得抄走的是它的谨慎（`prompts.py:1105-1163`）：

- 选择是在 harness 隐藏时比较产物，「哪个产物看起来最好」不代表「哪个修改起了作用」；被拒候选中的修改也可能改善行为，被采用候选中的某个修改可能毫无贡献。
- 要求对每个改动组件写行：组件、候选、实际改了什么、观察到的执行差异、verdict；verdict 包含 `helped` / `hurt` / `no observed effect` / **`confounded`**。一次 rollout 或同时改多个组件而无法隔离时优先写 `confounded`；基于 `confounded` 行得出的经验只能是猜测，应缩小到记录真正支持的范围或写 `NO_ENTRY`。
- 至多一条可迁移教训 `cue`（情境形状，不是本任务事实）/ `lesson`（可执行、可检查、点名组件）/ `evidence`（引用的 edit 行与执行对比）/ `confidence`。采纳本身从不证明修改有效。

**但代码层只校验三个键非空，不校验语义或完整结构。** `_distil` 解析 `<experience>` 中识别的 `cue/lesson/evidence/confidence` 行，仅要求 `cue/lesson/evidence` 为非空（`selection.py:487-505`）；`confidence` 可缺省且不查枚举，`<edits>` 整块可缺省，行长度、编辑行、verdict、`confounded` 都没有校验。`library.add`/`has_experience` 也只看这三个键为非空字符串（`library.py:43-47,106-152`）。「confounded 不能支撑教训」「采纳不是因果证据」由提示词约束，无法由这些断言证明；也没有人工审批。

库的结构（`library.py:58-181,215-222`）：

- 每个 **(mode, domain)** 一份独立库，目录层级为 `<library_root>/<mode>/<domain>/harnesses/<slug(task_id)>`（`schedule.py:686-715`、`library.py:58-181`）。helper 层的 `library_root_for` 接受 `tag` 并把 `-{tag}` 拼入 variant（`cli/_common.py:75-88`）；更底层的 `root_for` 另有独立的 `tag` 分支，`tag` 非空时直接返回 `<base>/<benchmark>/<tag>`、忽略 k/variant（用于显式跨 run 共享），无 tag 时才拼 `k<k>[-variant]`（`library.py:215-222`）。但当前 `run_sweep` CLI 没有 tag 参数、调用时硬编码 `tag=""`，所以实际 CLI 只按 benchmark、substrate、k、seed 以及 mode/domain 隔离（`cli/run_sweep.py:148,168`）。每个任务追加的是**完整被采用 harness 树 + `EXPERIENCE.md`**（模型输出含为什么选它、edit 行、经验字段、confidence 时才保存这些字段；入库硬条件见上）和重新生成的 `INDEX.md`。
- `run_domain` 在执行第 i 个任务前只保留 `task_ids[:i-1]` 的条目（`schedule.py:669-733`、`library.py:90-104`），因此库只含本 domain 更早任务；同 domain 任务严格串行，不同 domain 可并行且互不共享库。
- 库不靠时间衰减；条目不设 TTL，也不会自动升级为编码/工具的改动。所谓 harnessing-level recursion 在实现里是这份任务局部经验库进入后续任务上下文，不是训练或参数更新。

**风险判断：** 由于自动写入、无人工批准且语义只靠提示词，library 是不应直接移植到生产插件的高信任通道。Harness² 是研究环境（公开 benchmark、可重置运行、无持久用户数据）；dsh-enhance 在用户真实仓库里改变规则与验收，不能假设同一风险可接受。

### 3.5 运行契约、缓存与评测分离

- **身份与恢复**：CLI 在 namespace 下写 `config.json`，包含 `METHOD_VERSION`（当前 2）、executor/improver/judge 模型、Vertex project/region、judge endpoint、executor endpoint、split、任务列表、max_tasks、domains、seed；已有且不同就拒绝复用目录（`cli/run_sweep.py:209-235`、`config.py:23-26`）。`run_task` 只有在已有 `summary.json` 是 `ok`、本次请求的每个 mode 及 selection 都 `ok` 且有 chosen label 时才走 resume；还会验证选中 run 目录、产物仍可渲染、适配器可选的 `artifacts_intact`、harness 树仍在、已存 fingerprint 一致；否则重跑（`schedule.py:350-421,601-665`）。跳过任务会从有效 selection 恢复库条目（`schedule.py:201-236`）。
- **完成标记**：rollout 完成后才写 `.adapt_complete`（version、run_id、harness 指纹等）；指纹覆盖 harness 树文件内容，忽略 `__pycache__`/`.pyc`/`.DS_Store`。仅有产物目录存在不算完成，复用还要求指纹匹配（`core/runmark.py:41-115`）。这跟本仓库记忆/门卫的摘要与哈希思路同源，不是新发明。
- **proposer 调用**：`Proposer` 支持 `opencode` 与 `claude_cli` 两通道；每次调用把 context 拷进临时目录、用通道 CLI 运行，`attempts=2` 是总共最多 2 次尝试（含一次重试）；递归阶段另设 `STAGE_ATTEMPTS=2`，每次调用再以 `max_attempts=TRANSPORT_ATTEMPTS=2` 限制传输尝试（`proposer.py:95-99,126-208`、`recursion.py:36-37,180-203`）。能返回成本的失败尝试计入 `spent_usd`：若后续尝试成功，累计金额并入成功 `Reply.cost_usd`；若所有尝试耗尽，则随 `ProposerError.cost_usd` 抛出；超时等费用未知的尝试无法计入。缓存键是 label、mission、system、解析后的 context 目录路径与该目录文件内容的哈希；**不含模型/通道/effort，也不校验复用 workspace 的内容（只要求目录存在）**（`proposer.py:313-390,507-534`）。仅在配置 `audit_dir` 时写审计：mission/response/meta 落盘，system 仅非空时落盘，workspace 仅 `harvest` 时保存（`proposer.py:313-387`）。OpenCode 通道只允许 cwd 内的 external directory 并隔离 XDG 数据目录（`proposer.py:267-274`）；但这不等于网络或系统级沙箱，Claude CLI 通道甚至直接带 `--dangerously-skip-permissions`（`proposer.py:214-222`）。
- **评测与方法隔离**：`core/judge.py:15-19` 明确「方法核心不 import 本模块」。`judge_selections` 只对 `selection.ok` 的提交调用 `adapter.score`；失败的选择不评分；评分异常/返回空 → 未 graded，不计入分母、绝不当 0（`judge.py:61-143`、`report.py:15-18,86-111`）。也就是说：**选择/反思只看执行与产物证据；分数只在提交后用于命令行评测/报告，不回喂给本次自适应。**

## 4. 对 Harness² 的批判性评估

### 4.1 哪些是强项，哪些只是研究机器

强项是可迁移的工程纪律：把证据落盘为可浏览文件、要求修改可追溯到轨迹、从执行对比中分离「产物选择」与「归因」、无效提案有界重试、明确失败状态而不是编造成功、标识与恢复校验、后置评测隔离。

研究机器则包括：3 个专业 benchmark + 2 个执行器的适配（含大量数据/依赖/隔离细节）、每任务按启用模式产生 `4×k`（单模式）到 `7×k`（双模式实际唯一逻辑 rollout）的多候选合成、对 benchmark 特定输出形式的判断、对公开数据集的依赖。这些不是 dsh-enhance 的产品需求；把整机搬来会增加依赖面与上下文/成本，而不会自动带来同样的证据质量。

### 4.2 代码能保证的与只能靠提示词保证的

| 声明 | 代码层保证 | 只能靠模型/评审的语义部分 |
|---|---|---|
| 编辑有证据 | 轨迹/产物/库被写到已知路径；树校验、重试、失败记录 | 某个编辑是否真的对应某个「时刻」、是否值得改 |
| 选择客观 | 匿名、稳定映射；常规路径隐藏 harness、仅渲染交付文本，`state_deliverable` 可回退候选自身轨迹；失败不冒充成功 | 选出的产物是否真的更好；可能偏好流畅但错误的产物 |
| 反思有据 | 仅 `cue/lesson/evidence` 三键非空字符串（无长度上限；confidence、edit 行与 verdict 不校验）；无 grader 标记/路径的绊线 | 该教训是否真实、可迁移、非 confounded；没有外部核验或人工审批 |
| 成本受控 | `Ledger` 断言逻辑 stage 与 rollout 数、label 不重复，并记录 attempts | 选择和反思调用另计；模型重试/缓存命中、溢出与真实美元成本须另行观察 |
| 防泄漏 | 已知路径 glob、硬编码判分标记 | 未知格式、语义泄漏、网络抓取公开 rubric（README 明确未防住） |

### 4.3 证据的可信度边界

只读源码可以确认控制流、提示词与防护；不能确认论文报告的「单步提升 11.5 / 4.5 / 11.8 点」在其它模型、任务、预算下成立。README 的这些数字（`README.md:41-48`）是作者报告，本文没有复现；也不要把其他同名或相近的 Harness² 工作与这仓库混引。

### 4.4 本地可复现性与快照限制

镜像仓库 `pyproject.toml` 声明 `requires-python = ">=3.12,<3.14"` 与 `Operating System :: POSIX`，README 要求 Linux + Python 3.12 + uv。当前 Windows 主机只有 Python 3.14.3；实际运行 `python -m unittest discover -s tests -v` 得到 `Ran 5 tests`、`failures=4, errors=3`，`python -m harness2.cli.demo --output ... --k 2` 两个任务均异常退出（0 完成 / 2 失败），根因是 `ModuleNotFoundError: No module named 'fcntl'`（`schedule.py:294` 的 POSIX 文件锁导入）。这是平台不匹配，不是已证实的项目逻辑缺陷，但也意味着**本机没有行为层验证**；要在 Linux/WSL + Python 3.12 上重跑测试与 demo 后才能对被拒场景作实证判断。

另外 GitCode 镜像比 GitHub 上游少 3 周左右提交。上游查询时最后提交包含 JobBench 非零退出轨迹、rollout 隔离修复与重试写回修复；本文不把这些未读提交的细节当证据，只提醒引用/学习时应以上游为准，并在引用行号时固定 commit。

## 5. 对 dsh-enhance 的意义与借鉴建议

### 5.1 本仓库当前已经有的（作为对照基线）

- **定位**：`docs/value-assessment.md:4` 的结论是「政策包 + 验收脚手架」，最硬的差异面是写令牌与交付门卫；内容级 prompt/技能可替代性高，长期动作应是做减法而不是扩张（`docs/value-assessment.md:11-34`）。因此任何借鉴先问「是否增强可验证性/验收」，而不是增加新功能面。
- **交付门卫现状**：`src/features/delivery-gate/index.ts:185-237` 把 verify 结果与受保护文件哈希/缺失汇总到 `passed|failed|unmeasured|tampered`（篡改优先于未测量）；`src/hooks/delivery-gate.ts:71-85,95-210` 在 `agent/turn-stopping` 判定完成声明，原生 goal 仍 open 时交给上游 goal round driver，不抢跑；只有 `passed` 才把 work 置 completed、清 active_work 并释放写令牌，其它状态都写 `completion_log` 并限频 `steer`。**别把门卫写成写令牌的永久封条**：`agent/disposed` 时写令牌守卫会无条件 `releaseWriteToken`，且持有进程死亡或超过默认 30 分钟可被其他会话接管（`src/tools/write-token-guard.ts:116-124`、`src/features/boulder/write-token.ts:21,35-42,65-96`）。**当前未接线**独立 reviewer 二层审查、失败后的压缩+重注入入口契约（`docs/architecture.md:147`）；所以现在不是 LLM 回归审查器。
- **分层记忆现状**：`memory` 默认关闭，两个 scope × 三层；Canon/Topic 只能由人直接写入或经审批生效，模型只可写 Project Handoff 或提出 candidate；候选的 `/memory approve` 与 `/memory resolve` 必须在锁内校验 `--expect` 基线 token，而人直接 `/memory decide`、`/memory canon add|edit|remove` 不需要该 token，但仍走锁重读、冲突与容量校验（`docs/design-memory.md:3,43-47,82,97-98,110-126,221-251,325-336,342-351`）。锁内重判、跨 scope 固定持锁、坏数据 fail closed、容量有界。当前 `MemorySource` 只有 `kind` 与可选 `sessionId`（`src/features/memory/store.ts:41-43`），记忆候选没有类似 harness2 的 `component/observed/verdict/evidence/confidence` 结构；这既是简单性也是将来若做「可迁移教训」时的缺口。
- **已有证据/接入资产**：提示词单源与字节 pin、静态系统提示指针与按需记忆工具（`src/features/memory/pointer.ts`、`src/features/memory/tools.ts`）、零 token QA（`README.md:147-172,186-196`）。v4 pull-first 已移除 `src/hooks/memory-inject.ts` 的自动注入；本仓库已有的提示词/工具/验证实践说明不必从 harness2 重新引入通用层。

### 5.2 机制对照判断

| Harness² 做法 | dsh-enhance 最接近的现状 | 判断 |
|---|---|---|
| 每个修改追溯到轨迹时刻，优先修分歧/重复失败 | work-rules/提示词要求事实来自文件与检查，reviewer 要确切文件行号与可复现证据（`AGENTS.md`、`prompts/agents/reviewer.persona.md`）；门卫只做可执行 verify | 方向一致；只在给 reviewer/反思类提示词增量补「对比与归因」语言，不另立同类引导层 |
| 盲选给产物与源材料、隐藏实现叙述（`state_deliverable` 可回退自身轨迹） | 当前门卫评估**一个** work 的 verify/保护文件，不做多候选产物选择；独立 reviewer 尚未接线 | 不引入候选锦标赛；把「产物中心 + 隐藏完成自述」用于未来独立审查的证据包设计 |
| 反思区分 helped/confounded，采用≠有效 | 目前无自动教训写入；记忆候选的 source 极简且人工审批保护强 | 若未来确有教训记录需求，优先借字段与判据；不要放宽人工审批 |
| 自动写入 domain library 供后续任务读取 | 记忆模型只能写低信任 Handoff 或候选，Canon/Topic 需人直接写入或批准 | **保留本仓库更严格边界**；不照搬自动库 |
| Ledger 精确数量/重复检测、完成标记+harness 指纹、judge 不混入方法 | 已有写令牌、哈希篡改、注入摘要/来源 kind、零 token QA | 不新增运行时账本；只把同类不变量用于 QA/测试脚手架 |
| 每任务多 rollout 自动搜索 harness | 单宿主插件、用户会话、成本与权限受宿主约束 | 不适用；只作为离线研究/评测方法 |
| 跨 OpenCode/Codex 的 substrate 文件表面 | 单宿主、按 dsh API 写 adapter 是设计原则 | 不建立跨 harness 抽象层 |

### 5.3 建议（按优先级，均待验证，不是本轮已实现）

#### P1：为「独立 reviewer 二层审查」准备产物证据包与审查清单

落在既有规划上（`docs/architecture.md:147` 已说明该层未接线），不要另起产品面。若推进，可要求门卫在进入 reviewer 前由**确定性代码**收集并冻结：

1. 任务请求原文与相关源材料（不夹带实现者自述、计划或「已完成」口号）；
2. 实际 diff 与最终行为产物；可执行 verify 的退出码、输出、`unmeasured`/`failed`/`tampered` 状态与受保护文件哈希比对结果；
3. 可复现的时点/会话/文件引用，让 reviewer 的每个结论能落到证据；模型无法读取的证据不能算已核对。

评审清单可改编 harness2 盲选提示的产物中心条目：交付完整性、形式符合要求（只在该任务适用时）、对照源材料的事实忠实度、内部一致性、可操作/可运行性、无占位符与未完成。若 reviewer 缺失、超时、输出不可解析或证据不足，应保持阻塞，不能回退成通过；`passed` 仍必须来自原有可执行断言，reviewer 不能推翻 `failed`/`tampered` 的结论。这补的是「不能自动断言的纪律项」，而不是用 LLM 取代 verify。

验证方式：用成对样例工件（完整/缺交付、事实与源不符、内部合计不一致、可运行性破坏）先测确定性辅助与 reviewer 判定；负向测试要求 reviewer 失败、证据缺失、篡改时 zero-release；之后再做真实驱动。**尚未验证的假设**：这种证据包能提高缺陷检出而不显著增加对好工件的误阻塞，需要在本仓库环境实测，不能直接引用 harness2 的 benchmark 数字。

#### P2：若未来增加「经验/教训」记录，采用候选化的结构化归因

不改变现有记忆的三层/双 scope/人工审批结构。若出现真实需求，候选教训至少应能承载：改动的组件、改了什么、观察到的执行对比（引用证据）、verdict（含 `confounded`）、confidence、证据来源/会话引用。规则与 harness2 的提示词一致：一次观察不是因果证明；同时改多个组件而无法隔离时标 `confounded`；`confounded` 不能单独支撑晋升为 Topic/Canon；字段缺失不生成教训。

代码只应校验结构、来源引用存在和审批 token/容量等硬约束，**不要误称代码能证明语义真实**；仍由人审批准入。Harness2 当前只做到三键非空，不能把它的提示词约束当成代码已验证；我们若做应采用更明确的硬校验。若未来要把它并入 memory，需要单独设计/评审（会触及 schema 3、锁、审批与转发/复制规则），不应在本文档中顺手改 `design-memory` 数据模型。当前 `source: {kind, sessionId}` 足以做基础溯源，但不足以表达「哪次执行对比支持了这条经验」。

#### P3：把账本式不变量用到 QA 脚手架，而不是运行时

可以借鉴到 `qa/` 与测试夹具的原则（具体接入点留待后续单独改动）：

- 每个场景声明预期的**逻辑**动作集合/计数（如启用某钩子时恰好 1 次注册、预期事件恰好触发一次），按 label 去重后断言数量；缺失、重复、跳过都不算通过。Harness2 的 `assert_identity` 先查重复再查数量（`ledger.py:89-113`），避免重复条目凑数。
- 完成必须由观察到运行返回的代码显式写标记；标记带配置/指纹（宿主版本、已加载 plugin 行、关键输入哈希），产物存在不等于成功（`runmark.py`）。
- 报告把「未运行/未测量」「失败」「被篡改」分开，失败或未评分不计入分母，也不以 0 分之形式混入均值（`judge.py:15-19,90-143`、`report.py:15-18,86-111`）。

这些只增强验收资产的灵敏度，不要求在生产插件里加运行遥测、任务账本或成本模型。

### 5.4 明确不采纳

- 不在 dsh-enhance 中实现自动改写 persona/skills/hooks/工具配置并自我部署的循环；插件变动要经代码评审、测试与宿主版本验收，不应由一次任务的 rollout 结果直接改运行时。
- 不引入无人审批的经验库，不让模型自动把教训升级为 Topic/Canon，不做「采纳即有效」的自动归因。
- 不为本插件新建 benchmark 平台、向量库/embedding 记忆、通用 agent 流程引擎或跨 substrate 抽象；这违反当前「政策包 + 验收脚手架」定位与 `AGENTS.md` 的 Non-goals。
- 不照搬 `--dangerously-skip-permissions`、无网络限制的执行器或仅靠标记列表的防泄漏假设。

### 5.5 待验证问题

1. 对 dsh-enhance 的真实交付缺陷，产物中心证据包 + reviewer 相比纯 verify 能否提高召回且不增加误阻塞？如何在固定 token/时延预算内测？
2. 若做教训候选，怎样在不破坏现有 memory 审批与锁语义的前提下附上可核对的对比证据？是否需要 schema 版本迁移？
3. 现有零 token QA 中哪些断言只是「输出出现」而缺少精确动作计数/指纹？先补负向测试能否捕获一次静默跳过？

## 6. 证据索引与复现

### 6.1 关键源码索引（镜像快照）

| 主题 | 位置 |
|---|---|
| Harness2 README：定位、两层递归、结果声明、防泄漏警告、许可 | `README.md:19-48,68-84,166-171,199-209` |
| 八组件实际表面与限制 | `harness2/substrate/opencode.py:42-88`、`harness2/substrate/codex.py:39-103` |
| 方法/substrate/benchmark 接口、`RunView` 无分数 | `harness2/core/spec.py:15-19,89-127,176-250` |
| 并行/串行递归、重试与回退 | `harness2/core/recursion.py:36,108-251,343-566` |
| 每模式预算账本 `R=4×k/P=3×k`、重复检测、共享 base 重登记 | `harness2/core/ledger.py:26-33,89-113`；`harness2/core/recursion.py:359-361,468-470`；`harness2/core/schedule.py:619-665`；计数测试 `tests/test_workflow.py:56-73` |
| 证据树、防泄漏绊线、mission | `harness2/core/context.py:15-26,60-188,399-546` |
| 提出/合成/选择/反思提示词纪律 | `harness2/core/prompts.py:824-1008,1040-1163` |
| 选择池、匿名、回退、库与反思 | `harness2/core/selection.py:71-153,237-357,360-505` |
| 库存储、前缀保留、容量/路径隔离 | `harness2/core/library.py:43-47,58-181,215-222`；`harness2/cli/_common.py:75-88`；`harness2/core/schedule.py:669-733` |
| 恢复身份、summary 锁、resume 校验 | `harness2/core/schedule.py:289-421,566-665`；`harness2/cli/run_sweep.py:209-235` |
| 完成标记与指纹 | `harness2/core/runmark.py:41-115` |
| proposer 重试、隔离、缓存、审计 | `harness2/core/proposer.py:105-208,267-274,313-390,507-534` |
| 后置 judge 与方法隔离、未评分不入分母 | `harness2/core/judge.py:15-19,61-143`；`harness2/core/report.py:15-18,86-111` |
| 本机尝试命令与平台约束 | harness2 `README.md:81-107`、`pyproject.toml`、`harness2/core/schedule.py:294` |

### 6.2 dsh-enhance 对照索引

| 主题 | 位置 |
|---|---|
| 价值定位：政策包 + 验收脚手架、加厚护城河 | [docs/value-assessment.md](value-assessment.md):4,11-34 |
| 交付门卫当前实现边界（独立 reviewer 未接线） | [docs/architecture.md](architecture.md):147,156-176 |
| verify/受保护文件/状态优先级 | [src/features/delivery-gate/index.ts](../src/features/delivery-gate/index.ts):185-237 |
| turn-stopping 门卫、仅 passed 结算并释放写令牌、限频 steer | [src/hooks/delivery-gate.ts](../src/hooks/delivery-gate.ts):71-85,95-210 |
| 写令牌的生命周期释放与接管（不是永久封条） | [src/tools/write-token-guard.ts](../src/tools/write-token-guard.ts):116-124；[src/features/boulder/write-token.ts](../src/features/boulder/write-token.ts):21,35-42,65-96 |
| 分层记忆设计、人工审批、锁与 fail-closed、已知限制 | [docs/design-memory.md](design-memory.md):3,43-47,105-126,221-251,342-351 |
| 记忆来源字段现状 | [src/features/memory/store.ts](../src/features/memory/store.ts):41-43 |
| 静态提示指针/按需检索 | [src/features/memory/pointer.ts](../src/features/memory/pointer.ts) / [src/features/memory/tools.ts](../src/features/memory/tools.ts)（v4 已移除自动注入） |
| 提示词与测试资产、零 token QA | [README.md](../README.md):147-172,186-196 |

### 6.3 复现命令

```sh
# 外部分支快照（镜像可能落后；需要最新时用 GitHub 上游）
git clone --depth 1 https://gitcode.com/GitHub_Trending/ha/harness2.git harness2-inspect
git -C harness2-inspect log -1 --format='%H %ad %s'
git ls-remote https://github.com/google-research/harness2.git HEAD refs/heads/main

# 仅 Linux/Python 3.12 预期可运行；本机 Windows 的实际失败原因见 §4.4
cd harness2-inspect
python -m unittest discover -s tests -v
python -m harness2.cli.demo --output runs/demo-lead --k 2
```

本仓库文档校验（不改变代码）：

```sh
node --test tests/doc-links.test.mjs
```

### 6.4 引用边界

- 本文的 dsh-enhance 现状基于当前工作树；其中 `docs/design-memory.md`、`docs/plan-memory-implementation.md`、`src/features/memory/`（含 `pointer.ts`）及相关测试属于未提交变更，合入/变更前需按仓库流程重新核验。
- Harness² 的结论是源码级阅读结论，不是对论文数值、跨模型泛化或安全性的复现；引用其源码行号时请固定到本文开头的 commit。若上游后续提交改变控制流，以对应 commit 重新核对。
- 文中的 P1–P3 是研究建议与验证假设，不是已实施能力，也不构成对用户的任务承诺。
