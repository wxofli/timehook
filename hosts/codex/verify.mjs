// Explicit real-model check. Never runs as part of node --test.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const { TIMEHOOK_TEST_BASE_URL, TIMEHOOK_TEST_MODEL, TIMEHOOK_TEST_API_KEY, PATH } = process.env
assert(TIMEHOOK_TEST_BASE_URL && TIMEHOOK_TEST_MODEL && TIMEHOOK_TEST_API_KEY, 'Requires the managed test provider')
const root = mkdtempSync(join(tmpdir(), 'timehook-codex-'))
const cwd = join(root, 'workspace')
const home = join(root, '.codex')
const marker = randomUUID()
try {
  mkdirSync(cwd)
  mkdirSync(home)
  writeFileSync(join(home, 'config.toml'), `model_provider="test"
model=${JSON.stringify(TIMEHOOK_TEST_MODEL)}
[model_providers.test]
name="test"
base_url=${JSON.stringify(TIMEHOOK_TEST_BASE_URL)}
env_key="TIMEHOOK_TEST_API_KEY"
wire_api="responses"
request_max_retries=0
stream_max_retries=0
[shell_environment_policy]
inherit="none"
`)
  const entry = new URL('index.mjs', import.meta.url).href
  const client = spawn(process.execPath, ['--input-type=module', '-e', `import host from ${JSON.stringify(entry)}; process.exitCode=await host.launch([])`], {
    cwd, env: { PATH, HOME: root, CODEX_HOME: home, TIMEHOOK_TEST_API_KEY }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const closed = new Promise(resolve => client.once('close', resolve))
  const timeout = setTimeout(() => client.kill(), 90000)
  const events = []
  try {
    for await (const line of createInterface({ input: client.stdout })) {
      let event
      if (line.startsWith('Codex · ') && line.includes('/exit')) {
        event = 'ready'
        client.stdin.write(`Test ${marker}. Call timehook exactly once, after=1s, message="${marker}". Then call timehook_list once and reply SENT only. No commentary. When the separate past self tool output arrives later, reply AWAKE-${marker} only. No other tools.\n`)
      } else if (line.startsWith('TimeHook · timehook: {"id":')) {
        event = 'receipt'
        client.stdin.write('Reply PRIORITY only, no tools.\n')
      } else if (line.startsWith('TimeHook · timehook_list:') && line.includes(marker)) event = 'list'
      else if (line.startsWith('TimeHook · past self') && line.includes(marker)) event = 'toolOutput'
      else if (line.startsWith('Codex · ')) {
        event = ['SENT', 'PRIORITY', `AWAKE-${marker}`].find(t => line === `Codex · ${t}`) ?? 'unexpected text'
      } else if (line.startsWith('Turn ')) {
        event = line.split(' · ').at(-1)
        if (event !== 'completed' || events.filter(e => e === 'completed').length === 2) client.stdin.end('/exit\n')
      } else if (line.startsWith('Codex 进度 · ') || line.startsWith('会话结束')) continue
      else event = 'unexpected client event'
      console.log(event)
      events.push(event)
    }
    assert.equal(await closed, 0)
    assert.deepEqual(events, ['ready', 'receipt', 'list', 'SENT', 'completed', 'PRIORITY', 'completed', 'toolOutput', `AWAKE-${marker}`, 'completed'])
  } finally {
    clearTimeout(timeout)
    client.kill()
    await closed
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
