import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { listen } from './socket.mjs'
import { bridge } from './bridge.mjs'

export async function launchTui() {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.platform === 'win32') {
    throw new Error('--tui 需要 Unix 交互终端')
  }
  const version = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 5000 })
  if (version.status !== 0 || version.stdout.trim() !== 'codex-cli 0.177.3') {
    throw new Error('--tui 实验入口仅适配 codex-cli 0.177.3')
  }
  const root = mkdtempSync(join(tmpdir(), 'th-'))
  const path = join(root, 'rpc')
  let tui, server, closeSocket, rpc, timer, result
  const stop = (code = 1) => {
    if (result !== undefined) return
    result = code
    clearTimeout(timer)
    rpc?.close()
    closeSocket?.()
    server?.stdin.end()
    for (const child of [server, tui]) {
      if (!child?.pid || child.exitCode !== null || child.signalCode !== null) continue
      child.kill()
      const force = setTimeout(() => child.kill('SIGKILL'), 3000)
      force.unref()
      child.once('exit', () => clearTimeout(force))
    }
  }
  const abort = () => stop(1)
  try {
    if (Buffer.byteLength(path) > 100) throw new Error('TMPDIR 太长，无法创建私有 Unix socket')
    closeSocket = await listen(path, send => {
      clearTimeout(timer)
      server = spawn('codex', ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] })
      server.on('error', abort).on('exit', abort)
      server.stdin.on('error', abort)
      rpc = bridge(frame => server.stdin.write(JSON.stringify(frame) + '\n'), send)
      createInterface({ input: server.stdout }).on('line', line => {
        if (result !== undefined) return
        try { rpc.server(JSON.parse(line)) } catch { abort() }
      })
      return rpc.client
    }, () => {
      rpc?.close()
      if (result === undefined) timer = setTimeout(abort, 1500)
    })
    process.once('SIGTERM', abort)
    process.once('SIGHUP', abort)
    process.once('SIGINT', abort)
    timer = setTimeout(abort, 30000)
    tui = spawn('codex', ['--remote', `unix://${path}`], { stdio: 'inherit' })
    tui.on('error', abort)
    const code = await new Promise(resolve => tui.once('close', resolve))
    stop(code ?? 1)
    return result
  } finally {
    stop()
    clearTimeout(timer)
    process.off('SIGTERM', abort)
    process.off('SIGHUP', abort)
    process.off('SIGINT', abort)
    rmSync(root, { force: true, recursive: true })
  }
}
