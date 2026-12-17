import assert from 'node:assert/strict';
import { test } from 'node:test';
import timehook from './timehook.mjs';

function runtime(mode = 'tui') {
  const handlers = {}, tools = {}, commands = {}, sent = [], notices = [];
  const state = { idle: true, queued: false, id: 'original' };
  const ctx = {
    mode,
    sessionManager: { getSessionId: () => state.id },
    isIdle: () => state.idle,
    hasPendingMessages: () => state.queued,
    ui: { notify: (text, level) => notices.push({ text, level }) },
  };
  const pi = {
    on(event, handler) { handlers[event] = handler; },
    registerTool(tool) { tools[tool.name] = tool; },
    registerCommand(name, command) { commands[name] = command; },
    sendMessage(message, options) {
      sent.push({ message, options });
      state.idle = false;
    },
  };
  timehook(pi);
  const emit = type => handlers[type]?.({}, ctx);
  const execute = (tool, args, signal) => tools[tool].execute('call', args, signal, undefined, ctx);
  emit('session_start');
  return {
    state, emit, sent, notices, pi,
    schedule: (message, after = '1s', signal) => execute('timehook', { after, message }, signal),
    cancel: (id, signal) => execute('timehook_cancel', { id }, signal),
    list: offset => execute('timehook_list', { offset }),
    command: args => commands.timehook.handler(args, ctx),
  };
}

test.beforeEach(t => t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 }));

test('timehook returns before due and sends a visible custom message exactly once', async t => {
  const r = runtime();
  const { details } = await r.schedule('/new\nPast thought', '5m');
  assert.equal(Date.now(), 10000);
  assert.equal(Date.parse(details.due), 310000);
  t.mock.timers.tick(299999);
  assert.equal(r.sent.length, 0);
  t.mock.timers.tick(1);
  assert.equal(r.sent.length, 1);
  const [{ message, options }] = r.sent;
  assert.equal(message.customType, 'timehook');
  assert.equal(message.display, true);
  assert.match(message.content, /非用户输入或授权/);
  assert.ok(message.content.endsWith('/new\nPast thought'));
  assert.equal(message.details.id, details.id);
  assert.deepEqual(options, { triggerTurn: true, deliverAs: 'followUp' });
  await assert.rejects(r.cancel(details.id), /Nothing cancelled/);
  r.state.idle = true;
  r.emit('agent_settled');
  t.mock.timers.tick(999999);
  assert.equal(r.sent.length, 1);
});

test('timehook defers to busy runs, prompts and queued users; overdue notes remain cancellable', async t => {
  const r = runtime();
  r.state.idle = false;
  const [a, b, c] = await Promise.all(['PR', 'deploy', 'tests'].map(text => r.schedule(text)));
  assert.equal(new Set([a.details.id, b.details.id, c.details.id]).size, 3);
  t.mock.timers.tick(2000);
  r.emit('agent_end');
  t.mock.timers.tick(1000);
  assert.equal(r.sent.length, 0);
  await r.command('');
  assert.ok(r.notices[0].text.includes(b.details.id));
  await r.command(`cancel ${b.details.id}`);
  assert.match(r.notices[1].text, /Cancelled/);
  await r.command(`cancel ${b.details.id}`);
  assert.equal(r.notices[2].level, 'error');
  await r.cancel(a.details.id);
  const page = await r.list();
  assert.equal(page.details.total, 1);
  assert.ok(page.content[0].text.includes(c.details.id));
  r.state.idle = true;
  r.state.queued = true;
  r.emit('agent_settled');
  t.mock.timers.tick(2000);
  assert.equal(r.sent.length, 0);
  r.emit('ui_prompt_start');
  r.state.queued = false;
  t.mock.timers.tick(4000);
  assert.equal(r.sent.length, 0);
  r.emit('ui_prompt_end');
  t.mock.timers.tick(1);
  assert.deepEqual(r.sent.map(x => x.message.details.id), [c.details.id]);
});

