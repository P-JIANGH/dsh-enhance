# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the
version scheme is [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Detailed rationale for each decision lives in `docs/` (the ledger in
`docs/known-issues.md` records what was measured, and why it changed).

## [Unreleased]

### Added

- **宿主版本巡检（host watch）**：`scripts/host-version-watch.mjs` 拿 npm
  `@deepseek-ai/dsh` 的 dist-tag 与 `host-baseline.json` 的"最后完整验收版本"比较，用
  退出码表达结论（`0` 无事 / `10` 有新宿主 / `2` 巡检失败），`pnpm watch:host` 手动跑；
  `docs/host-watch.md` 给出 DSH 定时任务、系统计划任务、GitHub Actions 三种接线与 Coding
  修正 runbook。为什么：0.2.1 的 `tool-subagent` 字段删除把 `enhance` 预设打成 broken 时，
  没有任何机制提醒"宿主已经变了"。
- **`qa/spawn-capture.mjs`**：子进程捕获在管道被沙箱拒绝时退回临时文件，让
  `check:pack` / `qa:pack` / `qa:preset` 能在 DSH workspace-write 会话（也就是巡检定时
  任务）里跑完，而不是全部假红。

### Fixed

- **宿主 0.4.0-rc.1 的 LLM 类型声明入口迁移**（验收于 2026-12-27）：alpha.3 起
  `MessageSourceMap` 改为在 `@deepseek-ai/dsh-llm/types` 上合并，本插件已将
  `src/shared/provenance.ts` 与 `tests/host-contract.test.mjs` 迁到新入口，避免根/子路径
  两处声明合并被 TypeScript 静默丢弃。Cordis `std:timer`、`ctx.agentLoop.create()` 移除、
  `ctx.sessionSearch`、`workspace/session-stop` 的 `sessionIds`、forge 子服务与 PTC
  `executionMode` 移除等 0.4.0-alpha.2/rc.1 变更经搜索与类型检查确认本插件未使用。
- **宿主 0.4.0-alpha.1 移除了 workflow/Ralph 工具**（验收于 2026-12-24）：上游停止发布
  `@deepseek-ai/dsh-workflow-ptc` / `@deepseek-ai/dsh-tool-workflow` 的 0.4.x 构建并移除
  `workflowEngine` 隔离，预设里的 `workflow-ptc`、`tool-workflow` 行在真机上报 `never started`，
  整条 Enhance 预设 `broken`。已从生成器与 `cordis.patch.yml` 删除这两行与 isolation 并展平
  delegation 分组（预设行数 31 → 29）；`tests/presets-pin.test.mjs` 改为钉住这些退役行不再出现，
  并明确禁止 `workflowEngine` 隔离回归。
- **宿主 0.3.0 的四处适配（2026-12-14，验收于 0.3.0-rc.1）**：`SessionHeader.origin` 新增
  `'side' | 'rewind'`（`DelegationHeader` 放宽，委托判定仍只认 `'subagent'`）；`tool-fs.applyPatch`
  改为跟随 `edit`，`apply_patch` 因此进入 Enhance 与 Task 的工具面——已加入 `WRITE_TOOLS`
  写令牌守卫，Task 预设描述同步；0.2.3-alpha.2 起 `dsh-headless` 自带 `agentPresets`，headless
  里五条预设行不再 pending，`qa:pack` 按宿主版本分流期望；两个 QA 驱动的"宿主是 0.2.x"
  版本门改成 `≥0.2.0` 语义比较。

### Changed

- `devDependencies` 的 `@deepseek-ai/dsh-*` 从 `0.4.0-alpha.1` 对齐到 `0.4.0-rc.1`
  （`cordis ^4.3.0`、`schemastery ~3.21.0`），`pnpm-lock.yaml` 与
  `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 同步。
- `devDependencies` 的 `@deepseek-ai/dsh-*` 从 `0.3.0-rc.1` 对齐到 `0.4.0-alpha.1`
  （`cordis ^4.2.2-alpha.3`、`schemastery ~3.20.2-alpha.3`），`pnpm-lock.yaml` 与
  `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 同步。
- `devDependencies` 的 `@deepseek-ai/dsh-*` 从 `0.2.2-rc.5` 对齐到 `0.3.0-rc.1`
  （`cordis ^4.2.0`、`schemastery ~3.20.0`），`pnpm-lock.yaml` 同步。

## [0.1.4] — 2026-11-13

Fixes the **Enhance preset breaking on dsh 0.2.2** — the desktop host release
from 2026-11-04 (0.2.2-rc.1). No plugin tool, command, prompt section or config
field changed; the shipped agent-preset composition did, and so did the
`devDependencies` host baseline.

### Fixed

- **`preset-enhance` reported "load failed" again and sessions bound to it
  refused to open.** `@deepseek-ai/dsh-tool-subagent-control` dropped its
  `./list-agents` export map entry in 0.2.2 (`registerListAgents()` moved into
  the package's own `apply`, and the shipped `standard` preset no longer carries
  a row for it). Our `tool-subagent-list-agents` row therefore imported nothing,
  the Loader entry never got a fiber, and the preset registry reported
  `tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started`
  — one unusable row marks the whole preset `broken`. The row is removed from
  the generated patch; on 0.2.2 the `tool-subagent-control` row itself registers
  `list_agents`. Cost, recorded honestly: on hosts ≤ 0.2.1 the `list_agents`
  tool is now absent (those versions only shipped it through the retired
  subpath) — a smaller tool surface, never a broken preset.

### Changed

- **`devDependencies` re-aligned to the host the desktop app actually ships,
  `@deepseek-ai/*@0.2.2-rc.1`** (`cordis` `4.1.0`), and
  `@deepseek-ai/schemastery` raised from `~3.18.4` to `~3.19.0` — every 0.2.2
  host package depends on 3.19, and keeping 3.18 alongside it gave pnpm two
  copies, which made `tsc` fail with `TS2742 The inferred type of 'Config'
  cannot be named without a reference to …schemastery@3.19.0`. No host API
  used by the plugin changed: typecheck, the event-binding contract test and
  both zero-token real-host acceptances pass against 0.2.2-rc.1.

### Verified

- `pnpm qa:preset` on the real desktop host **0.2.2-rc.1**: RED before the fix
  (the `never started` line above), GREEN after it (`enhance` has no `broken`,
  `rows=31`, port released). `pnpm qa:pack` 21/21, `pnpm test` 213/213,
  `pnpm check:pack` PASS (73 files).

## [0.1.3] — 2026-10-30

Fixes the **Enhance preset breaking on dsh 0.2.1** — the desktop host that
started shipping on 2026-10-17. No plugin tool, command, prompt section or
config field changed; the shipped agent-preset composition did. Verified on the
real 0.2.1-rc.2 host and re-verified on the current nightly, 0.2.1-rc.5, where
the preset still mounts with no `broken` row.

### Fixed

- **`preset-enhance` reported "load failed" and sessions bound to it refused to
  open.** `@deepseek-ai/dsh-tool-subagent` deleted its `persona` and `toolFilter`
  config fields, and a row that still sets either throws at activation
  (`tool-subagent: persona is no longer supported; configure persona and tool
  plugins in an Agent Preset and select it with agentPreset (spawn only)`). All
  four `dsh-enhance-subagent-*` rows used them, so the preset registry marked the
  whole preset `broken` — the picker showed a load failure and `retain()` rejected
  the preset with `agent-preset/invalid`. Each role's persona and tool surface now
  lives in its own child agent preset (`dsh-enhance-scout` / `-librarian` /
  `-reviewer` / `-task`, orders 11–14) composed of `@deepseek-ai/dsh-persona`,
  `agent-instructions`, `time-context`, the role's tool rows and the compaction
  group; the tool row selects it with `agentPreset`. The retired `toolFilter`
  allowlists are reproduced exactly through tool config **on 0.2.1 hosts**
  (`tool-fs` gained its `read`/`readImage`/`write`/`edit` switches and
  `tool-subagent` its `agentPreset` field in 0.2.1; on a 0.2.0 host both keys are
  unknown — schemastery passes them through — so the four scoped tools inherit
  the parent composition instead: degraded, not broken). scout/reviewer get
  `read`/`glob`/`grep` (`tool-fs` with `write`/`edit`/`readImage` off),
  librarian adds `web_search` (`fetch` stays off), task adds `write`/`edit` and
  `tool-todo`.

### Changed

- **The session roster now shows `Scout` / `Librarian` / `Reviewer` / `Task`
  beside `Enhance`.** The host lists every registered preset and offers no hide
  field, so scoping a subagent's persona and tools necessarily adds selectable
  compositions. They are usable on their own (a narrow-tool session), which is
  why they carry descriptions rather than internal names.
- **The Enhance composition mirrors the 0.2.1 shipped `standard` preset**: it
  gains `time-context`, `command-goal` and `present`, drops the persona's
  `{{cwd}}` suffix and the removed `backgroundMode` field, and carries 0.2.1's
  plan-mode section text. `tool-schedule` is deliberately **not** declared:
  there is no `@deepseek-ai/dsh-tool-schedule@0.2.0-rc.2` build, and a preset row
  naming a package the host does not carry fails its import and breaks the whole
  preset, so the row waits for the supported-host floor to move.
- **`AGENTS.md`, `README(.en).md`, `docs/roles.md` and
  `docs/installing-plugins.md`** now describe the child-preset mechanism, the
  roster consequence and the `tool-schedule` omission instead of claiming this
  bundle ships exactly one preset.

### Added

- **`qa/preset-mount-drive.mjs` (`pnpm qa:preset`) — zero-token preset-mount
  acceptance.** `pnpm qa:pack` only ever saw `preset-enhance` as *pending*
  (headless has no `agentPresets` service), so it never mounted the preset and
  could not catch this class of defect. The new driver composes the Web surface
  (`dsh-base` + `dsh-web-app` + this plugin) in an isolated home, reads
  `agentPresets.compositionInventory()` through a probe row, and fails whenever
  the `enhance` preset — or any other preset — is `broken`.
- **`tests/presets-pin.test.mjs`** pins both halves of the new contract: the
  roster (Enhance + four role presets, each referenced by exactly one scoped
  tool) and the host shape (no `persona`/`toolFilter`/`backgroundMode` on
  `tool-subagent` rows; every `agentPreset` names a declared preset; per-role
  write/web/todo surfaces). It also pins the 0.2.1 baseline rows and the
  deliberate absence of `tool-schedule`.

[0.1.3]: https://github.com/P-JIANGH/dsh-enhance/releases/tag/v0.1.3

## [0.1.2] — 2026-10-10

The first release published through the GitHub Packages workflow. Nothing about
plugin behaviour changed; the test suite became portable and CI now proves it.

### Fixed

- **`desktopRootOf` parsed Windows paths with the host's `path` semantics.** The
  function's input domain is a Windows shim path (`…\dsh.cmd`), but it used
  `path.dirname`, which on Linux is the POSIX version: five iterations over a
  backslash-separated path turned it into `'.'` instead of the application root. It now
  uses `win32.dirname`. This was invisible until the suite first ran on Linux — the
  publish workflow was that first run, and it failed on exactly this test.
- **The "a state with no timestamp counts as stale" write-token test never built such a
  state.** Its `seed()` helper filled `exec_holder_at` with `Date.now()` and the pid with
  the live test process, so the case being asserted could not occur; it passed only when
  writing the file happened to cross a millisecond boundary (`now - stampedAt > 0`). It
  now deletes the fields explicitly, and a complementary control asserts that a holder
  stamped exactly at `now` with a live process is *not* stale — together they pin the
  rule without depending on timing.

### Changed

- **CI runs on `windows-latest` and `ubuntu-latest`.** The workflow previously said, in
  its own header, that Windows-only was a deliberate choice because the suite had
  platform assumptions, with cross-platform left as a v2 item. Those assumptions were
  the two defects above, and they surfaced in a *release* run instead of in CI. With them
  fixed, the Linux leg exists so this class of failure is caught before a merge rather
  than at publish time. Only the CRLF skill-tree regression stays Windows-only, because
  CRLF is a Windows checkout property.

[0.1.2]: https://github.com/P-JIANGH/dsh-enhance/releases/tag/v0.1.2

## [0.1.1] — 2026-10-10

A packaging release: **nothing about plugin behaviour changed**. The plugin row id
(`dsh-enhance`), the prompt section names (`dsh-enhance/work-rules`,
`dsh-enhance/enhance-mode`), the tool names, the config namespace and the settings
page key all stay the same, so existing `cordis.patch.yml` overrides keep working
unchanged.

### Changed

- **The npm package is now `@p-jiangh/dsh-enhance`** (it was
  `@dsh-enhance/dsh-enhance`). Reason: GitHub Packages documents the package scope as
  the **repository owner** — `@my-org/test` is published to the `my-org/test`
  repository — and names/scopes must be lowercase. `@p-jiangh` matches this
  repository, so the plugin can be published to a registry without an organisation.
  The project name is still **dsh-enhance**; only the package name carries the scope.

### Added

- **`.github/workflows/publish-github-packages.yml`** — publishes to GitHub Packages
  on manual dispatch, authenticating with the workflow's own `GITHUB_TOKEN`
  (`packages: write`), so no personal access token is involved. It asserts that the
  checked-out commit **is** the `v<version>` tag before publishing, which keeps the
  "publish from the tag, never from master" rule enforced by machine rather than by
  discipline.
- The channel itself is documented in `docs/releasing.md` §5.5, including the part
  that matters to users: GitHub Packages requires an access token to **install**
  packages too, even public ones, so it is an alternative channel and not a
  replacement for the token-free release tarball.

[0.1.1]: https://github.com/P-JIANGH/dsh-enhance/releases/tag/v0.1.1

## [0.1.0] — 2026-10-09

First release: M1–M6 of `docs/architecture.md` plus the settings surface. It is an
oh-my-zsh-style bundle for DeepSeek Harness — install it into a profile and the
capabilities below are simply there.

### Added

- **Packaged skills** (`code-review`, `git-workflow`, `tdd`) exposed through the
  standard `skill` tool.
- **`dsh-enhance/work-rules`** — a persistent system-prompt section carrying the
  working-rules discipline; `workRules: ''` removes it.
- **`dsh_enhance_doctor`** — one tool that reports live assembly state (plugin
  loaded, registered skills, effective config) with an actionable next step.
- **Human commands** `/doctor` and `/boulder` in the `/` menu: zero tokens, never
  part of the model's history.
- **Guards + delivery gate** — write-existing / path-traversal / bash-read guards,
  a rules injector that reads this bundle's own `.dsh-enhance/rules/*.md`, and a
  completion-claim gate that binds a work item to its `verify` script plus a
  sha256 protected-file manifest (any edit after the snapshot is `tampered`).
- **Boulder work tracking** — CAS state, an exclusive write token, and
  start-work / delivery-gate hooks. Goals are **native** (`ctx.goals`), not ours.
- **Worktree tools** — `worktree_create` / `worktree_list` / `worktree_cleanup`,
  wired into boulder.
- **Advisor** — a companion reviewer that follows every main session: it reads
  each turn's transcript increment and steers back at most one emission
  (`nit` / `concern` / `blocker`) through an emission guard.
- **The `Enhance` agent preset** (id `enhance`) — a single preset row declared by
  this bundle's patch: it keeps orchestration (scout / librarian / reviewer /
  task as scoped subagents behind tool filters) and mounts the deep-work contract
  as a persistent prompt section. Install the bundle and the preset is simply in
  the roster; there is no install step and nothing is written to your home.
