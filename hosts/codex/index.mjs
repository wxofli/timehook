import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { Session, dynamicTools } from './session.mjs'

function ruleCandidates(env) {
  const home = env.CODEX_HOME || join(env.HOME, '.codex')
  if (!isAbsolute(home)) throw new Error('CODEX_HOME 需要绝对路径')
  return ['AGENTS.override.md', 'AGENTS.md'].map(file => join(home, file))
}

function rules(env) {
  const [override, base] = ruleCandidates(env)
  return existsSync(override) ? override : base
}

function show(line) {
  console.log(line.replaceAll('\n', '\\n').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�'))
}

async function launch(args) {
  if (args.length) throw new Error('用法：timehook codex（不接受参数）')
  const child = spawn('codex', ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const server = createInterface({ input: child.stdout })
  let terminal, session, closing, sequence = 0
  const callbacks = new Map()

  function close(code = 0) {
    if (closing !== undefined) return
    closing = code
    session?.close()
    terminal?.close()
    server.close()
    child.stdin.end()
    child.kill()
    if (code) show('Codex 连接异常，未确认的结果未知，不重试。')
    show('会话结束，未投递消息已清除。')
  }
  function send(frame) {
    child.stdin.write(JSON.stringify(frame) + '\n')
  }
  function request(method, params, done = () => {}) {
    const id = ++sequence
    callbacks.set(id, done)
    send({ id, method, params })
  }
  function ready({ thread, sandbox }) {
    if (!thread.id || sandbox.type !== 'readOnly' || sandbox.networkAccess) throw new Error('非预期沙箱')
    session = new Session(thread.id, request, show)
    terminal = createInterface({ input: process.stdin, output: process.stdout })
    terminal.on('line', line => line === '/exit' ? close() : session.input(line))
    terminal.on('SIGINT', () => session.input('/stop'))
    terminal.on('close', () => close())
    show(`Codex · ${thread.id} · 只读沙箱，不批准请求。逐行输入；/list /cancel ID /stop /resume /exit`)
  }
  function receive({ id, method, params, result, error }) {
    if (!method) {
      const done = callbacks.get(id)
      if (!done || error) throw new Error(`RPC #${id} 失败`)
      callbacks.delete(id)
      done(result)
    } else if (id !== undefined) {
      if (session && method === 'item/tool/call') send({ id, result: session.call(params) })
      else {
        show(`不支持请求 ${method}，未批准。`)
        send({ id, error: { code: -32601, message: 'Unsupported client request' } })
      }
    } else {
      session?.notify(method, params ?? {})
    }
  }
  server.on('line', line => {
    if (closing !== undefined) return
    try { receive(JSON.parse(line)) } catch (error) {
      show(error.message)
      close(1)
    }
  })
  child.stdin.on('error', () => close(1))
  child.on('error', () => close(1))
  const shutdown = () => close()
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  request('initialize', {
    clientInfo: { name: 'timehook', version: '0.1' }, capabilities: { experimentalApi: true },
  }, () => {
    send({ method: 'initialized' })
    request('thread/start', { ephemeral: true, sandbox: 'read-only', dynamicTools }, ready)
  })
  await new Promise(resolve => child.once('close', resolve))
  process.off('SIGTERM', shutdown)
  process.off('SIGINT', shutdown)
  close(1)
  return closing
}

export default {
  binary: 'codex', rules, ruleCandidates, launch,
  hint: '仅在 timehook codex 客户端已提供工具时，用 timehook({after:"5m",message:"…"}) 发送，timehook_list({}) 查看，timehook_cancel({id:"回执ID"}) 取消；普通 Codex 不支持。',
  notes: '需显式启动 timehook codex：独立行式客户端，非官方 TUI；只读沙箱，不批准请求。退出丢弃预约，中断暂停自动投递。依赖实验性 App Server 和支持独立工具输出的模型提供方。',
}
