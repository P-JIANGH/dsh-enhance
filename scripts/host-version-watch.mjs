#!/usr/bin/env node
/**
 * dsh 宿主版本巡检（host watch）—— 零 token、零依赖、可被 DSH 定时任务或系统计划任务调用。
 *
 * 为什么存在：dsh 本体（npm `@deepseek-ai/dsh`）一动，本插件就可能"编译通过、运行时已死"。
 * 0.2.1 删除 `tool-subagent.persona/toolFilter` 直接把 Enhance 预设打成 broken，而当时没有任何
 * 机制提醒"宿主已经变了"（见 docs/known-issues.md、CHANGELOG 0.1.3）。本脚本只做一件事：
 * 把 registry 的最新宿主版本与"最后一次完整验收通过的版本"比较，把判断交给退出码。
 *
 * 语义（重要）：
 * - 基线是 `host-baseline.json` 的 `verifiedHost`：**最后一次完整验收通过**的宿主版本；
 *   不是 devDependencies 的钉版本（那是编译对齐用的，可能故意落后），也不是本机已装版本。
 * - latest 比基线新 → 退出码 10（drift，需要一轮 Coding 修正）；相等 → 0；
 *   registry 反而比基线旧（镜像滞后）→ 0 并告警，不动作。
 * - 验收全绿之后才由 `--accept <version>` 推进基线；runbook 见 docs/host-watch.md。
 *
 * 退出码：0 = 无需动作；10 = 有新宿主版本；2 = 网络/基线/参数错误（巡检本身失败）。
 *
 * 用法：
 *   node scripts/host-version-watch.mjs
 *   node scripts/host-version-watch.mjs --json
 *   node scripts/host-version-watch.mjs --channel next --json
 *   node scripts/host-version-watch.mjs --accept 0.2.2-rc.5
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

/** 宿主包名（npm 上的 dsh 本体）。 */
export const PKG = '@deepseek-ai/dsh'
/** 基线文件名（仓库根，随仓库提交）。 */
export const BASELINE_FILE = 'host-baseline.json'
/**
 * 每次巡检落到本机 evidence 的目录（已加进 .gitignore）。
 * 刻意不放 `.dsh-enhance/`：DSH 的 workspace-write 沙箱把 `.dsh-enhance`、`.omd` 这类
 * 代理状态目录保护成不可写，定时任务里写 evidence 会 EPERM；`.host-watch/` 可写，
 * 万一被拒还会回退到系统临时目录（见 `writeEvidenceSafe`）。
 */
export const EVIDENCE_SUBDIR = join('.host-watch', 'evidence')
/** registry 顺序：本机 npm 默认走 npmmirror；拿不到再试官方源。 */
export const DEFAULT_REGISTRIES = ['https://registry.npmmirror.com', 'https://registry.npmjs.org']
/** 可跟踪的 dist-tag。默认 latest；next/alpha 需要显式选择，避免把 alpha 噪声当正式版本。 */
export const CHANNELS = ['latest', 'next', 'alpha']
/** 退出码契约（定时任务按它分流）。 */
export const EXIT = Object.freeze({ OK: 0, DRIFT: 10, ERROR: 2 })

/** 本仓库根目录（脚本位于 scripts/ 下）。 */
export const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 巡检自身的可归因错误（区分"网络/基线/参数"与真实崩溃）。 */
export class HostWatchError extends Error {
  /**
   * @param {string} message 人类可读原因
   * @param {string} code BASELINE | ARGS | NETWORK | REGISTRY | VERSION | ENV
   */
  constructor(message, code) {
    super(message)
    this.name = 'HostWatchError'
    this.code = code
  }
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * 解析一个语义化版本（含 prerelease），失败返回 null。
 * @param {unknown} value
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] } | null}
 */
