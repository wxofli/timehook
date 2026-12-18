import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { applyChanges, planChanges, prompt } from './install.mjs';

const ids = ['codex', 'pi', 'cc', 'opencode', 'agy'];
// Only listed versions have passed the same-session live check in this project.
// An operator may instead attest their own successful local wake-up test.
const validated = { pi: '1.10.0', cc: '2.1.351', codex: '0.174.0', opencode: '1.19.6' };

const usage = `TimeHook · 给未来的自己发消息
  timehook doctor [hosts...] [--json]         检查客户端、规则和已安装文件
  timehook init [hosts...] [--yes]            预览；指定宿主和 --yes 后写入
  timehook uninstall [hosts...] [--yes]       预览或移除；不取消已排期消息
  timehook codex                              独立行式客户端（非官方 TUI）
  timehook codex --tui                        启动官方 TUI + 私有桥（实验性，0.177.3）

宿主：codex、pi、cc (claude)、opencode、agy。
未验证的版本不默认启用。仅当本机已验证原会话唤醒时，使用 init <host> --verified --yes。
静态检查不会调用模型；请在新会话中确认规则和工具已加载。`;

function detect(host, env) {
  const proc = spawnSync(host.binary, ['--version'], {
    encoding: 'utf8', env, timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'], shell: false,
  });
  if (proc.error?.code === 'ENOENT') return { version: null, blocked: '未找到 ' + host.binary };
  if (proc.error || proc.status !== 0) return { version: null, blocked: '无法读取 ' + host.binary + ' 版本' };
  const version = (proc.stdout + proc.stderr).match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0] ?? null;
  return { version, blocked: host.check?.(env, version) || (!version ? '无法识别版本' : null) };
}

export function inspect(id, host, env, command, attested = false) {
  const remove = command === 'uninstall';
  const info = remove ? {} : detect(host, env);
  const tested = !!info.version && validated[id] === info.version;
  let blocked = info.blocked;
  if (command === 'init' && !blocked && !tested && !attested) {
    blocked = '此版本尚未验证原会话唤醒；请先实测，再用 --verified 确认';
  }
  const changes = planChanges(id, host, env, remove);
  const files = changes.map(({ path, action }) => ({ path, action }));
  const report = { host: id, ...info, tested, blocked, files, notes: host.notes };
  if (!remove) {
    report.installation = files.every(f => f.action === 'unchanged') ? 'current' :
      files.every(f => f.action === 'create') ? 'absent' : 'changes-needed';
  }
  if (command === 'init') report.instructions = prompt(host.hint, id);
  return { report, changes };
}

function print(report) {
  console.log(`\n[${report.host}] ${report.version ?? ''} ${report.tested ? '· 有实测记录' : ''}`);
  if (report.installation) console.log('  安装状态：' + report.installation);
  if (report.notes) console.log('  ' + report.notes);
  if (report.blocked) console.log('  阻塞：' + report.blocked);
  for (const file of report.files ?? []) console.log('  ' + file.action + '  ' + file.path);
  if (report.instructions) console.log(report.instructions);
}

export async function main(args) {
  const load = async id => (await import('../hosts/' + id + '/index.mjs')).default;
  if (args[0] === 'codex') return (await load('codex')).launch(args.slice(1));
  const { values, positionals: [command, ...names] } = parseArgs({
    args, allowPositionals: true, options: {
      help: { type: 'boolean', short: 'h' }, yes: { type: 'boolean', short: 'y' },
      verified: { type: 'boolean' }, json: { type: 'boolean' },
    },
  });
  if (values.help || !command) { console.log(usage); return 0; }
  if (!['doctor', 'init', 'uninstall'].includes(command)) throw new Error('未知命令：' + command);
  if (values.yes && (command === 'doctor' || !names.length)) throw new Error('--yes 需指定 init/uninstall 和宿主名');
  if (values.verified && (command !== 'init' || !names.length)) throw new Error('--verified 仅适用于 init <host>');
  const selected = new Set(names.length ? names.map(n => n === 'claude' ? 'cc' : n) : ids);
  for (const id of selected) if (!ids.includes(id)) throw new Error('未知宿主：' + id);

  const env = { ...process.env, HOME: process.env.HOME || homedir() };
  const reports = [], changes = [];
  for (const id of selected) {
    try {
      const plan = inspect(id, await load(id), env, command, values.verified);
      reports.push(plan.report);
      changes.push(...plan.changes);
    } catch (error) {
      reports.push({ host: id, blocked: error.message });
    }
  }
  if (!values.json) reports.forEach(print);
  const blocked = reports.some(r => r.blocked);
  const apply = values.yes && !blocked;
  if (apply) {
    if (new Set(changes.map(f => f.path)).size !== changes.length) throw new Error('不同宿主使用了相同目标路径，请分别检查');
    applyChanges(changes);
  }
  if (values.json) console.log(JSON.stringify({ applied: !!apply, hosts: reports }));
  else if (command !== 'doctor') {
    if (apply) console.log(command === 'init' ? '安装完成。请在新会话中验证。' : '已移除。宿主已有预约请另行取消。');
    else console.log(values.yes ? '存在阻塞项，未写入任何文件。' : '仅预览。确认后指定宿主并添加 --yes。');
  }
  return blocked && (values.yes || names.length) ? 1 : 0;
}
