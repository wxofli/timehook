import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import cc from './index.mjs';

const HOME = resolve('test home');
const CLAUDE_CONFIG_DIR = resolve('separate config');

test('rules selects the user CLAUDE.md, with the config directory taking precedence', () => {
  assert.equal(cc.binary, 'claude');
  assert.equal(cc.rules({ HOME }), join(HOME, '.claude', 'CLAUDE.md'));
  assert.equal(cc.rules({ HOME, CLAUDE_CONFIG_DIR }), join(CLAUDE_CONFIG_DIR, 'CLAUDE.md'));
  assert.equal(cc.rules({ CLAUDE_CONFIG_DIR }), join(CLAUDE_CONFIG_DIR, 'CLAUDE.md'));
});

test('rules never falls back to a project path or the process home', () => {
  for (const env of [{}, { HOME: '.' }, { HOME, CLAUDE_CONFIG_DIR: '~/custom' }]) {
    assert.throws(() => cc.rules(env), /绝对路径/);
  }
});

test('check requires the stable release with the repeated-hour and next-run fixes', () => {
  for (const version of [null, 'unknown', '2.1.299-rc.1', '1.9.999', '2.0.999', '2.1.298']) {
    assert.match(cc.check({}, version), /2\.1\.299/);
  }
  for (const version of ['2.1.299', '2.1.351', '2.1.1000', '2.2.0', '3.0.0']) {
    assert.equal(cc.check({}, version), null);
  }
});

test('check distinguishes disabled cron, missing rules and bare mode from auto memory', () => {
  for (const flag of ['CLAUDE_CODE_DISABLE_CRON', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'CLAUDE_CODE_SIMPLE']) {
    for (const value of ['1', 'True', 'yes', 'ON']) {
      assert.match(cc.check({ [flag]: value }, '2.1.351'), new RegExp(flag));
    }
    for (const value of ['', '0', 'false', 'no', 'off']) {
      assert.equal(cc.check({ [flag]: value }, '2.1.351'), null);
    }
  }
  assert.equal(cc.check({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }, '2.1.351'), null);
});

test('hint explicitly overrides recurring default, identifies self and cancels by ID', () => {
  assert.doesNotMatch(cc.hint, /[\r\n]|durable:\s*true/);
  assert.match(cc.hint, /CronCreate\(\{cron: .*prompt: "TimeHook .*recurring: false/);
  assert.match(cc.hint, /CronList.*CronDelete\(\{id:/);
  assert.match(cc.hint, /提前最多 90 秒/);
  assert.match(cc.notes, /恢复未到期预约/);
});