export function parseVersion(value) {
  if (typeof value !== 'string') return null
  const match = SEMVER_RE.exec(value.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

/** 比较两组 prerelease 标识符（数值段比大小，数字段低于字母段）。 */
function comparePrerelease(left, right) {
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0) return 1
  if (right.length === 0) return -1
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) {
      const delta = Number(a) - Number(b)
      if (delta !== 0) return delta < 0 ? -1 : 1
    } else if (aNumeric) {
      return -1
    } else if (bNumeric) {
      return 1
    } else if (a !== b) {
      return a < b ? -1 : 1
    }
  }
  return 0
}

/**
 * 语义化版本比较：负数表示 left 旧，0 相等，正数表示 left 新。
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) throw new HostWatchError(`无法比较版本：${left} / ${right}`, 'VERSION')
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  return comparePrerelease(a.prerelease, b.prerelease)
}

/**
 * 从 packument 的 dist-tags 取指定通道的版本。
 * @param {any} packument
 * @param {string} channel
 * @returns {string}
 */
export function channelVersion(packument, channel) {
  const tags = packument?.['dist-tags']
  if (!tags || typeof tags !== 'object') {
    throw new HostWatchError('registry 返回的 packument 缺少 dist-tags', 'REGISTRY')
  }
  const version = tags[channel]
  if (typeof version !== 'string' || !parseVersion(version)) {
    throw new HostWatchError(
      `registry 没有可用的 dist-tag "${channel}"（现有：${Object.keys(tags).join(', ')}）`,
      'REGISTRY',
    )
  }
  return version
}

/**
 * 本仓库编译对齐用的宿主版本（取 dependencies 里最高的一个 dsh-* 版本）。
 * 只用于展示与"钉版本可能落后于已验证版本"的提示，不参与 drift 判定。
 * @param {any} pkgJson
 * @returns {string | null}
 */
export function pinnedHostVersion(pkgJson) {
  const sets = [pkgJson?.devDependencies, pkgJson?.dependencies, pkgJson?.peerDependencies]
  const pinned = []
  for (const deps of sets) {
    if (!deps || typeof deps !== 'object') continue
    for (const [name, range] of Object.entries(deps)) {
      if (name !== PKG && !name.startsWith(`${PKG}-`)) continue
      const version = typeof range === 'string' ? range.trim() : ''
      if (parseVersion(version)) pinned.push(version)
    }
  }
  if (pinned.length === 0) return null
  return pinned.reduce((max, version) => (compareVersions(version, max) > 0 ? version : max))
}

/**
 * 判定巡检结论：drift / no-drift / registry-behind。
 * @param {string} latest registry 上的版本
 * @param {string} verified 基线里已验证的版本
 */
export function classify(latest, verified) {
  const order = compareVersions(latest, verified)
  if (order > 0) return { state: 'drift', newer: true }
  if (order === 0) return { state: 'no-drift', newer: false }
  return { state: 'registry-behind', newer: false }
}

/**
 * 读基线文件。缺文件/坏 JSON/缺 verifiedHost 都是可归因错误（巡检失败），不是 drift。
 * @param {string} file 绝对路径
 * @returns {{ verifiedHost: string, verifiedAt: string | null, raw: any }}
 */
export function readBaseline(file) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    throw new HostWatchError(`基线文件不存在或不可读：${file}（应在仓库根提交 ${BASELINE_FILE}）`, 'BASELINE')
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HostWatchError(`基线文件不是合法 JSON：${file}`, 'BASELINE')
  }
  const verifiedHost = parsed?.verifiedHost
  if (!parseVersion(verifiedHost)) {
    throw new HostWatchError(`基线文件缺少合法的 verifiedHost：${file}`, 'BASELINE')
  }
  return {
    verifiedHost,
    verifiedAt: typeof parsed?.verifiedAt === 'string' ? parsed.verifiedAt : null,
    raw: parsed,
  }
}

