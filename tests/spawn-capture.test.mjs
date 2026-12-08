// spawn-capture 单测：常规管道捕获，与沙箱禁管道时的文件捕获回退。
//
// 背景：DSH 的 workspace-write 沙箱禁止子进程打开命名管道，`spawnSync` 直接 EPERM。
// 没有回退时，qa:pack / qa:preset / check:pack 在 DSH 会话里全部假红 —— 而宿主巡检的
// 定时任务正是在 DSH 会话里跑。这里钉住两种捕获路径都返回同样的形状。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { captureViaFiles, spawnCapture } from '../qa/spawn-capture.mjs'

const node = process.execPath

test('[spawn-capture] 正常路径捕获 stdout/stderr', () => {
  const res = spawnCapture(node, ['-e', 'console.log("piped-ok"); console.error("piped-err")'])
  assert.equal(res.status, 0)
  assert.match(res.stdout, /piped-ok/)
  assert.match(res.stderr, /piped-err/)
})

test('[spawn-capture] 文件捕获路径（沙箱回退）捕获 stdout/stderr 并保留退出码', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spawn-capture-test-'))
  try {
    const ok = captureViaFiles(node, ['-e', 'console.log("file-ok"); console.error("file-err")'], { captureDir: dir })
    assert.equal(ok.status, 0)
    assert.match(ok.stdout, /file-ok/)
    assert.match(ok.stderr, /file-err/)
    assert.ok(readdirSync(dir).some(name => /spawn-capture-.*\.out\.log$/.test(name)), '输出应落在 captureDir')

    const failed = captureViaFiles(node, ['-e', 'process.exit(3)'], { captureDir: dir })
    assert.equal(failed.status, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('[spawn-capture] 启动失败不抛异常，错误留在 result.error（调用方按现状处理）', () => {
  const res = spawnCapture('definitely-not-a-real-executable-dsh-enhance', ['--version'], { captureDir: tmpdir() })
  assert.ok(res.error)
  assert.equal(res.status, null)
  // 启动失败时 spawnSync 的 stdout/stderr 是 undefined；调用方统一用 ?? '' 兜底。
  assert.equal(res.stdout ?? '', '')
  assert.equal(typeof (res.stderr ?? ''), 'string')
})