- **A settings page on the built-in Plugins panel** — six switches plus the
  advisor model, edited in place and applied immediately (writes the user layer
  of your profile patch; every field can be reset independently).

### Changed

- **Deep work is preset-scoped, not keyword-triggered.** The retired
  `ulw` / `ultrawork` trigger injected a contract when a token appeared in user
  input; the honest seat for "what a session is made of" is the agent preset, so
  the contract now lives in `enhance-mode` and only sessions on the Enhance
  preset carry it. No trigger word, no exit action.
- **One preset, not six.** The five role presets (planner / scout / librarian /
  task / reviewer) were retired as presets: those four roles ship as scoped
  subagents *inside* Enhance, which is what the roster should show.
- Development dependencies now match the runtime this bundle targets
  (`@deepseek-ai/*` at `0.2.0-rc.2`, `cordis` 4.0.4) instead of a different major
  line, so `tsc` checks the code against the host it actually runs on.
- Host-supplied packages follow the first-party convention: `schemastery` is a
  dependency (a pure data library, safe to duplicate — the host recognises native
  schemas through the global `Symbol.for('schemastery')`), while `cordis` and
  `dsh-llm` are optional peers, because the harness's runtime resolver already
  supplies installation and bundle packages to plugins.

### Fixed

- **A CRLF checkout made every packaged skill disappear.** `parseSkillBody` anchored
  its frontmatter fence with `\n`, so a checkout with `core.autocrlf=true` — git's
  Windows default, and therefore the `github:` install path on Windows — produced a
  tree where `list()` returned nothing: the directory existed, the plugin loaded, the
  doctor said it was fine, and not one skill was contributed. On a fresh repository
  this was caught by CI's first run, not by the local suite, because the local
  checkout happened to be LF. The parser now normalises line endings, `skills/**` is
  pinned to `eol=lf`, and CI rewrites the skills to CRLF and re-runs the tests so the
  guard no longer depends on how anything is checked out.