/** 原子写：先写同目录临时文件再改名，避免定时任务半途失败leave 半个 JSON。 */
function writeFileAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}`
  writeFileSync(temporary, content)
  renameSync(temporary, file)
}

/**
 * `--accept <version>`：把基线推进到指定版本（只在验收门全绿后调用）。
 * @param {string} file 基线文件绝对路径
 * @param {string} version 新验证版本
 * @param {{ now?: Date, evidence?: string }} [options]
 */
export function acceptBaseline(file, version, options = {}) {
  if (!parseVersion(version)) {
    throw new HostWatchError(`--accept 的版本不合法：${version}`, 'VERSION')
  }
  let current = {}
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      throw new HostWatchError(`基线文件不是合法 JSON：${file}`, 'BASELINE')
    }
  }
  const next = {
    ...current,
    verifiedHost: version,
    verifiedAt: localDate(options.now ?? new Date()),
  }
  if (options.evidence) next.evidence = options.evidence
  writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/**
 * 依次尝试各 registry，返回第一个成功的 packument 与它的来源地址。
 * @param {{ registries?: string[], fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function fetchPackument(options = {}) {
  const {
    registries = DEFAULT_REGISTRIES,
    fetchImpl = globalThis.fetch,
    timeoutMs = 20000,
  } = options
  if (typeof fetchImpl !== 'function') {
    throw new HostWatchError('当前 Node 没有 fetch（需要 Node 18+）', 'ENV')
  }
  const failures = []
  for (const base of registries) {
    const registry = String(base).replace(/\/+$/, '')
    const url = `${registry}/${PKG.replace('/', '%2F')}`
    try {
      const response = await fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const packument = await response.json()
      if (!packument || !packument['dist-tags']) throw new Error('packument 缺少 dist-tags')
      return { registry, packument }
    } catch (error) {
      failures.push(`${registry}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new HostWatchError(`registry 不可达（${failures.join(' | ')}）`, 'NETWORK')
}

