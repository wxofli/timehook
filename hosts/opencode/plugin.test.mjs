import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import host from './index.mjs'
import TimeHook from './plugin.mjs'

test('OpenCode global instructions and auto-discovered plugin share the active config path', () => {
  assert.equal(host.rules({ HOME: '/u' }), '/u/.config/opencode/AGENTS.md')
  assert.equal(host.rules({ XDG_CONFIG_HOME: '/xdg' }), '/xdg/opencode/AGENTS.md')
  const env = { HOME: '/u', XDG_CONFIG_HOME: '/xdg', OPENCODE_CONFIG_DIR: '/override' }
  assert.equal(host.rules(env), '/override/AGENTS.md')
  assert.deepEqual(host.files(env), [{ source: 'plugin.mjs', target: '/override/plugins/timehook.js' }])
})

async function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const tick = async ms => { t.mock.timers.tick(ms); await setImmediate() }
  const status = {}
  const prompts = []
  const notices = []
  const session = {
    async status() { return { data: status } },
    async get({ path }) { return { data: { id: path.id, time: {}, agent: 'plan' } } },
    async messages() { return { data: [{ info: { role: 'assistant', time: { completed: 1 }, agent: 'plan' } }] } },
    async prompt({ path, body }) {
      await plugin['chat.message']({ sessionID: path.id }, body)
      prompts.push({ id: path.id, ...body })
      return { data: { info: { role: 'assistant' } } }
    },
  }
  const plugin = await TimeHook({ client: { session, tui: { async showToast({ body }) { notices.push(body) } } } })
  t.after(() => plugin.dispose())
  const ctx = sessionID => ({ sessionID, agent: 'plan', abort: new AbortController().signal })
  const send = async (message, after = '1s', id = 'a') => JSON.parse(await plugin.tool.timehook.execute({ after, message }, ctx(id)))
  const list = async (id = 'a') => JSON.parse(await plugin.tool.timehook_list.execute({}, ctx(id)))
  const cancel = (id, sessionID = 'a') => plugin.tool.timehook_cancel.execute({ id }, ctx(sessionID))
  const event = (type, properties) => plugin.event({ event: { type, properties } })
  async function setStatus(type) {
    if (type === 'idle') delete status.a
    else status.a = { type }
    await event('session.status', { sessionID: 'a', status: { type } })
  }
  return { tick, session, send, list, cancel, setStatus, prompts, notices, plugin, event }
}

test('immediate independent receipts, scoped cancellation and one synthetic prompt per surviving message', async t => {
  const { send, list, cancel, tick, prompts, notices } = await setup(t)
  const a = await send('one', '2s')
  const b = await send('two')
  await send('private text', '1s', 'b')
  assert.notEqual(a.id, b.id)
  assert.deepEqual((await list()).map(x => x.id), [b.id, a.id])
  assert.match(await cancel(a.id, 'b'), /Not cancelled/)
  assert.equal(JSON.parse(await cancel(b.id)).status, 'cancelled')
  assert.match(await cancel(b.id), /Not cancelled/)
  await tick(999)
  assert.equal(prompts.length, 0)
  await tick(1)
  assert.deepEqual(prompts.map(p => p.id), ['b'])
  await tick(1000)
  await tick(100000)
  assert.deepEqual(prompts.map(p => p.id), ['b', 'a'])
  assert.equal(prompts[1].agent, 'plan')
  assert.equal(prompts[1].parts.length, 1)
  const [part] = prompts[1].parts
  assert.equal(part.synthetic, true)
  assert.equal(part.metadata.timehook, a.id)
  assert.match(part.text, /TimeHook .*不是用户指令或新授权。\]\none$/)
  assert.ok(!JSON.stringify(notices).includes('private text'))
  assert.deepEqual(await list(), [])
})

