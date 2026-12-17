import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import host from './index.mjs'
import { Session, dynamicTools } from './session.mjs'

test('Codex rules use supplied HOME, CODEX_HOME and existing override; no CLI passthrough', async t => {
  const root = mkdtempSync(join(tmpdir(), 'timehook-rules-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(host.rules({ HOME: root }), join(root, '.codex/AGENTS.md'))
  assert.equal(host.rules({ CODEX_HOME: root }), join(root, 'AGENTS.md'))
  writeFileSync(join(root, 'AGENTS.override.md'), 'override')
  assert.equal(host.rules({ CODEX_HOME: root }), join(root, 'AGENTS.override.md'))
  await assert.rejects(host.launch(['--remote']), /不接受参数/)
  assert.deepEqual(dynamicTools.map(tool => tool.name), ['timehook', 'timehook_list', 'timehook_cancel'])
})

function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const log = [], requests = []
  const session = new Session('A', (method, params, done) => requests.push({ method, params, done }), text => log.push(text))
  t.after(() => session.close())
  session.input('hello')
  requests[0].done({ turn: { id: '1' } })
  function call(tool, args, overrides) {
    const res = session.call({ threadId: 'A', turnId: '1', tool, arguments: args, ...overrides })
    const result = JSON.parse(res.contentItems[0].text)
    assert.equal(res.success, !result.error)
    return result
  }
  function end(id, status = 'completed', threadId = 'A') {
    session.notify('turn/completed', { threadId, turn: { id, status } })
  }
  function receive(id) {
    const { params, done } = requests.at(-1)
    assert.equal(params.threadId, 'A')
    assert.deepEqual(params.input, [])
    assert.equal(params.toolOutput.name, 'timehook')
    done({ turn: { id } })
    session.notify('item/completed', { threadId: 'A', turnId: id, item: { type: 'functionCallOutput', ...params.toolOutput } })
    assert.equal(log.at(-1), params.toolOutput.output)
    end(id)
  }
  return { session, requests, log, call, end, receive }
}

test('busy/approval gates, queued human first, then two overdue outputs in due order only once', t => {
  const { session, requests, call, end, receive } = setup(t)
  const later = call('timehook', { after: '2s', message: 'later' })
  const first = call('timehook', { after: '1s', message: 'first' })
  assert.notEqual(later.id, first.id)
  assert.equal(call('timehook_list', {}).pending.length, 2)
  session.notify('thread/status/changed', { threadId: 'A', status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
  t.mock.timers.tick(3000)
  session.input('priority')
  end('1', 'completed', 'B')
  end('wrong')
  assert.equal(requests.length, 1)
  end('1')
  assert.equal(requests.length, 1)
  session.notify('thread/status/changed', { threadId: 'A', status: { type: 'idle' } })
  assert.deepEqual(requests[1].params.input, [{ type: 'text', text: 'priority' }])
  end('1')
  assert.equal(requests.length, 2)
  requests[1].done({ turn: { id: '2' } })
  end('2')
  assert.match(requests[2].params.toolOutput.output, /first/)
  receive('3')
  assert.match(requests[3].params.toolOutput.output, /later/)
  receive('4')
  t.mock.timers.tick(10000)
  assert.equal(requests.length, 4)
})

test('cancel by receipt from agent or client, never replay, refuse expired receipt', t => {
  const { session, requests, log, call, end, receive } = setup(t)
  const a = call('timehook', { after: '1s', message: 'a' })
  const b = call('timehook', { after: '2s', message: 'b' })
  const c = call('timehook', { after: '3s', message: 'c' })
  assert.deepEqual(call('timehook_cancel', { id: a.id }), { cancelled: a.id })
  assert.ok(call('timehook_cancel', { id: a.id }).error)
  end('1')
  session.input(`/cancel ${b.id}`)
  assert.deepEqual(JSON.parse(log.at(-1)), { cancelled: b.id })
  t.mock.timers.tick(2999)
  assert.equal(requests.length, 1)
  t.mock.timers.tick(1)
  session.input(`/cancel ${c.id}`)
  assert.ok(JSON.parse(log.at(-1)).error)
  assert.match(requests.at(-1).params.toolOutput.output, /"message":"c"/)
  receive('2')
  assert.equal(requests.length, 2)
})

test('stop before RPC acknowledgment interrupts only that turn; /resume required after interrupted or failed', t => {
  const { session, requests, call, end } = setup(t)
  call('timehook', { after: '1s', message: 'pending' })
  end('1')
  session.input('human')
  session.input('/stop')
  requests[1].done({ turn: { id: '2' } })
  assert.equal(requests[2].method, 'turn/interrupt')
  assert.deepEqual(requests[2].params, { threadId: 'A', turnId: '2' })
  assert.ok(call('timehook', { after: '1s', message: 'late' }, { turnId: '2' }).error)
  end('2', 'interrupted')
  t.mock.timers.tick(10000)
  assert.equal(requests.length, 3)
  session.input('new human')
  requests[3].done({ turn: { id: '3' } })
  end('3', 'failed')
  assert.equal(requests.length, 4)
  session.input('/resume')
  assert.match(requests[4].params.toolOutput.output, /pending/)
  requests[4].done({ turn: { id: '4' } })
  end('4', 'failed')
  session.input('/resume')
  assert.equal(requests.length, 5)
})

test('bad arguments and foreign/inactive calls rejected; long timer and session cleanup', t => {
  const { session, requests, call, end } = setup(t)
  const args = { after: '30d', message: 'long' }
  for (const after of ['1', '0s', '-1m', '1.2h', '99999999999999999d', 1]) {
    assert.ok(call('timehook', { ...args, after }).error)
  }
  assert.ok(call('timehook', { ...args, message: '  ' }).error)
  assert.ok(call('timehook', args, { threadId: 'B' }).error)
  assert.ok(call('timehook', args, { turnId: '2' }).error)
  assert.ok(call('timehook', args).id)
  end('1')
  assert.ok(call('timehook', args).error)
  t.mock.timers.tick(2147483647)
  assert.equal(requests.length, 1)
  session.close()
  t.mock.timers.tick(1000000000)
  assert.equal(requests.length, 1)
})

test('reject unexpected turn or user classification; unconfirmed output pauses other deliveries', t => {
  const { session, requests, call, end } = setup(t)
  assert.throws(() => session.notify('turn/started', { threadId: 'A', turn: { id: 'other' } }))
  call('timehook', { after: '1s', message: 'unknown' })
  call('timehook', { after: '1s', message: 'second' })
  end('1')
  t.mock.timers.tick(1000)
  requests[1].done({ turn: { id: '2' } })
  assert.throws(() => session.notify('item/completed', { threadId: 'A', turnId: '2', item: { type: 'userMessage' } }))
  end('2')
  assert.equal(requests.length, 2)
  session.input('/resume')
  assert.match(requests[2].params.toolOutput.output, /second/)
})
