# 宿主版本巡检（host watch）

> 建立日期：2026-12-07。状态：检测器、基线、runbook 已落地；**定时接线需按 §5 在会话里创建一次**（DSH 的 `schedule_create`）。
> 关联文件：[scripts/host-version-watch.mjs](../scripts/host-version-watch.mjs) · [host-baseline.json](../host-baseline.json) · [host-version-watch.test.mjs](../tests/host-version-watch.test.mjs)

## 1. 为什么需要它

dsh 本体（npm `@deepseek-ai/dsh`）是 Electron 自动更新的：`0.2.1` 删掉
`@deepseek-ai/dsh-tool-subagent` 的 `persona`/`toolFilter` 后，本插件的 `preset-enhance`
直接变成 `broken`，选择器报"加载失败"、绑定该预设的会话打不开（见 CHANGELOG 0.1.3 与
`docs/known-issues.md` 的 2026-10-19 基线）。那次是用户先撞上、我们才修的——**没有任何机制
提醒"宿主已经变了"**。

巡检要把"宿主变了"变成**退出码**（而不是等用户报故障）：

- 每天跑一次；有新版本 → 退出码 **10**，触发一轮 Coding 修正；
- 没新版本 → 退出码 **0**，不产生任何代码改动；
- 脚本自身失败（网络/基线/参数）→ 退出码 **2**，报告而不误改。

检测器**零 token、零依赖**：没有新版本时不需要模型参与；只有退出码 10 才进入修正会话。

## 2. 三个版本号，别混

| 名字 | 在哪里 | 含义 |
|---|---|---|
| `verifiedHost` | `host-baseline.json` | **最后一次完整验收通过的宿主版本**。巡检以它为基线；验收全绿后才由 `--accept` 推进 |
| 钉版本 | `package.json` 的 `devDependencies` | 编译/类型对齐用的 `@deepseek-ai/*` 版本，**可能故意落后**（见 known-issues：0.2.1 修复时仍钉 0.2.0-rc.2），不参与 drift 判定 |
| 本机宿主 | 桌面端 `FileVersion` / `dsh --version` | 实际在跑的版本，可能领先或落后于 registry；修正会话要先确认它 |

版本来源：npm registry 的 dist-tags。脚本默认看 `latest`；`next` / `alpha` 需要显式 `--channel`
（alpha 不应被当作正式版本自动触发修正）。registry 顺序是 npmmirror → npmjs，可用
`--registry` 换成任一镜像。

**本仓库的定时巡检固定走 `next`**（2026-12-14 起）：dsh 仍在内测，`latest` 可能缺失或滞后；
桌面端与 CLI 推给用户的是 `next` 上的版本，所以巡检要跟着 `next` 走（`--channel next`）。
脚本默认值不变——手动 `pnpm watch:host` 仍看 `latest`，看内测主线用 `pnpm watch:host:next`。
基线始终记录"最后一次完整验收通过的版本"（与通道无关）：若 `next` 的版本先被 `--accept` 进基线，
之后 `latest` 落后于基线只会判 `registry-behind`（退出码 0），不会误报 drift。

## 3. 脚本契约

```sh
node scripts/host-version-watch.mjs                       # 人类可读（latest）
node scripts/host-version-watch.mjs --json                # 定时任务/报告用
node scripts/host-version-watch.mjs --channel next --json  # 内测主线（定时任务实际用的）
pnpm watch:host                                           # 等价快捷方式（latest）
pnpm watch:host:next                                      # 等价快捷方式（next）
```

| 退出码 | 含义 | 巡检会话该做什么 |
|---|---|---|
| 0 | 无需动作（latest 等于基线；或 registry 反而落后） | 回一行 NO-OP，结束 |
| 10 | 有新宿主版本 | 按 §6 runbook 做 Coding 修正 |
| 2 | 网络 / 基线 / 参数错误 | 报告原因，结束；**不要改代码** |

其它行为：

- 每次运行把结果写进 `.host-watch/evidence/<日期>-<channel>.json`（`.gitignore` 覆盖；
  DSH 沙箱拒绝写该目录时回退到系统临时目录，只在 stderr 告警——evidence 写不了
  不应该把一次成功的巡检变成失败）。`--no-evidence` 关闭。
