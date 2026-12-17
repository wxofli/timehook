import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

function agentDir(env) {
  const dir = env.PI_CODING_AGENT_DIR || '~/.pi/agent';
  const path = dir === '~' || dir.startsWith('~/') ? join(env.HOME, dir.slice(2)) : dir;
  if (!isAbsolute(path)) throw new Error('PI_CODING_AGENT_DIR 需要绝对路径');
  return path;
}

function ruleCandidates(env) {
  const dir = agentDir(env);
  return ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']
    .map(name => join(dir, name));
}

export default {
  binary: 'pi', ruleCandidates,
  rules(env) {
    // Pi loads only the first context file in each directory.
    const paths = ruleCandidates(env);
    return paths.find(path => existsSync(path)) ?? paths[1];
  },
  files(env) {
    return [{ source: 'timehook.mjs', target: join(agentDir(env), 'extensions', 'timehook.js') }];
  },
  hint: '在 Pi 活跃交互会话中，若工具可用，用 `timehook({after:"5m", message:"…"})` 发送（正整数 s/m/h/d），`timehook_list({})` 查看，`timehook_cancel({id:"回执ID"})` 取消。退出、重载或切换会话/分支会清空预约。',
  notes: '面向 Pi 1.10.0 TUI；RPC 需客户端显示 custom 消息。print/JSON 不接受预约。仅内存计时，退出、/reload、切换会话或 /tree 导航即清空；休眠和繁忙可能延迟。/timehook 查看，/timehook cancel ID 取消。Pi 将 custom 内容按 user 角色传给模型，正文标明自发、非用户授权。禁用扩展或工具时不能预约。',
};
