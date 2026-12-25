# 分层记忆实现计划（design-memory v3）

> 状态：本文件保留 v3 实现记录；2026-12-24 按用户采纳完成 **v4 pull-first 重构并验收**（当前实现见 §8，设计规范见 [docs/design-memory.md](./design-memory.md) §13）。下文 M4/M6/§7 中自动注入、marker、16000 累计提示与完整 memory_list 视图是已退役的 v3 历史。
> 验收证据（v4）：`tsc --noEmit` / build 通过；`node --test` 314/314；`check-pack-payload` PASS（98 文件）；`node qa/memory-drive.mjs` OK（6 检查，静态指针 + 按需 overview/read + list 仅候选）；`tests/doc-links.test.mjs` 6/6。此前 `node qa/preset-mount-drive.mjs` OK（宿主探针 0.2.2-rc.1，Enhance 未 broken）；`node qa/pack-install-drive.mjs` 21/21。说明：零 token 宿主探针实际版本为 0.2.2-rc.1；目标宿主 0.3.0-rc.4 的源码契约已核对，真机目标宿主启动验收未在本环境完成。
> Goal：`goal-7b831378-2cfe-4ffe-a5c6-0d2739a8bfe0`。
> Timeline：`tree-63ebf9b1a0fd12d7`（分层记忆实现）。

## 1. 目标与完成定义

实现默认关闭（`memory: false`）的本地分层记忆：**Profile / Project 两个作用域 × Handoff / Topic / Canon 三层**。功能开启后，提供场景化模型工具、人类 `/memory` 命令、doctor 诊断与 `agent/created` 注入；所有写入走严格锁内事务与有界存储。

“完成”需同时满足：

- `memory` 开关在配置面可热更新，默认关闭时新注册面不生效；客户端开关契约与现有功能无回归。
- 设计 v3 的存储、作用域、状态机、冲突裁决、渲染/注入、工具、命令、doctor、诊断全部落地。
- §10 的单元测试、真实多进程并发测试、契约测试与零 token QA 通过；`pnpm typecheck`、`pnpm build`、`pnpm test`、`pnpm check:pack` 通过（环境导致的失败如实记录）。
- 用户文档（README / README.en / docs/architecture.md）与设计文档状态已更新。
- 默认关闭不改变既有行为；开启后的已知限制写入文档。

**不做**：向量库/embedding、自动对话抽取、后台 LLM 总结、Session Memory 持久 scope、跨 scope 自动提升、团队同步、修改 boulder 的 per-checkout 布局、网络/遥测。

## 2. 必须始终守住的不变量

1. **默认关闭**：关闭时只保留配置面与诊断口径，不注册记忆工具、不注入、不读写记忆文件。
2. **Git 不追踪**：记忆只写 `<gitCommonDir>/dsh-enhance/` 或 `$DSH_HOME/data/...`，不写工作树，不调 `git add/commit`。
3. **锁内判定**：所有 mutation 按规范化路径字典序锁住全部适用 scope 文件，锁内重读、校验、改、原子写；只写目标 scope，提交前不 bump revision。
4. **token 是唯一 stale 判据**：`/memory show` 输出 `v1:<profileCanonRev|->:<projectCanonRev|->`；`approve`/`resolve` 必带 `--expect`，不符不写任何文件。
5. **Canon 权力边界**：模型只能写 Project Handoff 和 candidate；Canon/Topic 生效只经人；同 scope canon topics 两两不相交；渲染期派生冲突不落库改状态。
6. **注入幂等**：只看 `role=user && source.kind=plugin:dsh-enhance/memory`；在 surface + pending inbox 中取**最后一个** marker，全部属性与摘要一致才跳过；`agent/created` 任何读/渲染失败不阻断会话创建。
7. **Fail closed + 有界**：坏 JSON/未知 schema/超预算不覆盖原文件、不注入该 scope；所有保留集合都有上限，预算按最坏可注入 stream 组合计算。

## 3. 工作拆解

### M1 契约与开关