/**
 * 一次巡检：读基线 → 查 registry → 判定。
 * @param {{
 *   root?: string,
 *   baselinePath?: string,
 *   registries?: string[],
 *   channel?: string,
 *   fetchImpl?: typeof fetch,
 *   now?: Date,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function scan(options = {}) {
  const root = options.root ?? ROOT
  const baselinePath = options.baselinePath ?? join(root, BASELINE_FILE)
  const channel = options.channel ?? 'latest'
  if (!CHANNELS.includes(channel)) {
    throw new HostWatchError(`未知 channel：${channel}（可选：${CHANNELS.join(', ')}）`, 'ARGS')
  }
  const now = options.now ?? new Date()
  const baseline = readBaseline(baselinePath)
  const fetched = await fetchPackument({
    registries: options.registries ?? DEFAULT_REGISTRIES,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    timeoutMs: options.timeoutMs,
  })
  const latest = channelVersion(fetched.packument, channel)
  const { state, newer } = classify(latest, baseline.verifiedHost)
  let pinned = null
  try {
    pinned = pinnedHostVersion(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')))
  } catch {
    // package.json 读不到不阻断巡检：它只用于展示。
  }
  const versions = Object.keys(fetched.packument.versions ?? {})
  return {
    ok: true,
    ts: now.toISOString(),
    pkg: PKG,
    channel,
    registry: fetched.registry,
    latest,
    verified: baseline.verifiedHost,
    verifiedAt: baseline.verifiedAt,
    pinned,
    state,
    newer,
    verifiedKnown: versions.length === 0 || versions.includes(baseline.verifiedHost),
    distTags: fetched.packument['dist-tags'],
  }
}

/** 本机日期 YYYY-MM-DD（本地时区，和用户的"每天"对齐）。 */
export function localDate(now) {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * 把本轮结果落到本机 evidence（不入库；定时任务失败时用它复盘）。
 * @param {string} root
 * @param {any} result
 * @param {{ now?: Date, dir?: string }} [options]
 * @returns {string} 写入的文件路径
 */
export function writeEvidence(root, result, options = {}) {
  const now = options.now ?? new Date()
  const dir = options.dir ?? join(root, EVIDENCE_SUBDIR)
  const file = join(dir, `${localDate(now)}-${result.channel}.json`)
  writeFileAtomic(file, `${JSON.stringify(result, null, 2)}\n`)
  return file
}

/** 权限类错误（沙箱拒绝写受保护目录时抛 EPERM/EACCES）。 */
export function isPermissionError(error) {
  return Boolean(error) && (error.code === 'EPERM' || error.code === 'EACCES')
}

/**
 * 写 evidence 的带兜底版本：目录被沙箱拒绝时回退到系统临时目录，
 * 返回 `{ file, warning }` —— **evidence 写不了不该把一次成功的巡检变成失败**。
 * @param {string} root
 * @param {any} result
 * @param {{ now?: Date, fallbackRoot?: string }} [options]
 * @returns {{ file: string, warning: string | null }}
 */
export function writeEvidenceSafe(root, result, options = {}) {
  const now = options.now ?? new Date()
  try {
    return { file: writeEvidence(root, result, { now }), warning: null }
  } catch (error) {
    if (!isPermissionError(error)) throw error
    const fallbackRoot = options.fallbackRoot ?? join(tmpdir(), 'dsh-enhance-host-watch')
    const file = writeEvidence(fallbackRoot, result, { now, dir: fallbackRoot })
    return { file, warning: `evidence 目录不可写（${error.code}），已回退到 ${file}` }
  }
}

/**
 * 解析命令行。
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const options = {
    json: false,
    help: false,
    channel: 'latest',
    registries: [...DEFAULT_REGISTRIES],
    baseline: BASELINE_FILE,
    accept: null,
    evidence: true,
  }
  const customRegistries = []
  const nextValue = (index, flag) => {
    const value = argv[index]
    if (value === undefined || value.startsWith('--')) {
      throw new HostWatchError(`${flag} 缺少取值`, 'ARGS')
    }
    return value
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--no-evidence') options.evidence = false
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--channel') options.channel = nextValue(++index, arg)
    else if (arg.startsWith('--channel=')) options.channel = arg.slice('--channel='.length)
    else if (arg === '--registry') customRegistries.push(nextValue(++index, arg))
    else if (arg.startsWith('--registry=')) customRegistries.push(arg.slice('--registry='.length))
    else if (arg === '--baseline') options.baseline = nextValue(++index, arg)
    else if (arg.startsWith('--baseline=')) options.baseline = arg.slice('--baseline='.length)
    else if (arg === '--accept') options.accept = nextValue(++index, arg)
    else if (arg.startsWith('--accept=')) options.accept = arg.slice('--accept='.length)
    else throw new HostWatchError(`未知参数：${arg}`, 'ARGS')
  }
  if (!CHANNELS.includes(options.channel)) {
    throw new HostWatchError(`未知 channel：${options.channel}（可选：${CHANNELS.join(', ')}）`, 'ARGS')
  }
  if (options.accept !== null && !parseVersion(options.accept)) {
    throw new HostWatchError(`--accept 的版本不合法：${options.accept}`, 'ARGS')
  }
  if (customRegistries.length > 0) options.registries = customRegistries
  return options
}

/** 人类可读输出。 */
export function formatHuman(result) {
  const lines = [
    'dsh host watch',
    `  registry       : ${result.registry} (dist-tag: ${result.channel})`,
    `  latest         : ${result.latest}`,
    `  verified       : ${result.verified}${result.verifiedAt ? `  (${result.verifiedAt})` : ''}`,
  ]
  if (result.pinned) {
    const note = result.pinned === result.verified ? '' : '  (编译对齐用，不参与判定)'
    lines.push(`  pinned devDeps : ${result.pinned}${note}`)
  }
  lines.push('')
  if (result.state === 'drift') {
    lines.push(`! DRIFT: 宿主 ${result.latest} 比已验证的 ${result.verified} 更新`)
    lines.push(`  → 按 docs/host-watch.md §6 的 Coding 修正 runbook 处理；全绿后再 --accept ${result.latest}`)
  } else if (result.state === 'no-drift') {
    lines.push(`ok: 宿主 ${result.latest} 已验证，无需动作`)
  } else {
    lines.push(`warn: registry 的 ${result.latest} 比基线 ${result.verified} 旧（镜像滞后？），本轮不动作`)
  }
  if (!result.verifiedKnown) {
    lines.push(`warn: registry 的版本列表里没有基线 ${result.verified}（基线可能来自非公开渠道）`)
  }
  return lines.join('\n')
}

/** 用法文本。 */
export function usageText() {
  return [
    '用法：node scripts/host-version-watch.mjs [options]',
    '',
    '  --json                 机器可读输出（定时任务用）',
    '  --channel <name>       dist-tag：latest（默认）| next | alpha',
    '  --registry <url>       自定义 registry（可重复；默认先 npmmirror 再 npmjs）',
    '  --baseline <path>      基线文件（默认仓库根 host-baseline.json）',
    '  --accept <version>     验收通过后推进基线（见 docs/host-watch.md §6）',
    '  --no-evidence          不写 .dsh-enhance/evidence/host-watch/',
    '  -h, --help             显示帮助',
    '',
    '退出码：0 = 无需动作；10 = 有新宿主版本（drift）；2 = 网络/基线/参数错误',
  ].join('\n')
}

/**
 * CLI 入口（可注入 io / fetch / root / now，便于单测）。
 * @param {string[]} [argv]
 * @param {{ stdout?: { write(s: string): unknown }, stderr?: { write(s: string): unknown } }} [io]
 * @param {{ root?: string, fetchImpl?: typeof fetch, now?: Date, timeoutMs?: number, evidenceNote?: string }} [deps]
 * @returns {Promise<number>} 退出码
 */
export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }, deps = {}) {
  const stdout = io.stdout ?? process.stdout
  const stderr = io.stderr ?? process.stderr
  const writeOut = (text) => stdout.write(`${text}\n`)
  const writeErr = (text) => stderr.write(`${text}\n`)
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    writeErr(`host-watch: ${error instanceof Error ? error.message : String(error)}`)
    writeErr(usageText())
    return EXIT.ERROR
  }
  if (options.help) {
    writeOut(usageText())
    return EXIT.OK
  }
  const root = deps.root ?? ROOT
  const now = deps.now ?? new Date()
  try {
    const result = await scan({
      root,
      baselinePath: resolve(root, options.baseline),
      registries: options.registries,
      channel: options.channel,
      fetchImpl: deps.fetchImpl ?? globalThis.fetch,
      now,
      timeoutMs: deps.timeoutMs,
    })
    if (options.accept) {
      acceptBaseline(resolve(root, options.baseline), options.accept, { now, evidence: deps.evidenceNote })
      result.accepted = options.accept
      const afterAccept = classify(result.latest, options.accept)
      result.stateBeforeAccept = result.state
      result.state = afterAccept.state
      result.newer = afterAccept.newer
      if (options.accept !== result.latest) {
        result.acceptedNote = `--accept ${options.accept} 与 registry ${options.channel}（${result.latest}）不一致`
      }
    }
    let evidenceFile = null
    if (options.evidence) {
      const written = writeEvidenceSafe(root, result, { now })
      evidenceFile = written.file
      if (written.warning) {
        result.evidenceWarning = written.warning
        writeErr(`host-watch: warn: ${written.warning}`)
      }
    }
    const code = result.state === 'drift' ? EXIT.DRIFT : EXIT.OK
    if (options.json) {
      writeOut(JSON.stringify({ ...result, evidence: evidenceFile, exitCode: code }, null, 2))
    } else {
      writeOut(formatHuman(result))
      if (result.accepted) writeOut(`baseline 已更新：verifiedHost=${result.accepted}`)
      if (result.acceptedNote) writeOut(`warn: ${result.acceptedNote}`)
      if (evidenceFile) writeOut(`evidence: ${evidenceFile}`)
    }
    return code
  } catch (error) {
    if (error instanceof HostWatchError) {
      writeErr(`host-watch: ${error.message}`)
    } else {
      writeErr(`host-watch: 未预期错误：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    }
    return EXIT.ERROR
  }
}

const invokedDirectly = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  process.exitCode = await main()
}
