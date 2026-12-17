import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyChanges, editRules, planChanges, prompt } from '../src/install.mjs';
import { inspect } from '../src/cli.mjs';

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'timehook-unit-'));
  const rules = join(temp, 'AGENTS.md'), target = join(temp, 'plugin.mjs');
  t.after(() => {
    for (const path of [rules, target, join(temp, 'fixture')]) rmSync(path, { force: true });
    rmdirSync(temp);
  });
  const env = { HOME: temp, PATH: temp };
  const host = {
    hint: 'Use timehook()', binary: 'fixture', rules: () => rules,
    files: () => [{ source: '../../src/install.mjs', target }],
  };
  const plan = (remove = false) => planChanges('fixture', host, env, remove);
  return { temp, env, rules, target, host, plan };
}

test('prompt follows SPEC, keeps host hint literal and makes no task template mandatory', () => {
  const p = prompt('test $&');
  assert.match(p, /过去自己的想法/);
  assert.match(p, /test \$&/);
  assert(!p.includes('{{host_tool_hint}}'));
});

for (const original of [null, '', '用户内容', 'x\n', '\uFEFF# 标题\r\n\r\n规则\r\n']) {
  test(`rules round trip: ${JSON.stringify(original)}`, () => {
    const first = editRules(original, prompt('first'));
    assert.equal(editRules(first, prompt('first')), first);
    const next = editRules(first, prompt('updated'));
    assert(!next.includes('first'));
    assert.equal((next.match(/<!-- timehook:start -->/g) ?? []).length, 1);
    assert.equal(editRules(next, null), original);
  });
}

test('retain text around an existing block and reject malformed markers', () => {
  const block = prompt('old');
  assert.equal(editRules(`before\n${block}\nafter`, prompt('new')), `before\n${prompt('new')}\nafter`);
  assert.equal(editRules(`before\n${block}\nafter`, null), 'before\n\nafter');
  for (const text of ['<!-- timehook:start -->', block + block, '<!-- timehook:end -->\n<!-- timehook:start -->', block + '<!-- timehook:start']) {
    for (const replacement of [prompt('test'), null]) assert.throws(() => editRules(text, replacement), /标记/);
  }
});

test('plan does not write, install twice, remove twice, preserve file mode and other bytes', t => {
  const { plan, rules, target } = fixture(t);
  writeFileSync(rules, '# keep\n');
  chmodSync(rules, 0o640);
  const actions = plan();
  assert(!existsSync(target));
  assert.equal(readFileSync(rules, 'utf8'), '# keep\n');
  applyChanges(actions);
  assert.match(readFileSync(target, 'utf8'), /^\/\/ timehook:fixture:/);
  assert.equal(statSync(rules).mode & 0o777, 0o640);
  assert.deepEqual(plan().map(x => x.action), ['unchanged', 'unchanged']);
  applyChanges(plan());
  applyChanges(plan(true));
  applyChanges(plan(true));
  assert(!existsSync(target));
  assert.equal(readFileSync(rules, 'utf8'), '# keep\n');
});

test('refuse to take over unrelated or locally modified files, including symlinks', t => {
  const { target, rules, plan } = fixture(t);
  writeFileSync(target, 'existing');
  assert.throws(() => plan(), /不属于/);
  rmSync(target);
  applyChanges(plan());
  writeFileSync(target, readFileSync(target, 'utf8') + 'edited');
  assert.throws(() => plan(true), /修改/);
  rmSync(target);
  symlinkSync(rules, target);
  assert.throws(() => plan(), /符号链接/);
  rmSync(target);
  writeFileSync(rules, Buffer.of(0xff));
  assert.throws(() => plan(), /UTF-8/);
});

test('a conflicting edit between plan and apply rolls back preceding files', t => {
  const { rules, target, plan } = fixture(t);
  const actions = plan();
  writeFileSync(rules, 'concurrent change');
  assert.throws(() => applyChanges(actions), /变化/);
  assert(!existsSync(target));
  assert.equal(readFileSync(rules, 'utf8'), 'concurrent change');
});

test('never restore broader permissions from an obsolete plan', t => {
  const { rules, plan, target } = fixture(t);
  writeFileSync(rules, 'text');
  chmodSync(rules, 0o644);
  const pending = plan();
  chmodSync(rules, 0o600);
  assert.throws(() => applyChanges(pending), /权限/);
  assert.equal(statSync(rules).mode & 0o777, 0o600);
  assert.equal(readFileSync(rules, 'utf8'), 'text');
  assert(!existsSync(target));
});

test('version checks and explicit local verification are independent; uninstall works without CLI', t => {
  const { env, host, temp } = fixture(t);
  const check = (confirmed = false) => inspect('fixture', host, env, 'init', confirmed).report;
  assert.match(check(true).blocked, /未找到/);
  assert(!inspect('fixture', host, env, 'uninstall').report.blocked);
  writeFileSync(join(temp, host.binary), '#!/bin/sh\necho fixture 1.2.3\n', { mode: 0o700 });
  assert.match(check().blocked, /尚未验证/);
  assert.equal(check(true).version, '1.2.3');
  assert(!check(true).blocked);
  host.check = () => 'disabled';
  assert.equal(check(true).blocked, 'disabled');
});
