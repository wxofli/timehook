import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pi from './index.mjs';

test('Pi rules follow agent directory and context file precedence', t => {
  const profile = mkdtempSync(join(tmpdir(), 'timehook-pi-'));
  const files = [];
  t.after(() => {
    for (const file of files) unlinkSync(file);
    rmdirSync(profile);
  });
  assert.equal(pi.rules({ HOME: profile }), join(profile, '.pi/agent/AGENTS.md'));
  assert.deepEqual(pi.files({ HOME: profile, PI_CODING_AGENT_DIR: '~/custom' }),
    [{ source: 'timehook.mjs', target: join(profile, 'custom/extensions/timehook.js') }]);
  for (const name of ['CLAUDE.MD', 'CLAUDE.md', 'AGENTS.MD', 'AGENTS.md', 'AGENTS.override.md']) {
    const file = join(profile, name);
    if (!existsSync(file)) {
      writeFileSync(file, 'existing', { flag: 'wx' });
      files.push(file);
    }
    const alias = file.replace(/\.MD$/, '.md');
    assert.equal(pi.rules({ PI_CODING_AGENT_DIR: profile }), existsSync(alias) ? alias : file);
  }
});
