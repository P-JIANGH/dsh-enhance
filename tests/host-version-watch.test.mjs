// 宿主版本巡检器（scripts/host-version-watch.mjs）单测。
//
// 锁住三件事：① prerelease 的版本序（0.2.2-rc.10 > 0.2.2-rc.5、0.2.2 > 0.2.2-rc.5），
// ② drift 判定以 host-baseline.json 的 verifiedHost 为基线（不是 devDependencies 的钉版本），
// ③ 退出码契约 0 / 10 / 2 —— 定时任务按它分流，判错会让巡检要么永不触发、要么天天误报。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import {
  EXIT,
  HostWatchError,
  acceptBaseline,
  channelVersion,
  classify,
  compareVersions,
  fetchPackument,
  formatHuman,
  main,
  parseArgs,
  parseVersion,
  pinnedHostVersion,
  readBaseline,
  scan,
  writeEvidence,
  writeEvidenceSafe,
  isPermissionError,
} from '../scripts/host-version-watch.mjs'

/** 造一个临时仓库根：基线 + package.json。 */
function makeRoot({ verified = '0.2.1-rc.5', pin = '0.2.0-rc.2', extra = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'host-watch-test-'))
  writeFileSync(
    join(root, 'host-baseline.json'),
    JSON.stringify({ verifiedHost: verified, verifiedAt: '2026-10-30', ...extra }),
  )
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ devDependencies: { '@deepseek-ai/dsh-agent': pin, '@deepseek-ai/dsh-llm': pin } }),
  )
  return root
}

/** 假的 packument。 */
function packument(tags, versions = Object.values(tags)) {
  return { 'dist-tags': tags, versions: Object.fromEntries(versions.map(version => [version, { version }])) }
}

/** 假 fetch：永远返回给定 dist-tags。 */
function fakeFetch(tags) {
  return async () => ({ ok: true, status: 200, json: async () => packument(tags) })
}

/** 记录输出的假 io。 */
function fakeIo() {
  const out = []
  const err = []
  return {
    io: {
      stdout: { write: (text) => out.push(text) },
      stderr: { write: (text) => err.push(text) },
    },
    out,
    err,
  }
}

test('[host-watch] prerelease 版本序（rc = 发布候选，仍要按数值比较）', () => {
  const cases = [
    ['0.2.1-rc.5', '0.2.2-rc.1', -1],
    ['0.2.2-rc.5', '0.2.1-rc.5', 1],
    ['0.2.2-rc.10', '0.2.2-rc.5', 1],
    ['0.2.2', '0.2.2-rc.5', 1],
    ['0.2.3-alpha.4', '0.2.2-rc.5', 1],
    ['0.2.2-rc.5', '0.2.2-rc.5', 0],
    ['0.2.2+sha.abc', '0.2.2', 0],
  ]
  for (const [left, right, expected] of cases) {
    assert.equal(Math.sign(compareVersions(left, right)), expected, `${left} vs ${right}`)
  }
  // 负控制：不能把垃圾字符串当"相等"放过去
  assert.throws(() => compareVersions('0.2.2-rc.5', 'not-a-version'), (error) => error.code === 'VERSION')
})

test('[host-watch] parseVersion 接受 x.y.z[-pre][+build]，拒绝范围表达式与垃圾', () => {
  assert.deepEqual(parseVersion('0.2.2-rc.5'), { major: 0, minor: 2, patch: 2, prerelease: ['rc', '5'] })
  assert.deepEqual(parseVersion('1.0.0+build.7'), { major: 1, minor: 0, patch: 0, prerelease: [] })
  for (const value of ['>=0.1.0-rc.6', '0.2', 'v0.2.2', '', null, 42]) {
    assert.equal(parseVersion(value), null, String(value))
  }
})

test('[host-watch] classify：latest 比基线新是 drift，相等不动作，registry 落后只告警', () => {
  assert.deepEqual(classify('0.2.2-rc.5', '0.2.1-rc.5'), { state: 'drift', newer: true })
  assert.deepEqual(classify('0.2.2-rc.5', '0.2.2-rc.5'), { state: 'no-drift', newer: false })
  assert.deepEqual(classify('0.2.1-rc.5', '0.2.2-rc.5'), { state: 'registry-behind', newer: false })
})

test('[host-watch] pinnedHostVersion 只取 dsh-* 的精确版本，忽略范围表达式', () => {
  const pkg = {
    devDependencies: {
      '@deepseek-ai/dsh-agent': '0.2.0-rc.2',
      '@deepseek-ai/dsh-llm': '0.2.0-rc.2',
      '@deepseek-ai/cordis': '^4.0.4',
      typescript: '^5.9.0',
    },
    peerDependencies: { '@deepseek-ai/dsh-llm': '>=0.1.0-rc.6' },
  }
  assert.equal(pinnedHostVersion(pkg), '0.2.0-rc.2')
  assert.equal(pinnedHostVersion({ devDependencies: { typescript: '5.9.2' } }), null)
})

