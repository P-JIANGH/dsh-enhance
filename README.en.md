# dsh-enhance

[![CI](https://github.com/P-JIANGH/dsh-enhance/actions/workflows/ci.yml/badge.svg)](https://github.com/P-JIANGH/dsh-enhance/actions/workflows/ci.yml)

An oh-my-zsh-style enhancement bundle for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(`dsh`). One install gives you packaged skills, a persistent working-rules prompt
section, a diagnostic doctor tool, and a growing v2 surface: work tracking
(boulder + write token; goals stay **native**), guards with a delivery gate,
worktrees, a companion-review advisor runtime, and an orchestrator preset
**Enhance** (id `enhance`) that dispatches scout / librarian / reviewer / task as
scoped subagents — and carries a deep-work contract (`enhance-mode`) as a
persistent, preset-scoped system-prompt section.

> 中文说明见 [README.md](README.md)（本文件是英文版）。

## What you get

| Capability | What it does | How to turn it off |
|---|---|---|
| **Packaged skills** (`code-review`, `git-workflow`, `tdd`) | Skills shipped with the bundle, exposed through the standard `skill` tool | always on |
| **work-rules section** | A persistent system-prompt section (`dsh-enhance/work-rules`) holding the FDE-aligned working discipline: verify facts first, calibrate questions by risk, keep changes minimal and symmetric, deliver with evidence, and control context/parallelism | `workRules: ''` |
| **doctor tool** | `dsh_enhance_doctor` reports live assembly state (plugin loaded, registered skills, effective config) and an actionable next step | `doctorTool: false` |
| **Human commands** (`/doctor`, `/boulder`) | Entries that belong to this bundle in the `/` menu; results render in the UI only — no tokens, never part of the model's history | `commands: false` |
| **Guards + delivery gate** | write/edit path guards (plus apply_patch when it carries a structured `file_path`; patch text itself remains the host fs backend's responsibility; relative paths resolve against the session root), a rules injector that reads `.dsh-enhance/rules/` fresh, and a negation-aware completion-claim gate bound to a `verify` script plus a **repo-relative sha256 protected-file manifest**. `unmeasured`, `failed`, and `tampered` never pass or settle work, evidence bindings are immutable once set, and an unfinished native goal keeps a claim as a progress report | `guards: false` |
| **Work tracking** | boulder (cross-process O_EXCL file lock around read-modify-write + atomic rename) + write token + start-work / delivery-gate hooks. **Goals are native**: `create_goal` / `get_goal` / `update_goal` + `dsh-goal-round-driver` | `workTracking: false` |
| **Worktrees** | `worktree_create` / `worktree_list` / `worktree_cleanup` wired into boulder; default base is the sibling `<repo>-worktrees/` outside the main working tree, and only sessions actually inside a registered worktree get the token-free parallel channel | `worktree: false` |
| **enhance-mode section** | A deep-work contract tightened with FDE practice, contributed as `@p-jiangh/dsh-enhance/enhance-mode` and mounted **only inside the Enhance preset**: sessions on that preset always carry it, covering fact-checking and a light plan, risk-tiered questions, self-verifiable research before asking the user, six-field delegation briefs, three-layer verification, and a concise handoff; sessions on any other preset never see it. No trigger word, no exit action | not in the preset, not present (`preset-enhance` row) |
| **Advisor** | A tool-free independent review call following every main session (never delegated children). Each call receives at most 8000 chars of text increment (tool results and plugin-injected context excluded) and can steer back one suggestion (`nit` / `concern` / `blocker`); one in-flight call per agent, one emission per 30s, an 800-char body cap, and a 6000-char cumulative injection budget per session | `advisor: false` |
| **Agent presets** | This bundle contributes **five preset rows**: the main **Enhance** preset (id `enhance`, orchestrator + persistent enhance-mode section) and four role child presets — Scout / Librarian / Reviewer / Task — selected by the `subagent_*` tools. They are declared by the bundle patch (`cordis.patch.yml`) — **there is no install step**. The `standard` / `ptc` / `minimal` / `cordis` roster entries come from upstream; the host lists every registered preset and offers no hide field | see `docs/modes.md` and `docs/roles.md` |
| **Settings page** | The built-in Plugins panel shows a config entry on this bundle's row: six switches plus the advisor model, applied as you save (written to the user layer of your profile patch; each field resets independently) | nothing to configure; only `workRules` still needs YAML |

## What you will see after installing

A bundle is a **profile-level** plugin: it mounts when the profile starts and
**every session shares it**, so it is already active without picking a preset
(`dsh_enhance_doctor` reports "plugin loaded: yes").

| You see | How to reach it | Needs |
|---|---|---|
| **Packaged skills** in the `/` menu | type `/`, or type `/tdd` directly — a typed skill name injects its body for that turn, deterministically | the bundle mounted |
| **This bundle's commands** `/doctor`, `/boulder` | type `/` and pick one (both take no arguments; Enter runs them) | `commands: true` (default) |
| **The `Enhance` preset** | pick it in the preset menu next to a new session's title, or set it as the default in settings | the bundle mounted (the preset row rides with it) |
| **Model-facing tools** `dsh_enhance_doctor`, `boulder_*`, `worktree_*` (goals use the native `create_goal` / `get_goal` / `update_goal`) | just let the model use them, or ask it to "run dsh_enhance_doctor" | the matching switch (all on by default) |
| **This bundle's settings page** | sidebar → Plugins panel → `@p-jiangh/dsh-enhance` → its row's config entry | desktop app or loopback Web (the browser half ships with the bundle) |

Two easy misunderstandings:

- **A preset is fixed when the session is created.** Upstream refuses to switch a
  live session's preset (its history was produced under the previous tool
  surface). To try **Enhance**, create a new session; setting a new default only
  affects sessions created afterwards.
- **enhance-mode is not an instruction and not a trigger word** — it is a
  persistent prompt section scoped to the Enhance preset. The row-based preset
  registry requires **dsh ≥ 0.2.0** (see `docs/installing-plugins.md`).

## Install

You need the `dsh` CLI (npm: `@deepseek-ai/dsh`). **Replace `<your-profile>` with the
profile you actually run**: `desktop` for the desktop GUI, `web` for the loopback web
UI, `headless` for headless use.

```sh
# 1) release tarball (recommended: no build step, no allowlist; measured at 9 seconds)
#    replace the version with the newest one (see the Releases page); the asset name is the
#    package name without scope symbols, then -<version>.tgz
dsh plugin --profile <your-profile> add \
  https://github.com/P-JIANGH/dsh-enhance/releases/download/v0.1.3/p-jiangh-dsh-enhance-0.1.3.tgz

# 2) GitHub Packages (registry source; 0.1.3 is published there)
#    needs a classic GitHub token with `read:packages`, plus the scope and auth lines in
#    ~/.npmrc — see docs/installing-plugins.md §3.2 (not published on npmjs)
dsh plugin --profile <your-profile> add @p-jiangh/dsh-enhance

# 3) GitHub source (tracks master; the package builds itself through `prepare` — see the note below)
dsh plugin --profile <your-profile> add github:P-JIANGH/dsh-enhance

# 4) a local checkout
dsh plugin --profile <your-profile> add ./path/to/dsh-enhance

# 5) a live link for debugging (points at your checkout; run `pnpm build` after src/ edits)
dsh plugin --profile <your-profile> add link:<checkout>
```

> **A wrong profile name is created silently.** `dsh plugin` creates a profile that
> does not exist, without complaining, so copying the example name verbatim installs
> the plugin into a profile the desktop app never loads — it looks installed and does
> nothing in the UI. Check first with `ls $DSH_HOME/profiles` (default `~/.dsh/profiles`).
>
> **The desktop profile is managed exclusively by the Electron application**: the CLI
> refuses it (`profile "desktop" is managed exclusively by the Electron application`).
> Install into the GUI profile from the app's plugin panel; the CLI is for `web`,
> `headless` and profiles you created yourself.

> The package name is `@p-jiangh/dsh-enhance` — **not** the bare name
> `dsh-enhance`, which is a different, unrelated name on npm. The five forms
> resolve by path, URL or repository, so the package name never appears in the
> command.

> **Two frictions with the source install (form 3)**: pnpm ≥10 blocks a git
> dependency's `prepare` build until you add the exact key from `dsh plugin`'s error
> to the profile's `pnpm-workspace.yaml` under `allowBuilds`; that key contains the
> **commit**, so it changes with every release, and it contains `:` and `#`, so YAML
> needs it **quoted**:
> ```yaml
> allowBuilds:
>   "@p-jiangh/dsh-enhance@git+https://github.com/P-JIANGH/dsh-enhance.git#<commit>": true
> ```
> Prefer form 1 if that is annoying — the tarball already ships the built `lib/`.
>
> **Network**: on networks where `github.com` is not directly reachable, git can use a
> proxy scoped to GitHub only:
> `git config --global http.https://github.com.proxy http://127.0.0.1:<port>`
> (pnpm fetching the tarball honours `HTTPS_PROXY` instead).

Verify what the profile will actually assemble:

```sh
dsh --profile <your-profile> --dump-config   # look for a "# == " layer header; it carries the bundle name the profile records (@p-jiangh/dsh-enhance on a fresh install)
```

### Presets (no install step)

Presets are declared by the bundle's patch layer, **not** by a directory:
`cordis.patch.yml` inserts this bundle's plugin row, the **four role child
presets**, and the `preset-enhance` row (`@deepseek-ai/dsh-agent-preset`). Mount
the bundle and **Enhance** appears in the roster. There is no `/presets install`,
no `postinstall`, and the plugin never writes to your home directory at startup.

`config.plugins` is the session agent's **entire** composition (**there is no
inheritance**): the Enhance preset lists its persona (a `prefix` — the persona
prose), `agent-instructions` (the AGENTS.md chain), tool rows, four scoped
subagents, and the `@p-jiangh/dsh-enhance/enhance-mode` row.

> **Why Scout / Librarian / Reviewer / Task are in the roster too (since
> 2026-10-19)**: dsh `0.2.1` deleted `@deepseek-ai/dsh-tool-subagent`'s `persona`
> and `toolFilter` config fields — upstream now requires a role's persona and
> tool surface to live in an Agent Preset that the tool selects with
> `agentPreset`. Each role composition is therefore a real preset: the four
> `subagent_*` tools use them, and you can also select one directly (you get a
> narrow-tool session, read-only or writable). The host lists **every**
> registered preset and offers no hide field, so their presence is a direct
> consequence of that mechanism, not this bundle adding four presets.

> **Three host changes in dsh 0.3.0 (since 2026-12-14; devDependencies align to `0.3.0-rc.1`, patrol baseline at the time was `0.3.0-rc.4`)**: ① `SessionHeader.origin` adds `side` / `rewind` (delegation detection still only treats `subagent` as delegated); ② `tool-fs.applyPatch` follows `edit`, so tool surfaces with `edit: true` (Enhance itself and the `Task` child composition) now also expose `apply_patch` — it is covered by the write-token guard (`WRITE_TOOLS`) and by the path guard when it carries a structured `file_path` (patch text itself remains the host fs backend's responsibility); ③ from 0.2.3-alpha.2 the shipped `dsh-headless` includes the `agentPresets` registry, so the five preset rows are no longer pending in a headless profile.

> **dsh 0.4.0 removed workflow/Ralph and moved the LLM type map (2026-12-24/27; devDependencies align to `0.4.0-rc.1`, patrol baseline `0.4.0-rc.1`)**: upstream removed the `workflow` and `ralph` tools, their engine, and the `workflowEngine` isolation, and stopped publishing `@deepseek-ai/dsh-workflow-ptc` / `@deepseek-ai/dsh-tool-workflow` builds for 0.4.x; a preset that still declares those rows reports `never started`, and one failed row marks the whole Enhance preset `broken`. This bundle removes both rows and the delegation group's `workflowEngine` isolation, flattening the delegation child rows (preset rows 31 → 29). Since alpha.3 `MessageSourceMap` merges into `@deepseek-ai/dsh-llm/types`; this bundle migrated to that entry.

> **0.2.2 moved `list_agents` (since 2026-12-07)**: `@deepseek-ai/dsh-tool-subagent-control` folded `list_agents` into its root plugin and dropped the `./list-agents` subpath export. A preset row still naming that subpath fails to import (`…/list-agents: never started`), which marks the whole preset `broken`. This bundle no longer declares the row: 0.2.2+ gets `list_agents` from the root plugin; on ≤0.2.1 only that convenience tool is absent (degraded, not broken).

> **Compatibility (important)**: `@deepseek-ai/dsh-agent-preset` only exists in the
> **dsh ≥ 0.2.0** row-based preset registry. An old CLI (such as an nvm-installed
> `0.1.0-rc.6`, whose mechanism was the retired directory-based
> `dsh-agent-presets`) cannot resolve the row; it becomes an inactive entry (with
> a startup warning) rather than failing installation. This bundle deliberately
> does not invent a conditional-insert mechanism for that.
>
> **Preset availability depends on the host**: on **≤0.2.3-alpha.1 pure headless / acp / sdk profiles**, `agentPresets` comes only from the Web composition (`@deepseek-ai/dsh-web-app`), so the five rows print `preset-enhance… (@deepseek-ai/dsh-agent-preset): pending (waiting for service: agentPresets)` at startup. That is an upstream row waiting for its service, **not an install failure**: the plugin itself still works there. **From 0.2.3-alpha.2 the shipped `dsh-headless` carries that registry**, so the five rows activate in headless profiles too. `pnpm qa:pack` pins the expected state for each host version, and `pnpm qa:preset` asserts that all five really mount inside a Web/desktop composition.

## Configuration

The plugin row accepts a `config` block, overridable in your profile's
`cordis.patch.yml` or in `$DSH_HOME/cordis.patch.yml`:

```yaml
- id: dsh-enhance
  name: '@p-jiangh/dsh-enhance'
  config:
    workRules: |
      # Team rules
      Always run the full test suite before pushing.
    doctorTool: true
```

| Field | Default | Meaning |
|---|---|---|
| `workRules` | built-in discipline text | prompt-section text; the empty string removes the section |
| `doctorTool` | `true` | register the `dsh_enhance_doctor` tool |
| `commands` | `true` | register `/doctor` and `/boulder` (plus `/memory` when `memory` is on) |
| `guards` | `true` | master switch for the guards, the rules injector and the delivery gate |
| `workTracking` | `true` | boulder state, write token, start-work / delivery-gate hooks (goals are native and unaffected) |
| `worktree` | `true` | the `worktree_*` tools (needs workTracking) |
| `advisor` | `true` | the advisor companion-review runtime |
| `advisorModel` | — | model override for the advisor's independent review call; the provider is inherited from the main agent's route |
| `memory` | `false` | layered memory (default off): Profile/Project Handoff, Topic and Canon ledgers, a static prompt pointer + on-demand memory tools and `/memory` (requires `commands`) |

> Overriding a key means carrying `name` **and** every field you want to keep —
> a patch replaces the row's whole `config`; an omitted field falls back to its
> schema default.

### Editing in the UI instead of YAML

All eight editable fields (seven switches plus `advisorModel`) are marked `volatile()`, so the built-in **Plugins** panel gives this bundle's row a config entry: toggles apply as you save (the wiring is rebuilt immediately, no restart), and the change lands in the user layer of your profile's `cordis.patch.yml`. Each row's reset removes that override and falls back to the composed default.

- One writer per field: after editing in the UI, do not also hand-write the same
  key in a patch — the UI reads your override as the user layer and the two will
  overwrite each other.
- Known upstream limitation: a non-loopback browser cannot hold persistent
  settings and shows the page read-only; the desktop app and loopback Web are fine.
- Mechanism and real-app evidence (a `describe` / `update` round trip, the
  namespace key, why the wiring must be remounted):
  `docs/design-web-settings-card.md` §8–§10.

### Layered memory (`memory`, off by default)

Set `memory: true` (keeping `commands` on) to enable local-file layered memory: **Profile / Project scopes × Handoff / Topic / Canon layers**.

- Model tools: `dsh_enhance_memory_handoff` (Project handoff), `dsh_enhance_memory_propose` (Topic/Canon candidate), `dsh_enhance_memory_overview` (compact index: scope status, Canon revisions/counts/topic names, Topic names, handoff stream counts, candidate count — **no entry text**), `dsh_enhance_memory_read` (selective read of current Canon/Topic/Handoff by `scope`/`layer`/`topics`/`ids`/`stream`, priority-ordered and paged with a 4000-char page budget; never candidates/history/archive), `dsh_enhance_memory_list` (pending candidates only: paged summaries, default 10/max 20, preview 120 chars; `candidateId` fetches one full text). Models can never directly change Canon or a Topic current.
- Human commands: `/memory list`, `/memory show <id>`, `/memory approve <id> --expect <token>`, `/memory resolve <id> <keep-canon|overwrite-canon> --expect <token>`, `/memory reject <id>`, `/memory decide [--profile] <topic> <text>`, `/memory canon add|edit|remove [--profile] ...`, `/memory handoff [--profile] --summary ... --next ...`, `/memory forget ...`. `/memory` output is UI-only and never enters the model history.
- Only a human changes Canon. Approvals pass the baseline token printed by `/memory show <id>`; if Canon changed, an old token returns `stale` without writing. Conflicting candidates must be adjudicated first.
- Storage: git projects use `<gitCommonDir>/dsh-enhance/memory.json` (shared by worktrees, outside the working tree, never tracked); non-git workspaces and Profile use `$DSH_HOME/data/dsh-enhance/memory/`. Corrupt/unknown-schema/over-budget scopes fail closed.
- On-demand context (v4 pull-first): **memory text is never injected automatically** and the plugin binds no `agent/created` hook. Enabling `memory` registers only one static system-prompt pointer whose text never changes. At task start, after resume/compaction, after changing workspace, or before relying on past decisions, the model calls `overview`, then `read` for the relevant entries. Ledger changes never produce replacement system messages or accumulated old memory blocks. The index is not authoritative text; constraints that must always apply automatically belong in `AGENTS.md` or `.dsh-enhance/rules` by a human edit, not only in Canon.
- Known limits: model-written Project handoffs remain low-trust historical leads when read (not system instructions); memory is machine-local, so moving/cloning a repo changes `workspaceKey` and does not migrate old memory; `forget` is a soft delete with bounded audit copies; on-demand tool results enter context only when the model calls them and are bounded by paging/char budgets plus native tool-result pruning. See [docs/design-memory.md](docs/design-memory.md).

## Development

```sh
pnpm install
pnpm build          # tsc → lib/
pnpm typecheck
pnpm test           # node --test
pnpm sync:enhance-preset   # regenerate cordis.patch.yml from the persona + subagent rows
pnpm check:pack     # published payload shape (required files present, stale deleted sources absent)
pnpm qa:pack        # pack-install acceptance (zero tokens): real tarball → throwaway profile → assertions
pnpm qa:preset      # preset-mount acceptance (zero tokens): real host + probe; Enhance must not be broken
node qa/memory-drive.mjs  # layered-memory zero-token drive: isolated home, static pointer, overview/read, candidate paging and token/resolve checks
pnpm watch:host     # host-version patrol (latest channel; exit 10 means a newer dsh host)
pnpm watch:host:next  # the next channel tracked by the patrol schedule
```

> After changing a persona, prompt, or `cordis.patch.yml`, rerun `pnpm qa:preset` against the actual target desktop host. Byte-pin unit tests only prove the generated artifact matches its sources; a pass on another host version is not a substitute for target-host acceptance.

The package is ESM. **Dependency rule** (read this before touching the manifest —
it is an evidence-backed convention, not a preference):

| Package | Declared as | Why |
|---|---|---|
| `@deepseek-ai/schemastery` | `dependencies` | First-party dsh plugins declare it this way. It is a **pure data** library: the host recognises native schemas through the global `Symbol.for('schemastery')` (`dsh-app-boot`'s `isNativeConfigSchema`), so a same-version copy is safe. |
| `@deepseek-ai/cordis` | `peerDependencies` (optional) | The host *is* cordis; a profile never installs it, and we only import types. |
| `@deepseek-ai/dsh-llm` | `peerDependencies` (optional) | We do use it at runtime (`createUserMessage` / `BlockAssembler`), but it carries **module-level identity**: one profile may hold only the host's copy. |
| Other `@deepseek-ai/dsh-*` | `devDependencies` only | Type-only imports (erased at build), version-aligned with the host's `0.4.0-rc.1` (`cordis ^4.3.0`, `schemastery ~3.21.0`). |

**Never** declare a service-class host package (`dsh-llm` / `dsh-agent` /
`dsh-tools` / `cordis` …) as a `dependencies` entry: that hoists a second copy
into the profile which then **shadows** the host's, breaking module-level identity.
The host's runtime resolver already supplies them for free — `dsh-app-boot`'s
`createRuntimeResolution`: *"The runtime resolution supplies packages carried by
the installation and selected bundles."* `pnpm qa:pack` pins that boundary on a
**real tarball install**, because the `link:` layout used by the rest of the test
suite hides it.

Contributor discipline: read `AGENTS.md` first; before touching prompts or roles
read `docs/architecture.md` and `docs/roles.md`; persona text is single-sourced in
`prompts/agents/` (never hand-edit the generated `cordis.patch.yml` — a byte-pin
test enforces this).

## Design documents

- `AGENTS.md` — how to work in this repository.
- `docs/architecture.md` — architecture and the M1–M8 plan.
- `docs/releasing.md` — the **release runbook** (the gates that must be green, tagging, Release notes, what v1 deliberately does not do).
- `docs/value-assessment.md` — **why this project exists**: each surface compared
  with the upstream native capability; the conclusion is to position it as a
  "policy package + acceptance scaffolding" and subtract rather than expand.
- [docs/design-memory.md](docs/design-memory.md) — **tiered memory** design v4 (pull-first)
  (implemented, `memory` off by default): Profile / Project scopes × Handoff / Topic / Canon layers;
  bounded latest handoffs, corrected topics, and a single human-governed canon. Implementation plan: [docs/plan-memory-implementation.md](docs/plan-memory-implementation.md).
- `docs/roles.md` — the six-role agent set.
- `docs/modes.md` — the three working modes and how they orchestrate those roles.
- `docs/prompts-review/` — per-prompt review: source, constraint mapping, size
  checks, real-drive status.
- `docs/borrowing-analysis.md` — patterns borrowed from the MIT ecosystem.
- [docs/research-harness2.md](docs/research-harness2.md) — **Harness² (google-research/harness2) study**:
  the evidence discipline of recursive harness optimization, a source-level mechanism breakdown,
  and what is (and is not) transferable to dsh-enhance, with borrowing proposals.
- `docs/installing-plugins.md` — the full install / verify / configure / uninstall
  walkthrough, including the generic plugin mechanism.
- `docs/known-issues.md` — the ledger: what was measured, what changed, and why.
- `docs/archive/` — superseded historical documents.

## License

MIT
