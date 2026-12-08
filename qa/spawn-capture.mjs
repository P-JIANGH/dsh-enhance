/**
 * 子进程捕获的统一入口（QA 驱动与载荷检查共用）。
 *
 * 先按常规方式 spawn（`encoding: 'utf8'`，内部就是管道）。若**管道被拒绝**——
 * DSH 的 workspace-write 沙箱（Windows）禁止子进程打开命名管道，`spawnSync` 会
 * 直接 `EPERM`——则退回"临时文件接 stdout/stderr 再读回"，语义不变。
 *
 * 为什么值得内建：没有这条回退，`pnpm test` / `qa:pack` / `qa:preset` 在
 * DSH 会话（也就是宿主巡检的定时任务）里全部假红，巡检无法在原地完成一轮验收。
 */

import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 管道被沙箱拒绝时的错误码（Windows 上表现为 spawn EPERM）。 */
function isPipeDenied(error) {
  return Boolean(error) && error.code === 'EPERM'
}

/** 是否显式要求 shell（spawn 的 shell 选项在两种捕获方式下都要携带）。 */
function baseOptions(options) {
  const { encoding: _encoding, captureDir: _captureDir, stdio: _stdio, ...rest } = options
  return rest
}

/**
 * 用临时文件捕获子进程输出（沙箱兼容路径）。
 *
 * @param {string} cmd 可执行文件
 * @param {string[]} argv 参数
 * @param {import('node:child_process').SpawnSyncOptions & { captureDir?: string }} options
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
export function captureViaFiles(cmd, argv, options = {}) {
  const dir = options.captureDir ?? tmpdir()
  mkdirSync(dir, { recursive: true })
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const outFile = join(dir, `spawn-capture-${stamp}.out.log`)
  const errFile = join(dir, `spawn-capture-${stamp}.err.log`)
  const outFd = openSync(outFile, 'w')
  const errFd = openSync(errFile, 'w')
  let result
  try {
    result = spawnSync(cmd, argv, { ...baseOptions(options), stdio: ['ignore', outFd, errFd] })
  } finally {
    closeSync(outFd)
    closeSync(errFd)
  }
  const stdout = existsSync(outFile) ? readFileSync(outFile, 'utf8') : ''
  const stderr = existsSync(errFile) ? readFileSync(errFile, 'utf8') : ''
  return { ...result, stdout, stderr }
}

/**
 * spawnSync，并把 stdout/stderr 以 utf8 返回；管道被拒时自动退回文件捕获。
 *
 * @param {string} cmd 可执行文件
 * @param {string[]} argv 参数
 * @param {import('node:child_process').SpawnSyncOptions & { captureDir?: string }} [options]
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
export function spawnCapture(cmd, argv, options = {}) {
  const piped = { ...baseOptions(options), encoding: 'utf8' }
  const first = spawnSync(cmd, argv, piped)
  if (!isPipeDenied(first.error)) return first
  return captureViaFiles(cmd, argv, options)
}