| 项 | 内容 |
|---|---|
| 交付物 | `src/index.ts` 增 `memory?: boolean`（`z.boolean().default(false).volatile()`）、`ResolvedConfig` accessor、`applyFeatures` 接线；`client/client.js` 的 `SWITCHES`/字典加 `memory`；新增 `src/shared/provenance.ts` 的 `plugin:dsh-enhance/memory` 类型声明 |
| 关键点 | 复用 `fieldValue` 解包；关闭不注册任何记忆面；开关热更新走既有 `loader/volatile-update` 重挂；`/memory` 需 `memory && commands` |
| 验收 | 默认配置 `memory=false`；`tests/client-contract.test.mjs` 钉住字段/默认值；`tests/volatile-remount.test.mjs` 验证切换后记忆注册面消失/出现；`pnpm typecheck` 通过 |
| 依赖 | 无 |

### M2 存储与作用域（地基，先行）

| 任务 | 交付物与关键点 | 验收 |
|---|---|---|
| M2-schema | `src/features/memory/store.ts`：`schema: 3` 校验（canon clauses topics 数组/不相交、topics current/history、handoffs、handoffArchive、proposals 状态）；常量 `HANDOFF_KEEP/MAX_CHARS/STREAMS_MAX/ARCHIVE_KEEP`、`TOPIC_*`、`CANON_*`、`PROPOSAL_MAX/HISTORY_KEEP`、`SCOPE_BLOCK_MAX_CHARS`、`SLUG_MAX_CHARS`；有界 `topic history`/archive/终态候选保留；最坏 stream 组合预算；凭据保守拒绝；`Map`/无原型对象 + slug 白名单 | 单测覆盖 schema 拒绝、每个上限的淘汰顺序、预算按 `main` 与每个 `stream ∪ main` 取最大、疑似凭据拒绝 |
| M2-lock | 先收紧 `src/shared/atomic-write.ts`：可读出存活 pid 的锁不得因 `staleMs` 被接管，只允许 pid 不存在（空/坏锁且超龄可 reaper 接管）；`withMemoryLocks(files, fn)` 按规范化绝对路径排序加锁、超时释放、锁内含 token/冲突/容量/原子写；若不能改共享函数，memory 自带严格锁且不改调旧宽松版本 | 现有 boulder 并发测试仍绿；新增存活-pid 旧锁不被抢、死 pid 可接管、超时错误、`revision` 只在提交递增 |
| M2-scope | `src/features/memory/scope.ts`：`ctx.get('workingDirectory')?.get(session)` 有效目录；`header.cwd` 缺失时禁用 Project（不把 `defaultDirectory` 当项目）；非本地 `host(session)` 禁用 Project；git common dir → `workspaceKey`；同步缓存解析器；`ctx.profileContext?.name` → base64url `profileKey`，缺失禁用 Profile。`boulder-ref.ts`：`boulderRoot=header.cwd`、`active_work_id`、`workId` 校验 helper（`work.verify` 非空 + 最后一条同 work 的 `completion_log` 为 passed） | 主工作树/linked worktree 同文件；common dir 失败禁用且不落工作树；非 git 走 `$DSH_HOME/data/.../workspaces/`；profile 名含 `../`/`\`/Unicode 安全且不碰撞；切换 cwd 后 memory scope 变而 boulderRoot 不变 |

> 环境注意：`package.json` devDependencies 固定在 `0.3.0-rc.1`，目标宿主是 `0.3.0-rc.4`。`workingDirectory`/`profileContext`/`inbox` 等新形态用本地结构接口/可选读取适配，不新增 host 运行时依赖；类型与契约用 rc.4 真机 QA 验证。

### M3 状态机与冲突裁决

| 任务 | 交付物与关键点 | 验收 |
|---|---|---|
| M3-handoff | `src/features/memory/layers.ts`：追加 Project handoff（顶层、仅 Project）、`seq=writeSeq+1`、同 `(scope, stream)` 最新 N、挤出/遗忘入 archive、`HANDOFF_STREAMS_MAX`、Profile 固定 main 且仅人命令写、`forget handoff/stream` | 时间调早/调晚不改变保留；不同 stream 互不淘汰；超 stream 上限拒绝；archive 有界；模型工具不能写 Profile/删除 |
| M3-topic | Topic 提案、`reject`、`approve`（token+锁内重判）替换 current 并将旧 current 入 history、`decide` 无冲突写/命中 Canon 转 candidate、`forget topic` 释放名额、`TOPIC_CURRENT_MAX` 与 history 总上限 | 同 topic 纠正替换；命中 Canon 不写 current；旧版不注入；forget 不占名额且可重建；history 5/100 上限 |
| M3-canon | Canon 候选 `topics`/clause 模型、同 scope 不相交不变量、`approve` 三态（新增/确认不 bump/冲突拒绝）、`resolve keep-canon`、§4.3 #6 `overwrite-canon` 确定性算法（按 topic 收窄、id 复用规则、跨 scope 只写自身、已存在同文 no-op、只 bump 一次）、`/memory canon add/edit/remove` 直接编辑、canon history 10；渲染期派生冲突/覆盖标注 | 表驱动测试单条替换/多 clause 部分重叠/全吸收/跨 scope/已有同文/no-op/预算拒绝；锁定 revision 递增与快照；派生标注计入 digest 输入 |

### M4 渲染与注入

| 任务 | 交付物与关键点 | 验收 |
|---|---|---|
| M4-render | `src/features/memory/render.ts`：固定抬头 `format="memory-v3"`、`profile/workspace` 或 `none`、`profile-digest/workspace-digest`；canonical JSON（key 排序、数组保序、仅整数、无空白、UTF-8）SHA-256，摘要只含实际渲染字段（排除 history/archive/proposals/revision/不渲染时间戳）；`<>&` → `\u003c/\u003e/\u0026`，U+2028/2029 → `\u2028/\u2029`；header 属性转义；严格解析首行 `dsh-enhance-memory` header | 同一 state 跨进程摘要一致；改 candidate/history 不变；改生效内容或派生标注变化；伪造标签/换行/U+2028 不形成新标签或行首 header |
| M4-inject | `src/hooks/memory-inject.ts` 注册 `agent/created`：跳过 `isDelegatedSession`；同快照读 Profile+Project，失败只影响自身；渲染并 `createUserMessage` + `agent.inject`，`source.kind='plugin:dsh-enhance/memory'`；marker 候选 = `deriveMessages()` memory-origin + `agent.inbox.nextStep/nextTurn` memory-origin（surface 在前，pending 之后 next-step→next-turn）；取**全局最后一个** marker，五项全部一致才跳过；否则追加完整新块；外层 try/catch 兜底 | 新会话首注；重复 created/resume 不重复；上次注入仍 pending 未消费不重复；A→B→A 内容未变必须追加 A 新块；内容变回旧值仍追加；compaction 后重播种；受损 scope 标 none/status 且不阻断创建 |

### M5 工具、命令与诊断

| 任务 | 交付物与关键点 | 验收 |
|---|---|---|
| M5-tools | `src/features/memory/tools.ts`：`dsh_enhance_memory_handoff` / `_propose` / `_list`；完整 `output.schema`；顶层限制与 Project-only 写；`propose` 接收 `topic` 或 `topics[]`，返回 candidate id/冲突预览/`/memory show <id>` 指引；`workId` 校验按 M2 helper；`list` 返回 scope 内容、派生冲突、streams 摘要、candidates、可选 `stream` 参数读任意显式 stream | `tests/tool-output-schema.test.mjs` 覆盖三工具（真实 schema 校验）；子会话/非顶层拒绝；模型不能传 status/approved；candidate 变化不改变 digest；`memory_list` 不只读当前 active |
| M5-commands | `src/features/memory/commands.ts`：`ctx.commands.register()`，`rawInput` 解析；子命令 list/show/approve/reject/resolve/decide/canon/handoff/forget；`show` 只读输出 clauses 全文 + token；`approve`/`resolve` 必带 `--expect`，stale 不写文件；`decide` 命中转 candidate；`canon add/edit/remove`；命令结果 UI-only；`memory && commands` 才注册；`commands:false` 提示 | parser 单测 + 事务集成测试：缺/错 token 拒绝、show 后 Canon 变动 stale、冲突 approve 拒绝、正确 token 成功、`commands:false` 行为与 doctor 提示 |
| M5-doctor | `src/tools/doctor.ts`：memory 诊断（开关、profile/workspace 解析状态、两 scope canon revision、Topic/stream/handoff/archive/candidate 数量与冲突、容量/坏文件原因）与可执行下一步；同步 `output.schema` 与现有测试 | `tests/doctor.test.mjs`（及输出 schema 测试）覆盖开关关/开、坏文件、容量、commands:false 组合 |

### M6 验证与交付

| 任务 | 内容 |
|---|---|
| M6-unit | 新增 `tests/memory-store.test.mjs`、`tests/memory-scope.test.mjs`、`tests/memory-layers.test.mjs`、`tests/memory-render.test.mjs`（或按实现拆分）；覆盖 §10 的状态迁移、Canon 算法、容量/保留、scope/profileKey、摘要/转义防伪 |
| M6-conc | 新增 `tests/memory-concurrency.test.mjs`：真实子进程/多进程并发 Handoff、Topic 审批竞争、Canon 修改；跨 scope Project approve vs Profile Canon 写入；存活/死 pid 锁、超时、无死锁、无丢更新/半写文件 |
| M6-integration | 更新 `tests/tool-output-schema.test.mjs`、`tests/client-contract.test.mjs`、`tests/volatile-remount.test.mjs`、`tests/doctor.test.mjs`、`tests/host-contract.test.mjs`（无未声明事件）；新增 `tests/memory-commands.test.mjs`、`tests/memory-tools.test.mjs`、`tests/memory-inject.test.mjs`；验证 `agent/created` + surface/inbox pending 幂等（可用宿主/假 agent 驱动，按现有 rules/start-work 测试模式） |
| M6-qa | 零 token 装配/挂载验收后新增 `qa/memory-drive.mjs`（隔离 home）：构造 Profile/Project 账本 → 注入块顺序/scope 正确、`/memory show` 输出 token、错 token 被拒、`/memory` 不进模型消息；`pnpm qa:preset`/`pnpm qa:pack`（按环境跑，记录结果）；不写真实 profile/home |
| M6-docs | 实现并验收后更新 `README.md`/`README.en.md`/`docs/architecture.md` 的使用与开关说明；把 `docs/design-memory.md` 状态改为已实现并补已知限制；本计划更新完成状态 |
| M6-gate | `pnpm typecheck`、`pnpm build`、`pnpm test`、`pnpm check:pack`；沙箱内 `pnpm test` 不能起子进程时用 `node --test --test-isolation=none` 并记录；确认默认关闭无回归 |

## 4. 实施顺序与提交策略

1. **地基**：M1 配置/来源类型 + M2 的锁、schema、scope、boulder-ref。（先跑 boulder 与 shared 现有测试，再引入记忆调用方。）
2. **状态机**：M3 handoff → topic → canon（canon 的复写算法写成纯函数，表驱动测试先行）。
3. **读路径**：M4 render（纯函数、摘要/转义/marker 单测）→ inject hook（surface+inbox pending）。
4. **对外面**：M5 tools → commands → doctor（共享同一事务/渲染模块，不重复实现判定）。
5. **验收与交付**：M6 单测/并发/集成/QA → 文档 → 最终门禁。

每个里程碑独立提交、仓库保持绿灯；未完成的面用 `memory: false` 默认关闭隔离。`helpers`/schema 先从纯函数和类型开始，再接插件注册，减少一次性大改。

## 5. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 收紧 `acquireLock` 改动共享锁，影响 boulder | 现有 boulder 并发/回归 | 先写最小回归（存活 pid 不被抢、死 pid 接管、超时），再让 memory 使用；若短期不宜改共享，按设计允许走 memory 自带严格锁并在文档注明 |
| 本地类型是 rc.1，目标宿主 rc.4 | `workingDirectory`/`profileContext`/`inbox` 类型缺失或漂移 | 本地结构接口 + `ctx.get`/可选读取适配，不加运行时 host 依赖；用 rc.4 真机 QA/契约测试兜底；不承诺旧宿主新能力（有降级规则） |
| Canon 复写算法边界多 | 数据错误/丢覆盖 | 先写纯函数与表驱动测试：单条同 topics、部分重叠收窄、全吸收、跨 scope、已有同文、预算/不变量失败；每个测试断言 revision/id/topics/text |
| 注入 marker 与 pending inbox 的时序差异 | 重复注入/旧块未过期 | marker 解析与摘要纯函数化；注入测试覆盖 surface/nextStep/nextTurn、A→B→A、pending 未消费、内容回退；对 host inbox 形状做可选读取，缺失时退化为 surface-only（记录限制） |
| `/memory` 解析歧义/命令名冲突 | 人类操作不可用 | `rawInput` parser 纯函数 + 表格测试；实现前按 live `ctx.commands.list()` 确认名字占用 |
| 容量/摘要计算与显示不一致 | 注入超限/重复刷新 | 渲染单一来源同时产出 body 与 digest；摘要只对实际 body 字段；容量按最坏 stream 组合；用属性测试/单元断言 |
| Windows 路径、git common dir、profile 文件名 | scope 分叉/目录穿越 | 统一 realpath/规范大小写策略测试；profileKey base64url；common dir 失败 fail closed；linked worktree 用临时仓库测 |
| 误把未实现说成已验收 | 交付质量 | 每个里程碑验收命令与证据写入 Timeline note；只认实际测试/构建结果，不以“代码写完”代替 |

## 6. 关键验收命令

```sh
pnpm typecheck
pnpm build
pnpm test
pnpm check:pack
pnpm qa:preset
pnpm qa:pack
```

- 采样窗口内只改文档时跑 `node --test tests/doc-links.test.mjs` 即可验证文档链接；功能落地后以全量 + 专项 memory 测试为准。
- 已知限制（宿主版本差异、QA 环境依赖）在交付说明如实列出；不把未运行的检查写成通过。

## 7. 【v3 历史】实现后上下文硬化（2026-12-24）

> P0 的转义预算修正继续保留；P1 累计封顶/提示与旧 P2 list 完整视图已随 v3 自动注入一起退役，见 §8。

按用户采纳的复查建议补齐三项：

| 项 | 改动 | 回归证据 |
|---|---|---|
| P0 转义预算 | `render.ts`：`worstCaseBlockChars` / `viewFitsScopeBudget` 改用 `escapedJsonChars`（与渲染相同 `escapeJsonEnvelope`，`<>&`/U+2028/U+2029 按 6 字符计）；`tests/memory-render.test.mjs` 新用例验证合法 2000 `<` Canon 写入返回 `BUDGET`，`<`×400 可写入，U+2028 同样拒绝 | 全量 318/318；此前用旧实现实测单 scope 12,867 字符 / 双 scope 25,211 字符超预算 |
| P1 累计封顶 | `hooks/memory-inject.ts`：`MEMORY_INJECTION_TOTAL_MAX_CHARS=16000` 统计 surface+pending inbox 全部 memory-origin 文本；完整块须为当前摘要提示预留空间，放不下改发紧凑提示（指向 `dsh_enhance_memory_list`），提示也放不下则停止；压缩清空后恢复 | `tests/memory-inject.test.mjs` 新用例覆盖完整块→提示→去重→硬上限停止→清空后重新注入；共 9 项 inject 通过 |
| P2 工具收紧 | `tools.ts`：`dsh_enhance_memory_list` 默认只返回 `candidateCount` + `candidateSummaries`（120 字符预览，默认 10/页、最多 20，可 offset/limit 翻页），`candidateId` 返回单条全文；完整内部列表保留给 UI `/memory` 与 doctor | `tests/memory-tools.test.mjs` 新分页/摘要/全文/非法参数用例；单文件 5 项通过；`qa/memory-drive.mjs` OK |

另评估“仅会话开始注入摘要索引”：可把常驻自动上下文降到几百字符，但 Canon/Topic 详情必须由模型按需调用工具才能看到，且 `memory_list` 的完整视图仍会进入工具历史；需同时提供按 scope/section 的分段读取再切换。本轮未替换原有自动注入，已在 `docs/design-memory.md` §12 记录取舍。最终门禁（本机以仓库内 node/tsc 等价执行，原因同 §6）：typecheck=0、build=0、tests=318/318、check-pack=0、memory-drive=0、doc-links=6/6。

## 8. v4 pull-first：静态指针 + 按需检索（2026-12-24，当前实现）

用户采纳“静态提示指针 + overview/read 按需拉取”的方案，替换 v3 自动注入。

| 项 | 改动 | 验收 |
|---|---|---|
| 静态指针替换自动注入 | 新增 `src/features/memory/pointer.ts`：`MEMORY_POINTER_SECTION='dsh-enhance/memory-pointer'`、order 2、`interpolate:false`、固定说明文本（无 revision/计数/正文）；`index.ts` 以 `memory` 开关注册 `registerMemoryPointer`，不再 import/注册 memory injector。删除 `src/hooks/memory-inject.ts`、`tests/memory-inject.test.mjs`、`MEMORY_SOURCE_KIND`/MessageSourceMap 专属 kind；同步清理编译产物 `lib/hooks/memory-inject.js`。 | `tests/memory-pointer.test.mjs` 2 项：关闭零注册；开启单 section、固定文本、static 非插值；`tests/host-contract.test.mjs` 7 项（createUserMessage 仍全部按 CONTEXT_SOURCE_KIND 署名）。 |
| 轻量索引 | `service.ts` 新增 `overviewMemory`/`MemoryOverviewValue`：scope 状态与 issue、profileId/workspaceKey/root、canonRevision/canonClauseCount/canonTopics(最多32+截断标记)、活跃 topics 名、handoffStreams/count、activeStream、candidateCount；无正文/id/历史/候选文本。 | `tests/memory-tools.test.mjs` overview 用例：逐字段断言，并断言序列化结果不含 Canon/Topic/Handoff/候选/历史正文。 |
| 选择性读取 | `service.ts` 新增 `readMemory`/`MemoryReadValue`：scope(profile/project/all)、layer(canon/topic/handoff/all)、topics(1..32 slug)、ids(1..32)、stream、cursor、limit(1..20=默认10)；顺序 Canon→Topic→Handoff、层内 Project 先于 Profile；过滤匹配后按紧凑 JSON 条目累计 ≤4000 字符分页，返回 matchedCount/entries/nextCursor、状态/issues/workspaceKey/root；不含候选/history/archive；坏 scope fail closed。 | `memory-tools.test.mjs` 过滤/优先级/排除历史与候选/非法参数/委派拒绝/字符预算翻页用例；read + overview + list 的 `output.schema` 每个真实返回值均校验。 |
| list 收敛为候选浏览器 | `dsh_enhance_memory_list` 只返回 `candidateCount`、分页 `candidateSummaries`（120 字符预览、默认10/最多20、offset/limit/nextOffset）与 `candidateId` 单条全文；不再返回 workspace/scope/profile/project/streamHandoffs。内部 `listMemory` 继续服务 `/memory` UI 与 doctor 诊断。 | 候选分页测试；`qa/memory-drive.mjs` 确认 resolve 前候选不出现在有效记忆 read 中，list 报 candidateCount=1；resolve 后为0。 |
| 零 token QA 与文档 | 重写 `qa/memory-drive.mjs`：静态指针、无 lifecycle 监听/无自动消息、五工具、隔离 home 的 token/错 token/overwrite-canon、overview/read 当前内容、list 仅候选。更新 `README.md`/`README.en.md`、`docs/architecture.md`、`docs/design-memory.md`（v4 §13，并把旧 §6/§9/§10/§12 等标为 v3 历史）、`docs/research-harness2.md` 的失效链接说明。 | QA `ok=true checks=6`；全量 `node --test` **314/314**；`check-pack-payload` PASS（**98 个文件**）；`doc-links` 6/6；typecheck/build exit 0（pnpm 环境限制同 §6，使用本地 node/tsc/node --test 等价执行）。 |

已知限制：pull 模型依赖模型按静态指针主动调用工具；重要约束需人写入 `AGENTS.md`/`.dsh-enhance/rules` 才能无需调用自动生效。工具结果只在调用时进入上下文，重复调用由宿主原生工具结果裁剪/压缩管理；单页预算只限制记忆条目本身，不改变宿主对工具结果的处理策略。未新增配置项/开关，`memory` 仍默认关闭。