- **Two default-on hooks never fired.** `start-work` (`workTracking`) and the
  rules injector (`guards`) were bound to `agent/session-start`, an event that
  does not exist in the 0.2.0 catalogue — a listener on a name nobody emits fails
  silently. Both now bind `agent/created`, honour its contract (dispatched
  serially and awaited before agent creation resolves), and skip delegated
  children, so a subagent can never claim the write token.
- **Injections no longer claim to be the human.** Every user-role message this
  bundle creates was stamped `source: { kind: 'user' }`; the harness's own
  vocabulary says a producer declares its own kind, so all five call sites now
  stamp `plugin:dsh-enhance` and stay distinguishable from what you actually typed.
- Packaging: no host-supplied service package is declared as a dependency any
  more, so nothing is hoisted into a profile to shadow the host's copy (a
  duplicate of `dsh-llm` breaks module-level identity).
- QA: the launcher now resolves the desktop host (0.2.0-rc.2) instead of silently
  falling back to an old CLI, and the new `pnpm qa:pack` gate installs the real
  tarball into a throwaway profile and asserts the whole path, including that
  plugin loading needs nothing but the host.

### Removed

- Goal storage and the `goal_*` tools (native `ctx.goals` +
  `dsh-goal-round-driver` cover it; two near-identical APIs make the model guess).
- The `AGENTS.md` re-read (`@deepseek-ai/dsh-agent-instructions` owns that chain).
- The todo-continuation driver and the `orient` session-start hook (the event it
  bound does not exist in 0.2.0).
- Directory-based preset installation, `/presets`, the `postinstall` script and
  every write to your home directory: presets are patch rows, and installing this
  bundle is the only action.

### Compatibility

- The **preset row** needs dsh ≥ 0.2.0 (row-based preset registry). On older CLIs
  the row is reported as an inactive entry rather than failing installation.
- Presets are only selectable on the Web/desktop surface, so a headless-only
  profile prints one expected line at startup
  (`preset-enhance … pending (waiting for service: agentPresets)`); the plugin
  itself works there.

[0.1.0]: https://github.com/P-JIANGH/dsh-enhance/releases/tag/v0.1.0