test('[host-watch] channelVersion 取 dist-tag；缺 tag 是可归因的 REGISTRY 错误', () => {
  assert.equal(channelVersion(packument({ latest: '0.2.2-rc.5', next: '0.2.2-rc.5' }), 'latest'), '0.2.2-rc.5')
  assert.throws(
    () => channelVersion(packument({ latest: '0.2.2-rc.5' }), 'alpha'),
    (error) => error.code === 'REGISTRY',
  )
  assert.throws(() => channelVersion({}, 'latest'), (error) => error.code === 'REGISTRY')
})

test('[host-watch] readBaseline：缺文件 / 坏 JSON / 缺 verifiedHost 都是巡检失败，不是 drift', () => {
  const root = makeRoot()
  try {
    assert.equal(readBaseline(join(root, 'host-baseline.json')).verifiedHost, '0.2.1-rc.5')
    assert.throws(
      () => readBaseline(join(root, 'missing.json')),
      (error) => error instanceof HostWatchError && error.code === 'BASELINE',
    )
    writeFileSync(join(root, 'bad.json'), '{ not json')
    assert.throws(() => readBaseline(join(root, 'bad.json')), (error) => error.code === 'BASELINE')
    writeFileSync(join(root, 'empty.json'), JSON.stringify({ verifiedAt: '2026-10-30' }))
    assert.throws(() => readBaseline(join(root, 'empty.json')), (error) => error.code === 'BASELINE')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('[host-watch] acceptBaseline 只改 verifiedHost/verifiedAt，保留其它字段', () => {
  const root = makeRoot({ extra: { note: 'keep me' } })
  try {
    const file = join(root, 'host-baseline.json')
    const next = acceptBaseline(file, '0.2.2-rc.5', { now: new Date('2026-12-07T10:00:00+08:00') })
    assert.equal(next.verifiedHost, '0.2.2-rc.5')
    assert.equal(next.verifiedAt, '2026-12-07')
    assert.equal(next.note, 'keep me')
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(onDisk.verifiedHost, '0.2.2-rc.5')
    assert.throws(() => acceptBaseline(file, 'latest'), (error) => error.code === 'VERSION')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('[host-watch] fetchPackument 依次回退 registry，全部失败报 NETWORK', async () => {
  const failing = async () => {
    throw new Error('boom')
  }
  const onlySecondResponds = async (url) =>
    url.includes('second.example')
      ? { ok: true, status: 200, json: async () => packument({ latest: '0.2.2-rc.5' }) }
      : { ok: false, status: 500, json: async () => ({}) }
  const result = await fetchPackument({ registries: ['https://first.example', 'https://second.example/'], fetchImpl: onlySecondResponds })
  assert.equal(result.registry, 'https://second.example')
  await assert.rejects(
    fetchPackument({ registries: ['https://a.example', 'https://b.example'], fetchImpl: failing }),
    (error) => error instanceof HostWatchError && error.code === 'NETWORK',
  )
})

test('[host-watch] scan：基线后的新版本 → drift（并带上 pinned 与 registry 信息）', async () => {
  const root = makeRoot()
  try {
    const result = await scan({
      root,
      fetchImpl: fakeFetch({ latest: '0.2.2-rc.5', next: '0.2.2-rc.5', alpha: '0.2.3-alpha.4' }),
      now: new Date('2026-12-07T09:30:00+08:00'),
    })
    assert.equal(result.state, 'drift')
    assert.equal(result.newer, true)
    assert.equal(result.latest, '0.2.2-rc.5')
    assert.equal(result.verified, '0.2.1-rc.5')
    assert.equal(result.pinned, '0.2.0-rc.2')
    assert.equal(result.registry, 'https://registry.npmmirror.com')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('[host-watch] scan：基线就是最新 → no-drift；基线不在 registry 版本列表 → 告警位', async () => {
  const current = makeRoot({ verified: '0.2.2-rc.5' })
  const orphanBaseline = makeRoot({ verified: '0.2.1-rc.5' })
  try {
    const same = await scan({
      root: current,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => packument({ latest: '0.2.2-rc.5' }, ['0.2.2-rc.5']) }),
    })
    assert.equal(same.state, 'no-drift')
    const unknown = await scan({
      root: orphanBaseline,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => packument({ latest: '0.2.2-rc.5' }, ['0.2.2-rc.1', '0.2.2-rc.5']) }),
    })
    assert.equal(unknown.verifiedKnown, false)
  } finally {
    rmSync(current, { recursive: true, force: true })
    rmSync(orphanBaseline, { recursive: true, force: true })
  }
})

test('[host-watch] parseArgs：默认值、--json/--channel/--registry/--accept、未知参数报错', () => {
  const defaults = parseArgs([])
  assert.equal(defaults.channel, 'latest')
  assert.equal(defaults.accept, null)
  assert.deepEqual(defaults.registries, ['https://registry.npmmirror.com', 'https://registry.npmjs.org'])
  const parsed = parseArgs(['--json', '--channel', 'next', '--registry', 'https://a.example', '--accept', '0.2.2-rc.5'])
  assert.equal(parsed.json, true)
  assert.equal(parsed.channel, 'next')
  assert.deepEqual(parsed.registries, ['https://a.example'])
  assert.equal(parsed.accept, '0.2.2-rc.5')
  assert.throws(() => parseArgs(['--channel', 'nightly']), (error) => error.code === 'ARGS')
  assert.throws(() => parseArgs(['--accept']), (error) => error.code === 'ARGS')
  assert.throws(() => parseArgs(['--nope']), (error) => error.code === 'ARGS')
})

test('[host-watch] writeEvidence 落到 .host-watch/evidence/ 且是合法 JSON', () => {
  const root = makeRoot()
  try {
    const file = writeEvidence(root, { channel: 'latest', latest: '0.2.2-rc.5' }, { now: new Date('2026-12-07T09:30:00+08:00') })
    assert.ok(file.includes(join('.host-watch', 'evidence')))
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).latest, '0.2.2-rc.5')
    // 非权限错误必须照常抛出（负控制：不能把所有写失败都静默吞掉）
    const blocked = writeEvidenceSafe(join(root, 'not-a-dir'), { channel: 'latest' }, { fallbackRoot: root })
    assert.equal(blocked.warning, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('[host-watch] isPermissionError 只认 EPERM/EACCES，其余错误不许吞', () => {
  assert.equal(isPermissionError({ code: 'EPERM' }), true)
  assert.equal(isPermissionError({ code: 'EACCES' }), true)
  assert.equal(isPermissionError({ code: 'ENOTDIR' }), false)
  assert.equal(isPermissionError(null), false)
})

test('[host-watch] main：drift 退出码 10、--json 可解析、evidence 落盘', async () => {
  const root = makeRoot()
  const { io, out } = fakeIo()
  try {
    const code = await main(['--json'], io, {
      root,
      fetchImpl: fakeFetch({ latest: '0.2.2-rc.5' }),
      now: new Date('2026-12-07T09:30:00+08:00'),
    })
    assert.equal(code, EXIT.DRIFT)
    const payload = JSON.parse(out.join(''))
    assert.equal(payload.exitCode, EXIT.DRIFT)
    assert.equal(payload.state, 'drift')
    assert.ok(existsSync(payload.evidence))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('[host-watch] main：无新版本退出码 0；网络失败退出码 2；--accept 推进基线后回到 0', async () => {
  const root = makeRoot({ verified: '0.2.2-rc.5' })
  const { io, err } = fakeIo()
  try {
    const noop = await main(['--json', '--no-evidence'], io, {
      root,
      fetchImpl: fakeFetch({ latest: '0.2.2-rc.5' }),
    })
    assert.equal(noop, EXIT.OK)

    const broken = await main(['--no-evidence'], io, {
      root,
      fetchImpl: async () => {
        throw new Error('offline')
      },
    })
    assert.equal(broken, EXIT.ERROR)
    assert.match(err.join(''), /registry 不可达/)

    const accepting = await main(['--accept', '0.2.2-rc.5', '--no-evidence'], io, {
      root: makeRoot(),
      fetchImpl: fakeFetch({ latest: '0.2.2-rc.5' }),
    })
    assert.equal(accepting, EXIT.OK)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('[host-watch] formatHuman：drift 文案点名版本与 runbook，no-drift 说无需动作', () => {
  const drift = formatHuman({
    registry: 'https://registry.npmmirror.com',
    channel: 'latest',
    latest: '0.2.2-rc.5',
    verified: '0.2.1-rc.5',
    verifiedAt: '2026-10-30',
    pinned: '0.2.0-rc.2',
    state: 'drift',
    verifiedKnown: true,
  })
  assert.match(drift, /DRIFT/)
  assert.match(drift, /0\.2\.2-rc\.5/)
  assert.match(drift, /docs\/host-watch\.md/)
  const idle = formatHuman({
    registry: 'https://registry.npmmirror.com',
    channel: 'latest',
    latest: '0.2.2-rc.5',
    verified: '0.2.2-rc.5',
    verifiedAt: '2026-12-07',
    pinned: null,
    state: 'no-drift',
    verifiedKnown: true,
  })
  assert.match(idle, /无需动作/)
})
