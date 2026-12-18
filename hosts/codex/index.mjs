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
  if (args.length === 1 && args[0] === '--tui') return (await import('./tui.mjs')).launchTui()
  if (args.length) throw new Error('用法：timehook codex [--tui]（不接受参数透传）')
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
  hint: '仅在 timehook codex 或 timehook codex --tui 实际提供工具时，用 timehook({after:"5m",message:"…"}) 发送，timehook_list({}) 查看，timehook_cancel({id:"回执ID"}) 取消。回复自发工具输出时注明 TimeHook 来源。普通 codex 不会因这段规则获得工具。',
  notes: '这里只装规则。timehook codex 是独立行式客户端（只读、不批准请求、中断暂停）；timehook codex --tui 是官方 TUI 实验桥（仅 0.177.3 新会话，本地模拟模型验证，沿用宿主权限，中断清空）。均需实验性 App Server 和支持独立工具输出的提供方，退出丢弃预约。',
}
