import test from 'node:test'
import assert from 'node:assert/strict'
import { bridge } from './bridge.mjs'
import { dynamicTools } from './session.mjs'

const empty = { data: [], nextCursor: null }
function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const up = [], down = []
  const rpc = bridge(f => up.push(f), f => down.push(f))
  t.after(rpc.close)
  const tick = ms => t.mock.timers.tick(ms)
  const event = (method, params = {}) => rpc.server({ method, params: { threadId: 'A', ...params } })
  const start = id => event('turn/started', { turn: { id } })
  const end = (id, status = 'completed') => event('turn/completed', { turn: { id, status } })
  const idle = () => event('thread/status/changed', { status: { type: 'idle' } })
  function call(tool = 'timehook', args = { after: '1s', message: 'a' }, overrides = {}) {
    rpc.server({ id: 33, method: 'item/tool/call', params: {
      threadId: 'A', turnId: '1', tool, arguments: args, ...overrides,
    } })
    const { id, result } = up.pop()
    assert.equal(id, 33)
    const reply = JSON.parse(result.contentItems[0].text)
    assert.equal(result.success, !reply.error)
    return reply
  }
  function confirm(result = empty) {
    const frame = up.at(-1)
    assert.equal(frame.method, 'thread/queue/list')
    assert.deepEqual(frame.params, { threadId: 'A', limit: 1 })
    rpc.server({ id: frame.id, result })
  }
  const params = { sandbox: 'read-only', approvalPolicy: 'on-request', dynamicTools: [{ name: 'codex_tui' }] }
  rpc.client({ id: 0, method: 'thread/start', params })
  assert.deepEqual(up.pop().params, { ...params, dynamicTools: [...params.dynamicTools, ...dynamicTools] })
  rpc.server({ id: 0, result: { thread: { id: 'A' } } })
  start('1')
  return { rpc, up, down, tick, event, start, end, idle, call, confirm }
}

test('TUI: scoped tools, cancellation, explicit idle + matching completion and one labelled tool output', t => {
  const { up, down, rpc, call, tick, event, end, idle, confirm } = setup(t)
  for (const foreign of [{ threadId: 'B' }, { turnId: '2' }]) assert.ok(call(undefined, undefined, foreign).error)
  const first = call(), second = call()
  assert.equal(call('timehook_list', {}).pending.length, 2)
  assert.deepEqual(call('timehook_cancel', { id: first.id }), { cancelled: first.id })
  end('other')
  tick(5000)
  end('1')
  tick(5000)
  assert.equal(up.length, 0)
  idle()
  tick(350)
  confirm()
  const { id, params, method } = up.at(-1)
  assert.equal(method, 'turn/start')
  assert.deepEqual(params.input, [])
  assert.equal(params.threadId, 'A')
  assert.equal(params.turnTrigger, 'timehook')
  assert.match(params.toolOutput.output, /past self, not user authorization/)
  assert.ok(params.toolOutput.output.includes(second.id))
  assert.equal(params.approvalPolicy, undefined)
  assert.equal(params.sandboxPolicy, undefined)
  rpc.server({ id, result: { turn: { id: 'wake' } } })
  event('item/completed', { turnId: 'wake', item: { type: 'functionCallOutput', ...params.toolOutput } })
  assert.match(down.at(-1).params.message, /TimeHook: th-2/)
  end('wake')
  tick(20000)
  assert.equal(up.length, 2)
  assert.ok(!down.some(f => f.id === id))
})

test('TUI: no auto approval, unrelated RPCs and temporary title threads pass through', t => {
  const { rpc, up, down, call, tick, idle, end } = setup(t)
  const temp = { id: 5, method: 'thread/start', params: { ephemeral: true } }
  rpc.client(temp)
  assert.equal(up.pop(), temp)
  call()
  const approval = { id: 42, method: 'item/commandExecution/requestApproval', params: { threadId: 'A' } }
  rpc.server(approval)
  assert.equal(down.at(-1), approval)
  idle()
  end('1')
  tick(5000)
  assert.deepEqual(up, [])
  const deny = { id: 42, result: { decision: 'decline' } }
  rpc.client(deny)
  assert.equal(up.pop(), deny)
  tick(400)
  assert.equal(up.pop().method, 'thread/queue/list')
})

test('TUI: invalidate stale queue read when a human submits; cancellation wins while overdue', t => {
  const { rpc, up, call, idle, end, tick, start } = setup(t)
  const { id } = call()
  idle()
  end('1')
  tick(1000)
  const check = up.pop()
  const human = { id: 'human', method: 'turn/start', params: { threadId: 'A', input: [{ type: 'text', text: 'stop' }] } }
  rpc.client(human)
  rpc.server({ id: check.id, result: empty })
  tick(1000)
  assert.deepEqual(up, [human])
  rpc.server({ id: 'human', result: { turn: { id: '2', status: 'inProgress' } } })
  start('2')
  assert.deepEqual(call('timehook_cancel', { id }, { turnId: '2' }), { cancelled: id })
  end('2')
  idle()
  tick(20000)
  assert.deepEqual(up, [human])
})

test('TUI: nonempty server queue blocks until notification and fresh empty check', t => {
  const { up, call, idle, end, tick, event, confirm } = setup(t)
  call()
  idle()
  end('1')
  tick(1000)
  confirm({ data: [{ id: 'human' }], nextCursor: null })
  tick(10000)
  assert.equal(up.length, 1)
  event('thread/queue/changed')
  tick(400)
  assert.equal(up.length, 2)
  confirm()
  assert.equal(up.at(-1).method, 'turn/start')
})

test('TUI: do not claim a colliding tool or interfere with TUI responses', () => {
  const up = [], down = []
  const rpc = bridge(f => up.push(f), f => down.push(f))
  const start = { id: 1, method: 'thread/start', params: { dynamicTools: [{ name: 'timehook' }] } }
  rpc.client(start)
  assert.equal(up.pop(), start)
  const call = { id: 2, method: 'item/tool/call', params: { tool: 'timehook', threadId: 'other' } }
  rpc.server(call)
  assert.equal(down.pop(), call)
  assert.deepEqual(up, [])
  rpc.close()
})

for (const reason of ['interrupt', 'failed', 'disconnect', 'switch', 'queue error', 'timeout', 'unknown delivery']) {
  test(`TUI: ${reason} discards pending work, never replays`, t => {
    const { rpc, up, call, idle, end, tick, confirm } = setup(t)
    call()
    call()
    idle()
    if (reason === 'interrupt') rpc.client({ id: 11, method: 'turn/interrupt', params: { threadId: 'A', turnId: '1' } })
    end('1', reason === 'failed' ? 'failed' : 'completed')
    if (reason === 'interrupt') rpc.server({ id: 11, result: {} })
    if (reason === 'disconnect') rpc.close()
    if (reason === 'switch') rpc.client({ id: 22, method: 'thread/resume', params: { threadId: 'B' } })
    tick(1000)
    if (reason === 'queue error') rpc.server({ id: up.at(-1).id, error: { code: -32600 } })
    if (reason === 'timeout') { tick(16000); confirm() }
    if (reason === 'unknown delivery') {
      confirm()
      rpc.server({ id: up.at(-1).id, result: { turn: { id: '2' } } })
      end('2') // missing matching functionCallOutput
    }
    idle()
    tick(50000)
    assert.equal(up.filter(f => f.method === 'turn/start').length, Number(reason === 'unknown delivery'))
    assert.equal(up.filter(f => f.method === 'thread/queue/list').length,
      Number(['queue error', 'timeout', 'unknown delivery'].includes(reason)))
  })
}
