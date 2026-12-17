import { isAbsolute, join } from 'node:path';

function rules(env) {
  const dir = env.CLAUDE_CONFIG_DIR || (env.HOME && join(env.HOME, '.claude'));
  if (!dir || !isAbsolute(dir)) throw new Error('Claude Code 需要绝对路径 CLAUDE_CONFIG_DIR 或 HOME');
  return join(dir, 'CLAUDE.md');
}

function check(env, version) {
  for (const flag of ['CLAUDE_CODE_DISABLE_CRON', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'CLAUDE_CODE_SIMPLE']) {
    if (/^(1|true|yes|on)$/i.test(env[flag])) return `${flag} 阻止加载常驻规则或使用原生 Cron 工具`;
  }
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return '无法确认 Claude Code 正式版本（需 ≥ 2.1.299）';
  const [, major, minor, patch] = match.map(Number);
  if (major < 2 || (major === 2 && (minor < 1 || (minor === 1 && patch < 299)))) {
    return '需 Claude Code ≥ 2.1.299（修复夏令时回拨重复触发并显示实际下次运行时间）';
  }
  return null;
}

export default {
  binary: 'claude',
  rules,
  check,
  hint: '用 CronCreate({cron: "分 时 日 月 *", prompt: "TimeHook · 过去的自己：…", recurring: false}) 在本地时间发一次性会话消息，不启用持久化。整点、半点可能提前最多 90 秒，有严格下限时向后避开。按回执确认 ID 和实际时间，CronList 查看，CronDelete({id: "目标 ID"}) 取消；工具不可用或结果不明时如实说明，不盲目重发。',
  notes: '仅限启用原生 Cron 的交互会话；静态版本门槛不保证运行时权限或工具可用。每会话最多 50 项，本地时间分钟精度，整点和半点可能提前最多 90 秒；低优先级等待空闲。退出后不运行，恢复会话时可能恢复未到期预约。移除规则不会取消预约，请用 CronList 查看、CronDelete 按 ID 取消。',
};
