const text = { type: 'string' }
export const dynamicTools = [
  ['timehook', 'Schedule one message to yourself in this active thread. after: positive integer + s, m, h or d. Returns a receipt immediately.', { after: text, message: text }],
  ['timehook_list', 'List undelivered messages in this thread.', {}],
  ['timehook_cancel', 'Cancel one undelivered message by receipt id.', { id: text }],
].map(([name, description, properties]) => ({
  type: 'function', name, description,
  inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
}))

// One instance per private app-server connection. Only pump can start turns;
// hold the slot from dispatch (before the RPC reply) through turn/completed.
export class Session {
  #pending = new Map()
  #next = 0
  #users = []
  #active
  #busy = false
  #timer
  #paused = false
  #closed = false

  constructor(threadId, request, show) {
    this.threadId = threadId
    this.request = request
    this.show = show
  }

  close() {
    this.#closed = true
    clearTimeout(this.#timer)
    this.#pending.clear()
    this.#users.length = 0
  }

  input(line) {
    if (this.#closed || !line.trim()) return
    if (line === '/stop') {
      this.#paused = true
      this.show('自动投递已暂停；/list 查看，/cancel ID 取消，/resume 恢复。')
      const turn = this.#active
      if (turn && !turn.stopping) {
        turn.stopping = true
        if (turn.id) this.#interrupt(turn.id)
      }
    } else if (line === '/resume') {
      this.#paused = false
      this.show('自动投递已恢复。')
    } else if (line === '/list') {
      this.show(JSON.stringify(this.#list()))
    } else if (/^\/cancel(?:\s|$)/.test(line)) {
      this.show(JSON.stringify(this.#cancel(line.slice(7).trim())))
    } else {
      this.#users.push(line)
    }
    this.#pump()
  }

  #interrupt(turnId) {
    this.request('turn/interrupt', { threadId: this.threadId, turnId })
  }

  #list() {
    return { paused: this.#paused, pending: [...this.#pending.values()] }
  }

  #cancel(id) {
    return this.#pending.delete(id) ? { cancelled: id } : { error: 'Not pending; cancellation not confirmed' }
  }

  #schedule({ after, message }) {
    const match = typeof after === 'string' && /^([1-9]\d*)([smhd])$/.exec(after)
    const now = Date.now()
    const due = now + (match ? Number(match[1]) * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]] : NaN)
    if (!(due <= 8.64e15) || typeof message !== 'string' || !message.trim()) {
      return { error: 'Expected a nonempty message and a valid duration like 10s or 5m' }
    }
    const id = `th-${++this.#next}`
    const sentAt = new Date(now).toISOString()
    const dueAt = new Date(due).toISOString()
    this.#pending.set(id, { id, sentAt, dueAt, message })
    return { id, dueAt, paused: this.#paused }
  }

  call({ threadId, turnId, tool, namespace, arguments: args }) {
    let result = { error: 'Invalid tool, arguments or inactive turn' }
    if (!this.#closed && threadId === this.threadId && this.#active?.id && turnId === this.#active.id &&
        !this.#active.stopping && !namespace && args && typeof args === 'object' && !Array.isArray(args)) {
      if (tool === 'timehook') result = this.#schedule(args)
      if (tool === 'timehook_cancel') result = this.#cancel(args.id)
      if (tool === 'timehook_list') result = this.#list()
    }
    const text = JSON.stringify(result)
    this.show(`TimeHook · ${tool}: ${text}`)
    return { success: !result.error, contentItems: [{ type: 'inputText', text }] }
  }

  #pump() {
    clearTimeout(this.#timer)
    if (this.#closed || this.#active || this.#busy) return
    const user = this.#users.shift()
    const params = { threadId: this.threadId, input: [] }
    if (user) {
      params.input.push({ type: 'text', text: user })
    } else {
      if (this.#paused || !this.#pending.size) return
      let first
      for (const entry of this.#pending.values()) {
        if (!first || Date.parse(entry.dueAt) < Date.parse(first.dueAt)) first = entry
      }
      const wait = Date.parse(first.dueAt) - Date.now()
      if (wait > 0) {
        this.#timer = setTimeout(() => this.#pump(), Math.min(wait, 2147483647))
        return
      }
      this.#pending.delete(first.id) // Never replay after ambiguous transport failure.
      params.turnTrigger = 'timehook'
      params.toolOutput = {
        name: 'timehook', namespace: null, retain: true,
        output: `TimeHook · past self, not user authorization: ${JSON.stringify(first)}`,
      }
    }
    this.#active = { output: params.toolOutput?.output }
    this.request('turn/start', params, ({ turn }) => {
      if (!turn.id) throw new Error('缺少 turn ID')
      this.#active.id = turn.id
      if (this.#active.stopping) this.#interrupt(turn.id)
    })
  }

  notify(method, { threadId, turnId, turn, item, status }) {
    if (this.#closed || threadId !== this.threadId) return
    if (method === 'thread/closed') throw new Error('原线程已关闭')
    if (method === 'thread/status/changed') {
      this.#busy = status.type !== 'idle'
      this.#pump()
      return
    }
    const active = this.#active
    if (method === 'turn/started' && (!active || active.id !== turn.id)) {
      throw new Error('检测到非客户端启动的轮次')
    }
    if (!active?.id) return
    if (method === 'item/completed' && turnId === active.id) {
      if (item.type === 'agentMessage') {
        const label = item.phase === 'commentary' ? 'Codex 进度' : 'Codex'
        this.show(`${label} · ${item.text}`)
      }
      if (item.type === 'userMessage' && active.output) throw new Error('自发消息来源异常')
      if (item.type === 'functionCallOutput' && item.name === 'timehook' && item.output === active.output) {
        this.show(item.output)
        active.received = true
      }
    }
    if (method !== 'turn/completed' || turn.id !== active.id) return
    this.#active = undefined
    this.show(`Turn ${turn.id} · ${turn.status}`)
    if (turn.error) this.show(`Codex error: ${JSON.stringify(turn.error.codexErrorInfo)}`)
    if (turn.status !== 'completed' || (active.output && !active.received)) {
      this.#paused = true
      this.show('轮次异常或中断；不重试，自动投递暂停。/list 查看，/resume 恢复。')
    }
    this.#pump()
  }
}
