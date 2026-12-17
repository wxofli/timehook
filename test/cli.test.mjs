import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const bin = fileURLToPath(new URL('../bin/timehook.mjs', import.meta.url));
const targets = {
  pi: ['pi', '.pi/agent/AGENTS.md'],
  cc: ['claude', '.claude/CLAUDE.md'],
  agy: ['agy', '.gemini/config/AGENTS.md'],
  codex: ['codex', '.codex/AGENTS.md'],
  opencode: ['opencode', '.config/opencode/AGENTS.md'],
};

// Use only these fixtures and a local stub --version command, never the user's CLI or HOME.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'timehook cli '));
  const executables = [];
  const env = { PATH: root, HOME: root };
  const dirs = new Set();
  const paths = new Set();
  function track(path) {
    assert(path.startsWith(root + '/'));
    paths.add(path);
    for (let dir = dirname(path); dir !== root; dir = dirname(dir)) dirs.add(dir);
  }
  function addBinary(name, version = '99.99.99') {
    const file = join(root, name);
    executables.push(file);
    writeFileSync(file, `#!/bin/sh\n[ "$1" = --version ] || exit 5\necho ${name} ${version}\n`, { mode: 0o700 });
  }
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [bin, ...args, '--json'], { env, encoding: 'utf8', cwd: root });
    assert.equal(result.status, status, result.stdout + result.stderr);
    const response = JSON.parse(result.stdout);
    for (const host of response.hosts) for (const file of host.files ?? []) track(file.path);
    return response;
  }
  t.after(() => {
    for (const path of [...paths, ...executables]) if (existsSync(path)) unlinkSync(path);
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) if (existsSync(dir)) rmdirSync(dir);
    rmdirSync(root);
  });
  return { root, env, run, addBinary, track };
}

for (const [id, [binary, relative]] of Object.entries(targets)) {
  test(`CLI ${id}: dry run, opt-in, re-install, uninstall without host`, t => {
    const { run, root, addBinary } = fixture(t);
    addBinary(binary);
    const rules = join(root, relative);
    const preview = run(1, 'init', id, '--yes');
    assert.match(preview.hosts[0].blocked, /尚未验证/);
    assert(!preview.applied);
    assert(!run(0, 'init', id, '--verified').applied);
    assert.deepEqual(readdirSync(root), [binary]);
    const install = run(0, 'init', id, '--yes', '--verified');
    assert(install.applied);
    const text = readFileSync(rules, 'utf8');
    assert(text.includes('给未来的自己发消息'));
    assert(!text.includes('{{host_tool_hint}}'));
    assert(text.includes(install.hosts[0].instructions));
    assert(run(0, 'init', id, '--yes', '--verified').hosts[0].files.every(f => f.action === 'unchanged'));
    assert.equal(readFileSync(rules, 'utf8'), text);
    unlinkSync(join(root, binary));
    const receipt = run(0, 'uninstall', id, '--yes');
    assert(receipt.applied);
    for (const file of install.hosts[0].files) assert(!existsSync(file.path));
  });
}

test('a relative config override never writes into the project', t => {
  const { env, run, root } = fixture(t);
  Object.assign(env, { CODEX_HOME: '.', PI_CODING_AGENT_DIR: '.', OPENCODE_CONFIG_DIR: '.' });
  const result = run(1, 'uninstall', 'codex', 'pi', 'opencode', '--yes');
  assert(result.hosts.every(h => h.blocked?.includes('绝对路径')));
  assert.deepEqual(readdirSync(root), []);
});

test('tested Pi version installs only after explicit consent', t => {
  const { run, addBinary, root } = fixture(t);
  addBinary('pi', '1.10.0');
  const preview = run(0, 'init', 'pi');
  assert(preview.hosts[0].tested && !preview.applied);
  assert.deepEqual(readdirSync(root), ['pi']);
  assert(run(0, 'init', 'pi', '--yes').applied);
  assert.equal(run(0, 'doctor', 'pi').hosts[0].installation, 'current');
  run(0, 'uninstall', 'pi', '--yes');
});

test('different hosts cannot replace or uninstall a shared rules block', t => {
  const { env, run, root, addBinary } = fixture(t);
  env.CODEX_HOME = env.PI_CODING_AGENT_DIR = root;
  addBinary('pi');
  addBinary('codex');
  run(0, 'init', 'codex', '--yes', '--verified');
  const orig = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  for (const args of [['init', '--verified'], ['uninstall']]) {
    const result = run(1, ...args, 'pi', '--yes');
    assert.match(result.hosts[0].blocked, /归属/);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), orig);
    assert(!existsSync(join(root, 'extensions')));
  }
  run(0, 'uninstall', 'codex', '--yes');
});

for (const id of ['pi', 'codex']) {
  test(id + ': uninstall finds its own block after rule priority changes', t => {
    const { env, root, run, track, addBinary } = fixture(t);
    env.CODEX_HOME = env.PI_CODING_AGENT_DIR = root;
    addBinary(id);
    run(0, 'init', id, '--yes', '--verified');
    const override = join(root, 'AGENTS.override.md');
    track(override);
    writeFileSync(override, 'local override');
    const result = run(1, 'init', id, '--yes', '--verified');
    assert.match(result.hosts[0].blocked, /遮蔽/);
    run(0, 'uninstall', id, '--yes');
    assert(!existsSync(join(root, 'AGENTS.md')));
    assert.equal(readFileSync(override, 'utf8'), 'local override');
  });
}

test('an unsupported second target prevents a partial installation', t => {
  const { addBinary, run, root } = fixture(t);
  addBinary('claude');
  assert(!run(1, 'init', 'claude', 'pi', '--verified', '--yes').applied);
  assert.deepEqual(readdirSync(root), ['claude']);
});

test('skip disabled cron even with explicit attestation', t => {
  const { addBinary, run, env, root } = fixture(t);
  addBinary('claude');
  env.CLAUDE_CODE_DISABLE_CRON = '1';
  assert(!run(1, 'init', 'cc', '--verified', '--yes').applied);
  assert.deepEqual(readdirSync(root), ['claude']);
});

test('Codex active rule override: only edit the file that is loaded; never echo existing content', t => {
  const { addBinary, run, env, root, track } = fixture(t);
  addBinary('codex');
  env.CODEX_HOME = join(root, 'override');
  mkdirSync(env.CODEX_HOME);
  const file = join(env.CODEX_HOME, 'AGENTS.override.md');
  track(file);
  writeFileSync(file, 'private fixture\n');
  const install = run(0, 'init', 'codex', '--verified', '--yes');
  assert(!JSON.stringify(install).includes('private fixture'));
  assert(readFileSync(file, 'utf8').includes('timehook:start'));
  assert(!existsSync(join(env.CODEX_HOME, 'AGENTS.md')));
  run(0, 'uninstall', 'codex', '--yes');
  assert.equal(readFileSync(file, 'utf8'), 'private fixture\n');
});
