import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';

const start = '<!-- timehook:start -->';
const end = '<!-- timehook:end -->';
const spec = readFileSync(new URL('../SPEC.md', import.meta.url), 'utf8');
const template = spec.slice(spec.indexOf(start), spec.indexOf(end) + end.length);
if (!template.startsWith(start) || !template.includes('{{host_tool_hint}}')) {
  throw new Error('SPEC.md 缺少常驻指令模板');
}

const owner = id => `<!-- timehook-owner:${id} -->`;

export function prompt(hint, id) {
  return template.replace(start, id ? `${start}\n${owner(id)}` : start)
    .replace('{{host_tool_hint}}', () => hint);
}

// Prepend to avoid changing a user's final newline, including in BOM/CRLF files.
// One newline after the block denotes a new file; two separate an existing file.
export function editRules(original, block, id) {
  const text = original ?? '';
  const markers = text.match(/<!--\s*timehook:[^\r\n]*?-->/gi) ?? [];
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = block?.replaceAll('\n', eol);
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  if (!markers.length && !/<!--\s*timehook:/i.test(text)) {
    if (!body) return original;
    return bom + body + eol + (original === null ? '' : eol + text.slice(bom.length));
  }
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (markers.length !== 2 || a < 0 || b < a || (text.match(/<!--\s*timehook:/gi) ?? []).length !== 2) {
    throw new Error('TimeHook 标记重复、残缺或顺序错误，未写入');
  }
  if (id && text.slice(a, b).split(/\r?\n/, 2)[1] !== owner(id)) {
    throw new Error('规则块属于另一宿主或归属不明，请手动检查');
  }
  const before = text.slice(0, a);
  const after = text.slice(b + end.length);
  if (body) return before + body + after;
  if (before === '' && after === eol) return null;
  if (before === bom && after.startsWith(eol + eol)) return before + after.slice(2 * eol.length);
  return before + after;
}

const hash = data => createHash('sha256').update(data).digest('hex');

// Only replace files that were installed intact by this host's adapter.
function adapter(id, original, source) {
  const wrap = body => '// timehook:' + id + ':' + hash(body) + '\n' + body;
  if (original !== null && original !== wrap(original.slice(original.indexOf('\n') + 1))) {
    throw new Error('适配器文件已被修改或不属于 TimeHook');
  }
  return source === null ? null : wrap(source);
}

function snapshot(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return { text: null, mode: 0o600 };
  if (!info.isFile()) throw new Error('不覆盖符号链接或非普通文件');
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new Error('文件不是有效的 UTF-8 文本');
  return { text, mode: info.mode & 0o777 };
}

export function planChanges(id, host, env, remove = false) {
  const seen = new Set();
  function plan(path, change) {
    try {
      if (!isAbsolute(path) || seen.has(path)) throw new Error('必须使用唯一的绝对路径');
      seen.add(path);
      const { text: before, mode } = snapshot(path);
      const after = change(before);
      const action = before === after ? 'unchanged' : after === null ? 'delete' : before === null ? 'create' : 'update';
      return { path, action, before, after, mode };
    } catch (error) {
      throw new Error(path + ': ' + error.message, { cause: error });
    }
  }
  const files = (host.files?.(env) ?? []).map(({ source, target }) =>
    plan(target, old => adapter(id, old, remove ? null :
      readFileSync(new URL('../hosts/' + id + '/' + source, import.meta.url), 'utf8'))));
  const active = host.rules(env);
  // An override can appear after installation. Find the owned block before
  // selecting a destination, so uninstall can't silently strand a lower one.
  const owned = new Map();
  for (const path of host.ruleCandidates?.(env) ?? []) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile() && readFileSync(path, 'utf8').includes(owner(id))) {
      const key = `${info.dev}:${info.ino}`;
      if (!owned.has(key) || path === active) owned.set(key, path);
    }
  }
  if (owned.size > 1) throw new Error('多个规则文件含同一宿主标记，请手动检查');
  const [previous] = owned.values();
  if (previous && previous !== active && !remove) {
    throw new Error('原规则已被更高优先级文件遮蔽，请先卸载再重装：' + previous);
  }
  files.push(plan(previous ?? active, old => editRules(old, remove ? null : prompt(host.hint, id), id)));
  return remove ? files.reverse() : files;
}

function replace({ path, mode, before, after }) {
  const current = snapshot(path);
  if (current.text !== before || (before !== null && current.mode !== mode)) {
    throw new Error('文件或权限在预览后发生变化: ' + path);
  }
  if (after === null) return unlinkSync(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.timehook-' + randomUUID();
  writeFileSync(tmp, after, { flag: 'wx', mode: 0o600 });
  try {
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

// Preflight all paths first. Roll back this invocation only, never overwrite a later edit.
export function applyChanges(changes) {
  const done = [];
  try {
    for (const change of changes) {
      if (change.before === change.after) continue;
      replace(change);
      done.push(change);
    }
  } catch (error) {
    const errors = [error];
    for (const f of done.reverse()) {
      try { replace({ ...f, before: f.after, after: f.before }); }
      catch (failure) { errors.push(failure); }
    }
    throw new AggregateError(errors, errors.map(e => e.message).join('; '));
  }
}