- `--accept <version>`：**只在 §6 全部门绿后**执行，把 `host-baseline.json` 推进到该版本
  （保留文件里其它字段，原子写）。`--accept` 本身不做验收，脚本无法替你判断"修好了没有"。
- 数据是可注入的（`fetchImpl` / `now` / `root`），单测不联网：`tests/host-version-watch.test.mjs`。

## 4. 现状（2026-12-07 已完成第一轮修正）

巡检首跑（registry `latest = 0.2.2-rc.5` vs 基线 `0.2.1-rc.5`）触发了一轮 Coding 修正；
按 §6 做完后基线已推进，巡检回到 `0`：

| 门 | 结果 |
|---|---|
| `typecheck` / `build` | 0 / 0（typings 对齐 `0.2.2-rc.5`） |
| `node --test` | 231 例、228 通过（3 例是沙箱禁管道的环境限制，正常终端全绿） |
| `check:pack` | PASS（73 个文件） |
| `qa:pack` | 21/21（真 tarball → 一次性 profile，宿主 `0.2.2-rc.5`） |
| `qa:preset` | 10/10（真实 `0.2.2-rc.5` 宿主，`enhance` 无 `broken`） |
| 巡检 | `ok: 宿主 0.2.2-rc.5 已验证`（exit 0） |

**抓到的破性变更**：`@deepseek-ai/dsh-tool-subagent-control@0.2.2` 把 `list_agents` 合并进
根插件并删除了 `./list-agents` 子路径导出（0.2.1 还有）；预设里那条子路径行 import 不到，
报 `…/list-agents: never started`，**一行失败即整条 `enhance` 预设 broken**。修复：生成器
删掉该行（0.2.2+ 由根插件提供；`≤0.2.1` 只少一个便利工具，不破预设）。完整台账见
`docs/known-issues.md` 的 2026-12-07 基线；探针证据在本机 `.host-watch/evidence/`
（gitignored：`preset-mount-drive.md` / `pack-install-drive.md`，摘要即上表）。

### 4.1 第二轮：0.2.2-rc.5 → 0.3.0-rc.1（2026-12-14）

定时任务切到 `next` 后首投判 drift（`next = 0.3.0-rc.1`），桌面端与 CLI 随后都自动升级到
`0.3.0-rc.1`。按 §6 走完：

| 门 | 结果 |
|---|---|
| `typecheck` / `build` | 0 / 0（typings 对齐 `0.3.0-rc.1`，`cordis ^4.2.0`、`schemastery ~3.20.0`） |
| `node --test --test-isolation=none` | 231/231（full access 会话，之前 3 例沙箱假红消失） |
| `check:pack` | PASS（73 个文件） |
| `qa:pack` | 21/21（真 tarball → 一次性 profile，宿主 `0.3.0-rc.1`） |
| `qa:preset` | 10/10（真实 `0.3.0-rc.1` 桌面宿主，`enhance` 无 `broken`，rows=31） |
| 巡检 | 基线推进到 `0.3.0-rc.1` 后 exit 0 |

抓到并修掉的三处面变化：`SessionHeader.origin` 扩为 `'subagent' | 'side' | 'rewind'`；
`tool-fs.applyPatch` 默认跟随 `edit`（`apply_patch` 进入 Enhance/Task 工具面，已纳入写令牌
守卫）；`dsh-headless` 自带 `agentPresets`（headless 里五条预设行不再 pending，`qa:pack`
期望按宿主版本分流）。详见 `docs/known-issues.md` 的 2026-12-14 基线。

过程注记：切 full access 之前，`.git` 的显式拒绝项让 `git switch -c` 直接失败——这正是
§7"失败即停"的例子（当时停在分支创建步、未改源码）；用户在会话里切到完全权限后同一命令
成功。**未闭环**：浏览器半边（Plugins 面板配置卡）未真机点开验证。

## 5. 接线：让巡检自动触发 Coding 修正

### 5.1 W1 — 原生 DSH 定时任务（推荐）

用 DSH 的 `schedule_create` 创建（本仓库根目录的会话里执行）：

