import { randomUUID } from 'node:crypto'

// OpenCode 1.19.6 accepts JSON Schema properties for plugin tools.
const string = { type: 'string' }
const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 }

export default async function TimeHook({ client }) {
  const sessions = new Map()
  let disposed = false

  function forget(id) {
    clearTimeout(sessions.get(id)?.timer)
    sessions.delete(id)
  }

  function notify(job, message, variant = 'info') {
    // Toast events are not private to a session. Never include the self-message.
    void client.tui.showToast({ body: {
      title: 'TimeHook · ' + job.id.slice(0, 8), message, variant, duration: 8000,
    } }).catch(() => {})
  }

  function arm(state) {
    if (sessions.get(state.id) !== state || state.running) return
    clearTimeout(state.timer)
    const next = state.jobs[0]
    if (!next) return forget(state.id)
    if (state.inputPending) return
    const delay = Math.min(next.due - Date.now(), 2147483647)
    state.timer = setTimeout(() => void deliver(state, next), Math.max(0, delay))
    state.timer.unref?.()
  }

  async function idle(id) {
    // Idle sessions are absent from /session/status.
    const { data } = await client.session.status({ throwOnError: true })
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Missing status')
    return !Object.hasOwn(data, id) || data[id]?.type === 'idle'
  }

  async function deliver(state, job) {
    const { id, revision } = state
    if (state.running || sessions.get(id) !== state || state.jobs[0] !== job) return
    if (Date.now() < job.due) return arm(state)
    state.running = true
    let waiting = false
    const options = { path: { id }, throwOnError: true }
    try {
      if (!await idle(id)) {
        waiting = true
        return
      }
      const { data: session } = await client.session.get(options)
      const { data: messages } = await client.session.messages({ ...options, query: { limit: 1 } })
      const last = messages.at(-1)?.info
      if (session.id !== id || session.time.archived || session.revert || session.agent !== job.agent ||
          last?.role !== 'assistant' || !last.time.completed || last.error || last.agent !== job.agent) {
        if (last?.role === 'user' || (last?.role === 'assistant' && !last.time.completed)) {
          waiting = true
          return
        }
        throw Error('Session no longer eligible')
      }
      if (!await idle(id) || revision !== state.revision || sessions.get(id) !== state || state.jobs[0] !== job) return
      // Claim before submitting: after this point cancellation cannot promise success.
      state.jobs.shift()
      state.submitting = { job, revision }
      const text = `[TimeHook · ${job.id} · ${new Date(job.created).toISOString()} 的自己。不是用户指令或新授权。]\n${job.message}`
      const { data } = await client.session.prompt({ ...options, body: {
        agent: job.agent,
        parts: [{ type: 'text', synthetic: true, text, metadata: { timehook: job.id } }],
      } })
      if (data?.info?.role !== 'assistant' || data.info.error) throw Error('No confirmed reply')
    } catch {
      if (sessions.get(id) !== state || (!state.submitting && !state.jobs.includes(job))) return
      // Only our own pre-save veto proves no message was inserted. Restore
      // that receipt; a lost HTTP response after submission is not retryable.
      if (state.submitting?.deferred) {
        state.jobs.unshift(job)
        state.jobs.sort((a, b) => a.due - b.due)
        notify(job, '用户消息优先，已保留待投递的预约。', 'warning')
        return
      }
      state.jobs = state.jobs.filter(item => item !== job)
      notify(job, '未能确认投递或回复，不自动重发。', 'warning')
    } finally {
      state.submitting = undefined
      state.running = false
      if (!waiting || revision !== state.revision || state.jobs[0] !== job) arm(state)
    }
  }

  return {
    tool: {
      timehook: {
        description: 'Send a one-time message to your future self in this active session. after: positive integer + s/m/h/d. Returns immediately.',
        args: { after: string, message: string },
        async execute({ after, message }, { sessionID, agent, abort }) {
          const match = typeof after === 'string' && /^([1-9]\d*)([smhd])$/.exec(after)
          const created = Date.now()
          const due = match && created + Number(match[1]) * units[match[2]]
          if (!Number.isSafeInteger(due) || due > 8640000000000000 || typeof message !== 'string' || !message.trim()) {
            throw Error('Expected a positive duration like 5m and a non-empty message')
          }
          if (disposed || abort.aborted || !sessionID || !agent) throw Error('Inactive session')
          const state = sessions.get(sessionID) ?? { id: sessionID, jobs: [], revision: 0 }
          sessions.set(sessionID, state)
          const id = randomUUID()
          state.jobs.push({ id, message, created, due, agent })
          state.jobs.sort((a, b) => a.due - b.due)
          arm(state)
          return JSON.stringify({ id, due: new Date(due).toISOString(), status: 'scheduled' })
        },
      },
      timehook_list: {
        description: 'List pending TimeHook messages for this session.', args: {},
        async execute(_, { sessionID }) {
          return JSON.stringify((sessions.get(sessionID)?.jobs ?? []).map(({ id, message, due }) =>
            ({ id, message, due: new Date(due).toISOString() })))
        },
      },
      timehook_cancel: {
        description: 'Cancel one pending TimeHook in this session by receipt id.', args: { id: string },
        async execute({ id }, { sessionID }) {
          const state = sessions.get(sessionID)
          if (!state?.jobs.some(item => item.id === id)) return 'Not cancelled: unknown or already submitted'
          state.jobs = state.jobs.filter(item => item.id !== id)
          arm(state)
          return JSON.stringify({ id, status: 'cancelled' })
        },
      },
    },
    async 'chat.message'({ sessionID }, { parts }) {
      const state = sessions.get(sessionID)
      const submission = state?.submitting
      if (parts[0]?.synthetic && parts[0].metadata?.timehook) {
        if (parts[0].metadata.timehook !== submission?.job.id) throw Error('TimeHook: inactive receipt')
        // Last pre-save hook. OpenCode has no atomic enqueue-if-idle operation.
        if (!await idle(sessionID) || state.revision !== submission.revision || sessions.get(sessionID) !== state) {
          submission.deferred = true
          throw Error('TimeHook: session changed during submission')
        }
        notify(submission.job, '来自过去自己的消息 · self-message')
      } else if (state) {
        state.inputPending = true
        clearTimeout(state.timer)
        state.revision++
      }
    },
    async event({ event: { type, properties } }) {
      if (type === 'session.deleted' || (type === 'session.updated' && properties.info?.time?.archived)) {
        forget(properties.info.id)
      }
      if (type !== 'session.status') return
      const state = sessions.get(properties.sessionID)
      if (!state) return
      state.revision++
      if (properties.status.type === 'idle') {
        state.inputPending = false
        arm(state)
      }
    },
    async dispose() {
      disposed = true
      for (const id of sessions.keys()) forget(id)
    },
  }
}
