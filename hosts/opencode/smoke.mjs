// Explicit Linux integration test. No model traffic unless --live is present.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import host from './index.mjs'

const live = process.argv.includes('--live')
const binary = resolve(process.argv[2])
const { TIMEHOOK_TEST_BASE_URL: base, TIMEHOOK_TEST_API_KEY: key, TIMEHOOK_TEST_MODEL: model } = process.env
if (live && (!base || !key || !model)) throw Error('Missing TIMEHOOK_TEST_* environment')
const root = await mkdtemp(join(tmpdir(), 'timehook-opencode-'))
const token = randomUUID().slice(0, 8)
const env = {
  OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', npm_config_registry: 'http://127.0.0.1:9', npm_config_offline: 'true',
  HOME: root, TMPDIR: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'),
  XDG_STATE_HOME: join(root, 'state'), XDG_CACHE_HOME: join(root, 'cache'), PATH: process.env.PATH,
  OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
  OPENCODE_SERVER_PASSWORD: randomUUID(), TERM: 'xterm-256color', LANG: 'C.UTF-8',
}
const cwd = join(root, 'project')
const relayToken = randomUUID()
let requests = 0
let rulesSeen = false
let syntheticSeen = false
let interject
const relay = createServer(async (req, res) => {
  try {
    if (req.headers.authorization !== `Bearer ${relayToken}`) return res.writeHead(403).end()
    if (req.method !== 'POST' || req.url !== (live ? '/v1/responses' : '/v1/chat/completions') || ++requests > (live ? 4 : 7)) {
      return res.writeHead(400).end()
    }
    let body = ''
    for await (const chunk of req) body += chunk
    rulesSeen ||= body.includes(`RULE-${token}`)
    syntheticSeen ||= body.includes('[TimeHook ·')
    console.log('model request', requests, req.url, 'rules', rulesSeen, 'synthetic source', body.includes('[TimeHook ·'))
    if (live) {
      const response = await fetch(`${base}/responses`, { method: 'POST', body,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(60000) })
      console.log('upstream status', response.status)
      res.writeHead(response.status, { 'content-type': response.headers.get('content-type') })
      for await (const chunk of response.body) res.write(chunk)
      return res.end()
    }
    const n = requests
    const tools = ['timehook', 'timehook', 'timehook_cancel', 'timehook_list']
    const name = tools[n - 1]
    const args = n <= 2 ? { after: '1s', message: `${n === 1 ? 'WAKE' : 'DROP'}-${token}` } : {}
    if (n === 3) {
      await wait(1500) // both due, but busy; cancel only the second
      const result = JSON.parse(body).messages.find(m => m.tool_call_id === 'call_2')
      args.id = JSON.parse(result.content).id
    }
    if (n === 5) await interject()
    const delta = name ? { tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: {
      name, arguments: JSON.stringify(args),
    } }] } : { content: `${['READY', 'PRIORITY', 'AWAKE'][n - 5]}-${token}` }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [part, finish_reason] of [[delta, null], [{}, name ? 'tool_calls' : 'stop']]) {
      const choices = [{ index: 0, delta: part, finish_reason }]
      res.write(`data: ${JSON.stringify({ id: `answer_${n}`, model: 'mock', created: 1, choices })}\n\n`)
    }
    res.end('data: [DONE]\n\n')
  } catch {
    res.writeHead(400).end()
  }
})
let server, tui
try {
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const [file] = host.files(env)
  await mkdir(dirname(file.target), { recursive: true })
  await mkdir(cwd)
  await copyFile(new URL(file.source, import.meta.url), file.target)
  await writeFile(host.rules(env), `${host.hint}\nRULE-${token}`)
  const modelID = live ? model : 'mock'
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    model: `probe/${modelID}`, enabled_providers: ['probe'], snapshot: false,
    provider: { probe: {
      npm: live ? '@ai-sdk/openai' : '@ai-sdk/openai-compatible', name: 'Probe',
      options: { baseURL: `http://127.0.0.1:${relay.address().port}/v1`, apiKey: relayToken },
      models: { [modelID]: { name: modelID, limit: { context: 128000, output: 4096 } } },
    } },
    permission: { '*': 'deny', timehook: 'allow', timehook_list: 'allow', timehook_cancel: 'allow' },
  })
  server = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], { env, cwd, stdio: ['ignore', 'pipe', 'ignore'] })
  let url
  server.stdout.on('data', chunk => { url ||= chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] })
  for (let i = 0; !url && i < 100; i++) await wait(100)
  assert.ok(url, 'OpenCode did not start')
  async function api(path, body) {
    const response = await fetch(url + path, { headers: {
      authorization: `Basic ${Buffer.from(`opencode:${env.OPENCODE_SERVER_PASSWORD}`).toString('base64')}`,
      'content-type': 'application/json',
    }, method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(90000) })
    if (!response.ok) throw Error(`${path}: HTTP ${response.status}`)
    return response.json()
  }
  const { id } = await api('/session', { title: `Probe-${token}` })
  const other = await api('/session', { title: 'Other' })
  const path = `/session/${id}/message`
  interject = async () => {
    // Test fixture only: submit an ordinary second user request during generation.
    const input = { parts: [{ type: 'text', text: `USER-${token}` }] }
    void api(path, input).catch(() => {})
    for (let i = 0; i < 50; i++) {
      const last = (await api(path)).at(-1)
      if (last.parts.some(p => p.text === `USER-${token}`)) return
      await wait(50)
    }
    throw Error('Second user request not admitted')
  }
  let screen = ''
  tui = spawn('script', ['-qec', 'stty rows 45 cols 145; exec "$BIN" attach "$URL" -s "$SID"', '/dev/null'], {
    cwd, env: { ...env, BIN: binary, URL: url, SID: id }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  tui.stdout.on('data', data => { screen += stripVTControlCharacters(data.toString()) })
  await wait(3000)
  const text = `Tool integration test. First call timehook once with after="1s" and message="WAKE-${token}". Then call timehook_list once and finish replying only READY-${token}. When your synthetic self-message arrives in the next turn, reply without tools with exactly the word AWAKE followed by a hyphen followed by ${token} (no spaces).`
  const first = await api(path, { agent: 'build', model: { providerID: 'probe', modelID }, parts: [{ type: 'text', text }] })
  console.log('first turn', first.info?.finish, first.info?.error?.name, first.parts?.map(p => p.type))
  assert.ok(!first.info.error)
  let messages
  for (let i = 0; i < 300; i++) {
    messages = await api(path)
    if (messages.at(-1).info.error || messages.at(-1).parts.some(p => p.text?.includes(`AWAKE-${token}`))) break
    await wait(200)
  }
  await wait(1200)
  const tools = messages.flatMap(m => m.parts.filter(p => p.type === 'tool'))
  console.log('tools', tools.map(p => [p.tool, p.state.status]), 'history', messages.map(m => m.info.role),
    'TUI toast', screen.includes('self-message'), 'TUI reply', screen.includes(`AWAKE-${token}`))
  assert.ok(rulesSeen && syntheticSeen)
  const expected = live ? ['timehook', 'timehook_list'] : ['timehook', 'timehook', 'timehook_cancel', 'timehook_list']
  assert.deepEqual(tools.map(p => [p.tool, p.state.status]), expected.map(name => [name, 'completed']))
  const receipt = JSON.parse(tools[0].state.output)
  const users = messages.filter(m => m.info.role === 'user')
  assert.equal(users.length, live ? 2 : 3)
  if (!live) {
    assert.deepEqual(JSON.parse(tools[2].state.output), { id: JSON.parse(tools[1].state.output).id, status: 'cancelled' })
    assert.deepEqual(JSON.parse(tools[3].state.output).map(x => x.id), [receipt.id])
    assert.equal(users[1].parts[0].text, `USER-${token}`)
    assert.equal(first.info.parentID, users[1].info.id)
    assert.ok(first.parts.some(p => p.text === `PRIORITY-${token}`))
  }
  const wake = users.at(-1)
  const [part] = wake.parts
  assert.ok(part.synthetic && part.metadata.timehook === receipt.id && part.text.includes(`WAKE-${token}`))
  assert.ok(wake.info.time.created >= first.info.time.completed && wake.info.time.created >= Date.parse(receipt.due))
  assert.ok(messages.at(-1).info.parentID === wake.info.id && messages.at(-1).parts.some(p => p.text?.includes(`AWAKE-${token}`)))
  assert.equal((await api(`/session/${other.id}/message`)).length, 0)
  assert.ok(screen.includes('self-message') && screen.includes(`AWAKE-${token}`), 'No TUI evidence')
  console.log('PASS', live ? 'live' : 'simulated', token, id)
} finally {
  tui?.stdin.end()
  relay.closeAllConnections()
  relay.close()
  await Promise.all([tui, server].map(async child => {
    if (!child?.pid || child.exitCode !== null || child.signalCode) return
    const stopped = once(child, 'exit')
    child.kill()
    const force = setTimeout(() => child.kill('SIGKILL'), 4000)
    await stopped
    clearTimeout(force)
  }))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