| 参数 | 值 |
|---|---|
| `title` | `每日 dsh 宿主版本巡检` |
| `target` | `new_once`（复用同一个巡检会话；避免每天在会话列表里新增一个；本会话的 cwd / 预设会被捕获） |
| `rrule` | `DTSTART;TZID=Asia/Shanghai:20261208T093000` + 换行 + `RRULE:FREQ=DAILY`（按需改时间） |
| `prompt` | 见下方代码块（**文档是单源**，改 prompt 要同时改这里） |

```text
每日 dsh 宿主版本巡检（dsh-enhance 仓库；工作目录 = 本会话 cwd）。只做巡检与必要时修正，不做无关工作。
1. 运行 node scripts/host-version-watch.mjs --channel next --json，按退出码分流：
   0  → 本轮结束，只回一行：NO-OP dsh <latest>（verified <verified>）。
   2  → 巡检失败：回一行原因 + 输出，结束；不要改代码。
   10 → 有新宿主版本，进入第 2 步。
2. 按 docs/host-watch.md §6 第 1 步读取上游变更，判断是否触及本项目使用的面（事件、服务、配置字段、预设行、工具行、依赖）。无关：不动源码，按 §6 第 3–7 步跑完门禁确认无回归，全绿后按第 10 步 --accept 推进基线并结束；有关：严格按 §6 的 Coding 修正 runbook 执行（沙箱内跑门禁的环境要求见 §6 第 7 步末段）。任何门失败且无法快速定位时停在该步并报告，不要为了让测试变绿去改测试或放宽断言。
3. 修改只在分支 host-upgrade/<version> 上；禁止 push、禁止发布、禁止改真实 profile。只有 §6 第 10 步条件满足时才执行 --accept。
4. 中文报告，首行 HOST-WATCH <version> DRIFT / HOST-WATCH <version> NO-OP；结尾给下一步建议与未闭环项。
```

**已创建（2026-12-07）**：`schedule-c03980f7-c73a-4cba-9566-a52df6e06691`，
`DTSTART;TZID=Asia/Shanghai:20261208T093000` + 每日，`target=new_once`（捕获创建时会话的
cwd=`<repo>` 与 `ptc` 预设），首跑 2026-12-08 09:30。改时间/改提示词/删除用
`schedule_edit`。

**2026-12-15 重建**：`schedule-8c3511ab-e461-4e36-904e-3767f1c65ad2`，同一 rrule / `new_once`
（捕获本会话 cwd（仓库根）与 `cordis` 预设），首跑 2026-12-16 09:30（Asia/Shanghai）。
prompt 同步加入"无关则不动源码、跑完门禁后推进基线"的分支（见上方代码块）。

**2026-12-14 调整**：提示词第 1 步改为 `--channel next --json`（理由见 §2）。改动只动
prompt，`rrule` / `target` / cwd 不变；同一天 `next` 已是 `0.3.0-rc.1`（基线
`0.2.2-rc.5`），所以下一次投递会直接判 drift 并进入 §6。

成本与前提：无事之日 ≈ 一次很短的新会话（跑脚本 + 一行 NO-OP）；drift 日才真正耗 token。
**需要 DSH 当时在运行**（桌面端或 web 后端）；停机期间只补投最近一次。

### 5.2 W2 — 系统计划任务（无事之日零 token）

Windows 计划任务（或 cron）每天直接跑检测器，只有退出码 10 时才起一个 headless 会话：

```powershell
# 触发条件：退出码 10（定时巡检跟 next 通道，见 §2）
node <repo>\scripts\host-version-watch.mjs --channel next --json
if ($LASTEXITCODE -eq 10) {
  dsh headless "按 <repo>\docs\host-watch.md §6 修正 dsh 宿主新版本的兼容问题"
}
```

注意：`dsh headless` 的一次性 runner **不消费 agent 预设**（见 known-issues 真机结论），
所以没有 Enhance 预设的深度工作协议；无人值守还要考虑审批策略（§7）。适合"机器一直开、
不想在无事之日花任何 token"的场景。

### 5.3 W3 — GitHub Actions（异地告警，不自动改代码）

在 `.github/workflows/` 加一个 `schedule: cron` 的工作流：跑检测器，退出码 10 时用
`gh issue create` 开一个带 `host-upgrade` 标签的 issue。好处是不依赖本机开机与 DSH 运行；
坏处是只提醒、不修正。可与 W1 并存（W1 负责修，W3 负责异地留痕）。