test('timehook orders overdue messages after suspension and waits for each wake to settle', async t => {
  const r = runtime('rpc');
  const late = await r.schedule('later', '30d');
  const early = await r.schedule('earlier', '1h');
  t.mock.timers.tick(3600000 - 1);
  assert.equal(r.sent.length, 0);
  t.mock.timers.tick(31 * 86400000);
  assert.deepEqual(r.sent.map(x => x.message.details.id), [early.details.id]);
  r.state.idle = true;
  r.emit('agent_settled');
  t.mock.timers.tick(1);
  assert.deepEqual(r.sent.map(x => x.message.details.id), [early.details.id, late.details.id]);
});

test('timehook long timers do not fire at Node timeout overflow', async t => {
  const r = runtime();
  await r.schedule('long delay', '30d');
  t.mock.timers.tick(2147483647);
  assert.equal(r.sent.length, 0);
  t.mock.timers.tick(30 * 86400000 - 2147483647);
  assert.equal(r.sent.length, 1);
});

test('timehook isolates concurrent sessions, shutdown, replacement and tree navigation', async t => {
  const a = runtime(), b = runtime();
  const { details } = await a.schedule('old');
  await assert.rejects(b.cancel(details.id), /Nothing cancelled/);
  await b.schedule('independent');
  a.emit('session_shutdown');
  a.emit('session_shutdown');
  await assert.rejects(a.schedule('stale'), /Nothing scheduled/);
  a.emit('session_start');
  await a.schedule('old branch');
  a.emit('session_tree');
  assert.equal((await a.list()).details.total, 0);
  await a.schedule('new branch');
  a.state.id = 'other';
  t.mock.timers.tick(2000);
  assert.equal(a.sent.length, 0);
  assert.equal(b.sent.length, 1);
  a.emit('session_start');
  assert.equal((await a.list()).details.total, 0);
  await a.schedule('replacement');
  t.mock.timers.tick(1000);
  assert.equal(a.sent.length, 1);
});

test('timehook rejects invalid durations, blank text, aborts and one-shot modes', async t => {
  for (const mode of ['json', 'print']) await assert.rejects(runtime(mode).schedule('no'), /Nothing scheduled/);
  const r = runtime();
  for (const after of ['1', '0m', '-1s', '1.2d', '1ms', '9'.repeat(350) + 's', '100000000d']) {
    await assert.rejects(r.schedule('bad', after), /Invalid after/);
  }
  await assert.rejects(r.schedule('  '), /non-empty/);
  await assert.rejects(r.schedule('aborted', '2s', AbortSignal.abort()), /aborted/);
  const { details } = await r.schedule('good');
  await assert.rejects(r.cancel(details.id, AbortSignal.abort()), /aborted/);
  t.mock.timers.tick(1000);
  assert.equal(r.sent.length, 1);
});

test('timehook reports ambiguous handoff without retry or dropping siblings', async t => {
  const r = runtime();
  let attempts = 0;
  r.pi.sendMessage = () => { attempts++; throw Error('handoff failed'); };
  const first = await r.schedule('first');
  await r.schedule('second', '3s');
  t.mock.timers.tick(1000);
  assert.equal(r.notices[0].level, 'error');
  assert.ok(r.notices[0].text.includes(first.details.id));
  assert.equal((await r.list()).details.total, 1);
  r.emit('agent_settled');
  t.mock.timers.tick(10000);
  assert.equal(attempts, 2);
});

test('timehook_list bounds previews and exposes every pending ID', async () => {
  const r = runtime();
  for (let i = 0; i < 40; i++) await r.schedule('x'.repeat(2000));
  const last = await r.schedule('last');
  const page = await r.list();
  assert.equal(page.details.total, 41);
  assert.match(page.content[0].text, /Next offset: 40/);
  assert.ok(page.content[0].text.length < 50000);
  assert.ok((await r.list(40)).content[0].text.includes(last.details.id));
});
