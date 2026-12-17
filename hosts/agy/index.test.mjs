import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import agy from './index.mjs';

test('agy.rules targets one standalone global rule in the supplied home', () => {
  assert.equal(agy.binary, 'agy');
  for (const HOME of [resolve('first home'), resolve('second')]) {
    const env = { HOME, XDG_CONFIG_HOME: resolve('xdg'), CODEX_HOME: resolve('codex') };
    assert.equal(agy.rules(env), join(HOME, '.gemini', 'config', 'AGENTS.md'));
  }
});

test('agy.rules never falls back to the real home or workspace', () => {
  for (const HOME of [undefined, '', 'relative']) {
    assert.throws(() => agy.rules({ HOME }), /HOME/);
  }
});

test('agy.hint describes one-shot, non-auto-cancelling timers and targeted cancellation', () => {
  assert.doesNotMatch(agy.hint, /[\r\n]|CronExpression|IsDaemon/);
  assert.match(agy.hint, /manage_task\(Action="kill", TaskId=目标回执 ID\)/);
  for (const field of ['schedule', 'DurationSeconds', 'Prompt', 'TimerCondition="never"', '回执', '按 ID 取消', '/tasks']) {
    assert.ok(agy.hint.includes(field), field);
  }
});

test('agy.notes discloses shared scope and unverified scheduling guarantees', () => {
  assert.match(agy.notes, /Antigravity App/);
  assert.match(agy.notes, /stream-json.*同轮继续.*同一 result/);
  assert.match(agy.notes, /高优先级/);
  assert.match(agy.notes, /未验证.*空闲唤醒.*用户队列.*审批.*交互 UI/);
});