### 5.4 对比

| 接线 | 无事之日 token | 需要 DSH 在运行 | 能自动改代码 | 适合 |
|---|---|---|---|---|
| W1 原生定时任务 | 少量（一行 NO-OP 的会话） | 是 | 是（巡检会话里直接修） | 日常主力 |
| W2 系统计划任务 | 0 | 否 | 是（headless，需审批策略） | 机器常开、极致省 token |
| W3 GitHub Actions | 0 | 否 | 否（只开 issue） | 异地留痕/团队可见 |

## 6. 触发后的 Coding 修正 runbook（巡检会话照此执行）

**红线**：不删测试/不放宽断言来变绿；不在全绿前改 `host-baseline.json`；不 push、不发布；
不改真实 profile。

0. **确认本机宿主**：桌面端 `(Get-Item '<install>\DeepSeek Harness.exe').VersionInfo.FileVersion`
   或 `dsh --version`。若本机还没升级到 latest，类型/静态兼容可以先做，真机验收
   （`pnpm qa:preset`）留到宿主升级后补——报告里必须写"待真机"。
1. **读上游变更**：`npm view @deepseek-ai/dsh@<v> --json`；对照
   `@deepseek-ai/dsh-agent`、`dsh-agent-preset`、`dsh-tool-subagent`、`dsh-tool-fs`、
   `dsh-tools`、`dsh-session` 的版本与 dist-tags。需要读源码时 `npm pack` 解包到
   `.host-watch/upstream/`（该目录已在 .gitignore），不要解进仓库源码树。
   读完后先判断这些差异是否触及本插件使用的面（事件、服务、配置字段、预设行、工具行、依赖）：
   **无关** → 不修改源码，执行第 3–7 步门禁确认无回归，全绿后执行第 10 步推进基线并结束；
   **有关** → 继续第 2 步及之后的 Coding 修正。
2. **对齐编译版本**：把 `devDependencies` 里的 `@deepseek-ai/dsh-*` 提到新宿主版本
   （`pnpm add -D ...@<v>`），`pnpm install`。
3. **类型与事件契约**：`pnpm typecheck`；失败项通常是上游改名/删除的 Config 字段或事件——
   `tests/host-contract.test.mjs` 会点名未声明的事件绑定（P0-10 的教训：名字不存在时
   监听器**静默永不触发**）。按新宿主 typings 修，不要放宽 pin。
4. **单测**：`node --test --test-isolation=none`。**原因**：DSH 沙箱禁止子进程管道
   （`spawn` 默认 `stdio:'pipe'` 会 EPERM），而 `node --test` 默认要起子进程跑测试文件；
   `--test-isolation=none` 同进程运行，窗口内等价。仓库外的终端直接用 `pnpm test`。
5. **构建与载荷**：`pnpm build` → `pnpm check:pack`。
6. **打包安装验收（零 token）**：`pnpm qa:pack`（真 tarball → 一次性 profile）。
7. **预设真机验收（零 token）**：`pnpm qa:preset`——`enhance` 预设不得是 `broken`。
   这一步必须对着**新版本宿主**跑；宿主没升级就记"待真机"，不能标绿。

   **沙箱内（DSH 会话 / 巡检定时任务）跑门禁的固定做法**（2026-12-07 实测）：
   - 单测用 `node --test --test-isolation=none`（`node --test` 默认起子进程走管道，沙箱禁）。
   - `check:pack` / `qa:pack` 把 `npm_config_cache` 指到可写目录（本机默认
     `<npm-cache>` 不可写）。
   - `qa:pack` 还要把 `USERPROFILE` / `LOCALAPPDATA` / `APPDATA` 指到可写目录：dsh 拉起的
     pnpm 会在 `…\AppData\Local\pnpm-store-operation-locks` 上 EPERM。
   - 要验"registry 最新版"而不是本机旧的 CLI 时，把该版本装到临时前缀
     （`pnpm install --ignore-workspace`）并把它加进 `PATH` 最前面；`DSH_HOME` 指向隔离
     home（脚本拒绝在默认 home 上删除/重建 profile）。
   - `qa:pack` / `qa:preset` / `check:pack` 已在 `qa/spawn-capture.mjs` 里内置"管道被拒 →
     临时文件捕获"的回退，所以这些命令在沙箱里不会被 `spawn EPERM` 直接打断。