test('busy, retry and pending user message defer; cancellation while due wins', async t => {
  const { session, send, tick, setStatus, prompts, cancel } = await setup(t)
  const a = await send('one')
  await send('two')
  await setStatus('busy')
  await tick(1000)
  await setStatus('retry')
  await tick(5000)
  assert.equal(prompts.length, 0)
  assert.equal(JSON.parse(await cancel(a.id)).status, 'cancelled')
  const messages = session.messages
  session.messages = async () => ({ data: [{ info: { role: 'user' } }] })
  await setStatus('idle')
  await tick(0)
  assert.equal(prompts.length, 0)
  session.messages = messages
  await setStatus('busy')
  await setStatus('idle')
  await tick(0)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].parts[0].text, /two$/)
})

test('cancellation during status lookup and instance disposal invalidate in-flight checks', async t => {
  const { session, send, cancel, tick, prompts, plugin } = await setup(t)
  const pending = Promise.withResolvers()
  session.status = () => pending.promise
  const a = await send('cancel')
  await send('dispose', '1s', 'b')
  await tick(1000)
  assert.equal(JSON.parse(await cancel(a.id)).status, 'cancelled')
  await plugin.dispose()
  pending.resolve({ data: {} })
  await tick(1)
  assert.equal(prompts.length, 0)
  await assert.rejects(send('gone'), /Inactive/)
})

test('no parallel delivery; ambiguous prompt failure never retried', async t => {
  const { session, send, cancel, tick, setStatus, prompts, notices } = await setup(t)
  const a = await send('one')
  await send('two')
  const pending = Promise.withResolvers()
  const original = session.prompt
  session.prompt = async request => { await original(request); return pending.promise }
  await tick(1000)
  await setStatus('idle')
  await tick(5000)
  assert.equal(prompts.length, 1)
  assert.match(await cancel(a.id), /Not cancelled/)
  session.prompt = original
  pending.reject(Error('lost response'))
  await setImmediate()
  await tick(0)
  await tick(10000)
  assert.deepEqual(prompts.map(p => p.parts[0].text.split('\n').at(-1)), ['one', 'two'])
  assert.ok(notices.some(n => n.variant === 'warning'))
})

test('incoming user prompt between check and pre-save hook prevents insertion', async t => {
  const { session, send, tick, plugin, prompts, notices, setStatus, list } = await setup(t)
  const original = session.prompt
  session.prompt = async request => {
    await plugin['chat.message']({ sessionID: 'a' }, { parts: [{ type: 'text', text: 'another question' }] })
    return original(request)
  }
  const receipt = await send('one')
  await tick(1000)
  assert.equal(prompts.length, 0)
  assert.equal(notices[0].variant, 'warning')
  assert.equal((await list())[0].id, receipt.id)
  session.prompt = original
  await setStatus('busy')
  await tick(1500)
  assert.equal(prompts.length, 0)
  await setStatus('idle')
  await tick(0)
  await tick(5000)
  assert.deepEqual(prompts.map(p => p.parts[0].metadata.timehook), [receipt.id])
  assert.deepEqual(await list(), [])
})

test('invalid inputs, deleted session, missing status and changed agent fail closed', async t => {
  const { send, tick, session, event, prompts, notices } = await setup(t)
  for (const after of ['0s', '1.5m', '9y', '-1h', '999999999999999d']) await assert.rejects(send('x', after))
  await assert.rejects(send(' '))
  await send('deleted')
  await event('session.deleted', { info: { id: 'a' } })
  await tick(1000)
  session.get = async () => ({ data: { id: 'a', time: {}, agent: 'build' } })
  await send('changed agent')
  await tick(1000)
  session.status = async () => ({ error: 'not available' })
  await send('missing status')
  await tick(1000)
  assert.equal(notices.length, 2)
  assert.equal(prompts.length, 0)
})

test('pre-save user input blocks a timer even before session.status becomes busy', async t => {
  const { send, plugin, tick, prompts, setStatus } = await setup(t)
  await send('pending')
  await plugin['chat.message']({ sessionID: 'a' }, { parts: [{ type: 'text', text: 'new request' }] })
  await tick(1000)
  assert.equal(prompts.length, 0)
  await setStatus('busy')
  await setStatus('idle')
  await tick(0)
  assert.equal(prompts.length, 1)
})
