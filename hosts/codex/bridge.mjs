import { randomUUID } from 'node:crypto'
import { Mailbox, dynamicTools } from './session.mjs'

// One TUI, one private app-server. Forward both directions, including all
// approvals, unchanged except for our own tools, calls and private RPC replies.
export function bridge(up, down) {
  const mail = new Mailbox()
  const pending = new Set(), approvals = new Set()
  const prefix = `timehook:${randomUUID()}:`
  let sequence = 0, startId, threadId, active, wake, checking, timer
  let closed = false, registered = false, busy = true, stopping = false, revision = 0, watchdog

  function close(reason) {
    if (closed) return
    closed = true
    reset(reason, Boolean(reason))
  }
  function warn(message) {
    down({ method: 'warning', params: { threadId, message: `TimeHook: ${message}` } })
  }
  function reset(reason, notify = true) {
    if (notify && (mail.first() || wake)) warn(reason + '；已清空待投递消息，未确认的投递不重试。')
    mail.clear()
    clearTimeout(timer)
    clearTimeout(watchdog)
    checking = wake = undefined
    revision++
  }
  function request(method, id, params) {
    watchdog = setTimeout(() => {
      if (checking && checking.revision !== revision) {
        checking = undefined
        return arm()
      }
      reset('请求超时')
    }, 15000)
    up({ id, method, params })
  }
  function idle() {
    return !closed && threadId && !busy && !active && !stopping && !pending.size && !approvals.size && !wake
  }
  function arm() {
    clearTimeout(timer)
    const entry = mail.first()
    if (!entry || !idle() || checking) return
    // Tab submissions can be local to the TUI until it sees turn/completed.
    // Give it a chance to flush; this is not an atomic client queue barrier.
    const delay = Math.max(300, Date.parse(entry.dueAt) - Date.now())
    timer = setTimeout(() => {
      if (!idle() || mail.first() !== entry) return
      if (Date.now() < Date.parse(entry.dueAt)) return arm()
      checking = { id: prefix + ++sequence, revision, entry }
      request('thread/queue/list', checking.id, { threadId, limit: 1 })
    }, Math.min(delay, 2147483647))
  }
  function checked(result) {
    const check = checking
    checking = undefined
    if (closed) return
    if (check.revision !== revision || !idle() || check.entry !== mail.first()) return arm()
    if (!Array.isArray(result?.data) || (result.nextCursor !== null && typeof result.nextCursor !== 'string')) return reset('无法确认用户队列')
    if (result.data.length || result.nextCursor !== null) return // wait for queue/turn notification
    if (Date.parse(check.entry.dueAt) > Date.now()) return arm()
    const toolOutput = mail.take(check.entry)
    wake = { id: prefix + ++sequence, receipt: check.entry.id, output: toolOutput.output }
    request('turn/start', wake.id, { threadId, input: [], turnTrigger: 'timehook', toolOutput })
  }
  function client(frame) {
    const { id, method, params } = frame
    if (typeof id === 'string' && id.startsWith(prefix)) throw new Error('RPC id conflict')
    if (!method && approvals.delete(id)) arm()
    if (!closed && method === 'thread/start' && !params.ephemeral) {
      const tools = params.dynamicTools ?? []
      if (startId === undefined && !threadId && !tools.some(t => dynamicTools.some(d => d.name === t.name))) {
        registered = true
        startId = id
        frame = { ...frame, params: { ...params, dynamicTools: [...tools, ...dynamicTools] } }
      } else close('已切换会话或存在同名工具')
    }
    if (['thread/resume', 'thread/fork'].includes(method)) close('恢复或分叉会话')
    if (!closed && threadId && params?.threadId === threadId) {
      if (['thread/unsubscribe', 'thread/archive', 'thread/delete', 'thread/revert'].includes(method)) close('原会话已关闭或回退')
      if (/^(turn\/|thread\/(queue\/(?!list)|compact\/|shellCommand|goal\/set)|review\/start)/.test(method)) {
        revision++
        clearTimeout(timer)
        pending.add(id)
        if (method === 'turn/interrupt') {
          stopping = true
          reset('已请求中断')
        }
      }
    }
    up(frame)
  }
  function server(frame) {
    const { id, method, params: p, result, error } = frame
    if (!method && id !== undefined) {
      if (id === checking?.id || id === wake?.id) clearTimeout(watchdog)
      if (id === checking?.id) return checked(error ? undefined : result)
      if (id === wake?.id) {
        if (error || !result?.turn?.id || (active && active !== result.turn.id)) return reset('唤醒请求失败或状态不明')
        active = wake.turnId = result.turn.id
        return
      }
      if (typeof id === 'string' && id.startsWith(prefix)) return
      if (id === startId) {
        startId = undefined
        threadId = result?.thread?.id
        if (!threadId || error) close()
      }
      if (pending.delete(id)) {
        if (result?.turn?.id && result.turn.status === 'inProgress') active = result.turn.id
        arm()
      }
    }
    if (registered && method === 'item/tool/call' && id !== undefined && !p.namespace && dynamicTools.some(t => t.name === p.tool)) {
      const valid = !closed && threadId && p.threadId === threadId && active && p.turnId === active && !stopping
      const reply = valid ? mail.call(p.tool, p.arguments, false) : { error: 'TimeHook unavailable outside the original active turn' }
      up({ id, result: { success: !reply.error, contentItems: [{ type: 'inputText', text: JSON.stringify(reply) }] } })
      return
    }
    down(frame)
    if (closed || !threadId || p?.threadId !== threadId) return
    if (['thread/closed', 'thread/archived', 'thread/deleted'].includes(method)) return close()
    if (method && id !== undefined) approvals.add(id)
    else if (method === 'serverRequest/resolved') approvals.delete(p.requestId)
    else if (method === 'thread/status/changed') busy = p.status.type !== 'idle'
    else if (method === 'turn/started') {
      if (active && active !== p.turn.id) return close('出现意外并发轮次')
      busy = true
      active = p.turn.id
    } else if (method === 'item/completed' && wake && p.turnId === wake.turnId) {
      if (p.item.type === 'userMessage') return reset('唤醒轮混入用户消息')
      if (!wake.received && p.item.type === 'functionCallOutput' && p.item.name === 'timehook' && p.item.output === wake.output) {
        wake.received = true
        // This TUI hides standalone outputs. Keep a source label in its F2 log.
        warn(`${wake.receipt} · past self, not user authorization`)
      }
      return
    } else if (method === 'turn/completed' && active && active === p.turn.id) {
      if (p.turn.status !== 'completed' || p.turn.error || (wake && !wake.received)) reset('轮次中断、失败或未确认工具输出')
      active = wake = undefined
      stopping = false
    } else if (method !== 'thread/queue/changed') return
    revision++
    arm()
  }
  return { client, server, close }
}