8. **上游改了预设/工具行**：`pnpm sync:enhance-preset` 重新生成 `cordis.patch.yml`，
   同步 `tests/presets-pin.test.mjs` 的字节钉，重跑 3–7。
9. **文档与证据**：更新 `docs/known-issues.md` 的"当前基线"、README 的兼容性说明、
   CHANGELOG；证据按仓库纪律落盘（真实 LLM 驱动写 `.dsh-enhance/evidence/`；巡检结果
   自动落 `.host-watch/evidence/`）。
10. **推进基线（仅当 3–7 全绿）**：`node scripts/host-version-watch.mjs --accept <v>`，
    确认再跑一次输出 `ok: 宿主 <v> 已验证`（退出码 0）。
11. **提交与交回**：提交到分支 `host-upgrade/<v>`（不 push）。报告：变更摘要、每个门的
    结果与证据路径、未闭环项（尤其"待真机"）、以及是否执行了 `--accept`。

## 7. 无人值守边界（重要）

- **沙箱**：workspace-write 下可以改仓库，但 `.dsh-enhance`、`.omd` 这类代理状态目录不可写，
  `spawn` 的管道受限，审批弹窗可能阻塞。巡检 prompt 因此要求"能做就做、做不了就报告"，
  而不是硬闯。
- **不自动发布**：发布是 `docs/releasing.md` 的人工门（tag 只钉 CI 绿的提交、附件字节核验）。
- **不自动改本机 profile**：P0-15 的教训是"包名 / 安装名错配会静默让设置面消失"；
  profile 变更必须人工确认。
- **`.git` 可能不可写**（2026-12-14 实测）：本机 `.git` 上有一条针对当前用户的显式拒绝项，
  沙箱会话里 `git add/commit/branch` 报 `Unable to create '.git/index.lock': Permission denied`。
  这时**不要**改权限或绕过，停在 §6 第 11 步"提交与交回"，把改动留在工作区并报告，
  由用户在普通终端提交。
- **失败即停**：任何门红且 30 分钟内无法定位，保留分支与日志、报告"需要人工"；
  不要降级基线、不要跳过 qa 门。

## 8. 暂停 / 关闭

- 删除定时任务：`schedule_edit` 的 `action=delete`（或改成只跑 `--json` 的只读巡检）。
- 检测器本身零依赖，随时可以在终端手动跑；不依赖 DSH 定时任务。

## 9. 变更记录

- 2026-12-07：检测器 `scripts/host-version-watch.mjs` + 基线 `host-baseline.json` +
  单测（16 例）+ 本文档落地。首次实跑：latest `0.2.2-rc.5` vs verified `0.2.1-rc.5`，exit 10。
- 2026-12-07（同日第二轮）：巡检触发并完成 0.2.2-rc.5 兼容修正——`list_agents` 子路径行删除、
  devDeps/lockfile 对齐、QA 驱动沙箱回退；`typecheck`/`build`/`check:pack`/`qa:pack` 21/21/
  `qa:preset` 10/10 全绿，基线推进到 `verifiedHost=0.2.2-rc.5`。定时接线见 §5。
- 2026-12-08：定时任务首次自动投递（DSH 停机期间错过 09:30，启动后补投）→ `NO-OP`：
  `latest = verified = 0.2.2-rc.5`（evidence `.host-watch/evidence/2026-12-08-latest.json`），
  未改代码。
- 2026-12-14（第二轮）：`next = 0.3.0-rc.1` 触发并按 §6 完成跨次升级（4 处适配、门禁全绿、
  基线 `--accept 0.3.0-rc.1`），记录见 §4.1。
- 2026-12-14：定时巡检通道切到 `next`（`--channel next`）。理由：dsh 仍在内测，`latest` 可能缺失/
  滞后，而桌面端与 CLI 推给用户的是 `next`。当日 `next = 0.3.0-rc.1`（`latest = 0.2.2-rc.5` 已是
  基线）；脚本默认值与手动命令不变，新增 `pnpm watch:host:next`。
