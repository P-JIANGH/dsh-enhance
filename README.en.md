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
| **work-rules section** | A persistent system-prompt section (`dsh-enhance/work-rules`) holding general working discipline | `workRules: ''` |
| **doctor tool** | `dsh_enhance_doctor` reports live assembly state (plugin loaded, registered skills, effective config) and an actionable next step | `doctorTool: false` |
| **Human commands** (`/doctor`, `/boulder`) | Entries that belong to this bundle in the `/` menu; results render in the UI only — no tokens, never part of the model's history | `commands: false` |
| **Guards + delivery gate** | write-existing / path-traversal / bash-read guards, a rules injector (reads `.dsh-enhance/rules/` only), and a completion-claim gate bound to a `verify` script plus a **sha256 protected-file manifest** (any later edit is `tampered`); a native goal that is not finished makes a claim a progress report | `guards: false` |
| **Work tracking** | boulder (CAS) + write token + start-work / delivery-gate hooks. **Goals are native**: `create_goal` / `get_goal` / `update_goal` + `dsh-goal-round-driver` | `workTracking: false` |
| **Worktrees** | `worktree_create` / `worktree_list` / `worktree_cleanup` wired into boulder | `worktree: false` |
| **enhance-mode section** | A deep-work contract contributed as `@p-jiangh/dsh-enhance/enhance-mode` and mounted **only inside the Enhance preset**: sessions on that preset always carry it, sessions on any other preset never see it. No trigger word, no exit action | not in the preset, not present (`preset-enhance` row) |
| **Advisor** | A companion reviewer following every main session: it reads each turn's transcript increment and steers back at most one suggestion (`nit` / `concern` / `blocker`) | `advisor: false` |
| **Agent preset** | This bundle ships exactly **one**: `Enhance` (id `enhance`). Presets are declared by the bundle patch (`cordis.patch.yml`) — **there is no install step**, and the other roster entries (standard / ptc / minimal / cordis) come from upstream | see `docs/modes.md` |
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

> **dsh 0.4.0-alpha.1 removed the workflow/Ralph tools (since 2026-12-24; devDependencies align to `0.4.0-alpha.1`, the patrol baseline stays at `0.3.0-rc.5`)**: upstream removed the `workflow` and `ralph` tools, their engine, and the `workflowEngine` isolation, and stopped publishing `@deepseek-ai/dsh-workflow-ptc` / `@deepseek-ai/dsh-tool-workflow` builds for 0.4.x. A preset that still declares those rows reports `never started`; one failed row marks the whole Enhance preset `broken`. This bundle removes both rows and the delegation group's `workflowEngine` isolation, flattening the delegation child rows (preset rows 31 → 29).
> **Compatibility (important)**: `@deepseek-ai/dsh-agent-preset` only exists in the
> **dsh ≥ 0.2.0** row-based preset registry. An old CLI (such as an nvm-installed
> `0.1.0-rc.6`, whose mechanism was the retired directory-based
> `dsh-agent-presets`) cannot resolve the row; it becomes an inactive entry (with
> a startup warning) rather than failing installation. This bundle deliberately
> does not invent a conditional-insert mechanism for that.
>
> **Presets are only selectable on the Web/desktop surface**: the `agentPresets`
> service comes from the Web composition (`@deepseek-ai/dsh-web-app`). A
> headless-only (or acp / sdk) profile therefore prints one line per preset row of
> ours at startup (five since 2026-10-19: Enhance plus the four role compositions) —
> `preset-enhance… (@deepseek-ai/dsh-agent-preset): pending (waiting for service: agentPresets)`.
> That is upstream's preset row waiting for its service, **not an install
> failure**: the plugin itself works there (tools, commands and the work-rules
> section are all present), there is simply no preset menu. `pnpm qa:pack` pins
> the set of not-activated rows to exactly those five, and `pnpm qa:preset`
> asserts that all five really mount inside a Web composition.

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
| `commands` | `true` | register the `/doctor` and `/boulder` human commands |
| `guards` | `true` | master switch for the guards, the rules injector and the delivery gate |
| `workTracking` | `true` | boulder state, write token, start-work / delivery-gate hooks (goals are native and unaffected) |
| `worktree` | `true` | the `worktree_*` tools (needs workTracking) |
| `advisor` | `true` | the advisor companion-review runtime |
| `advisorModel` | — | the advisor subagent's own model; inherits the main agent's route by default |

> Overriding a key means carrying `name` **and** every field you want to keep —
> a patch replaces the row's whole `config`; an omitted field falls back to its
> schema default.

### Editing in the UI instead of YAML

Every field except `workRules` is marked `volatile()`, so the built-in **Plugins**
panel gives this bundle's row a config entry: toggles apply as you save (the
wiring is rebuilt immediately, no restart), and the change lands in the user layer
of your profile's `cordis.patch.yml`. Each row's reset removes that override and
falls back to the composed default.

- One writer per field: after editing in the UI, do not also hand-write the same
  key in a patch — the UI reads your override as the user layer and the two will
  overwrite each other.
- Known upstream limitation: a non-loopback browser cannot hold persistent
  settings and shows the page read-only; the desktop app and loopback Web are fine.
- Mechanism and real-app evidence (a `describe` / `update` round trip, the
  namespace key, why the wiring must be remounted):
  `docs/design-web-settings-card.md` §8–§10.

## Development

```sh
pnpm install
pnpm build          # tsc → lib/
pnpm typecheck
pnpm test           # node --test
pnpm sync:enhance-preset   # regenerate cordis.patch.yml from the persona + subagent rows
pnpm qa:pack        # pack-install acceptance (zero tokens): real tarball → throwaway profile → assertions
```

The package is ESM. **Dependency rule** (read this before touching the manifest —
it is an evidence-backed convention, not a preference):

| Package | Declared as | Why |
|---|---|---|
| `@deepseek-ai/schemastery` | `dependencies` | First-party dsh plugins declare it this way. It is a **pure data** library: the host recognises native schemas through the global `Symbol.for('schemastery')` (`dsh-app-boot`'s `isNativeConfigSchema`), so a same-version copy is safe. |
| `@deepseek-ai/cordis` | `peerDependencies` (optional) | The host *is* cordis; a profile never installs it, and we only import types. |
| `@deepseek-ai/dsh-llm` | `peerDependencies` (optional) | We do use it at runtime (`createUserMessage` / `BlockAssembler`), but it carries **module-level identity**: one profile may hold only the host's copy. |
| Other `@deepseek-ai/dsh-*` | `devDependencies` only | Type-only imports (erased at build), version-aligned with the host's `0.4.0-alpha.1` (`cordis ^4.2.2-alpha.3`, `schemastery ~3.20.2-alpha.3`). |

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
- `docs/roles.md` — the six-role agent set.
- `docs/modes.md` — the three working modes and how they orchestrate those roles.
- `docs/prompts-review/` — per-prompt review: source, constraint mapping, size
  checks, real-drive status.
- `docs/borrowing-analysis.md` — patterns borrowed from the MIT ecosystem.
- `docs/installing-plugins.md` — the full install / verify / configure / uninstall
  walkthrough, including the generic plugin mechanism.
- `docs/known-issues.md` — the ledger: what was measured, what changed, and why.

## Roadmap

**v1 is exactly M1–M6 plus the settings page**: a capability package that works as
soon as it is installed. M7 and the other unstarted items below are **v2**, not
unfinished v1.

- **M1 ✅ Skeleton** — capability-directory layout, single-sourced personas, byte pins.
- **M2 ✅ Prompt review** — every prompt reviewed and localised; the six-role system.
- **M3 ✅ Guards + delivery gate** — guards, rules injector, gate state machine,
  bound `verify`, tamper resistance.
- **M4 ✅ Work tracking** — boulder (CAS), write token, start-work + gate hooks.
  Goal storage and the `goal_*` tools were **retired** (native `ctx.goals`).
- **M5 ✅ Worktrees** — manager (create / list / find / cleanup / reuse), naming
  and path validation, boulder linkage, the three tools.
- **M6 ✅ enhance-mode** — the deep-work contract became a **persistent prompt
  section scoped to the Enhance preset**; the keyword trigger and directory-based
  preset delivery were retired.
- **M7 LSP / comment-check (v2)** — planned.
- **M8 Team mode (v2)** — **not recommended to build**: upstream already ships
  Agent Teams (members, shared task board, mailbox).

v2 candidates (decided, not started): mode B (Planner preset), mode C (Advisor
preset), the delivery gate's `verify` template library, the UI flagship (Chat Node
/ turn-tail status bar), the `playbooks/` onboarding layer, a larger skills pool.

## License

MIT
