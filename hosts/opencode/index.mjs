import { isAbsolute, join } from 'node:path'

function config(env) {
  const dir = env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME, '.config'), 'opencode')
  if (!isAbsolute(dir)) throw new Error('OpenCode 配置目录需要绝对路径')
  return dir
}

export default {
  binary: 'opencode',
  rules: env => join(config(env), 'AGENTS.md'),
  files: env => [{ source: 'plugin.mjs', target: join(config(env), 'plugins', 'timehook.js') }],
  hint: '用 timehook({after:"5m",message:"…"}) 预约（正整数 s/m/h/d），timehook_list({}) 查看，timehook_cancel({id:"回执ID"}) 取消。收到 TimeHook 时在回复中注明来源。',
  notes: '实验性：OpenCode 1.19.6 活跃服务实例内计时，退出或重载即失效；切换窗口不撤销。synthetic 文本在 TUI 隐藏，来源靠临时 toast（可能跨窗口）和回复。仅检查服务端已接收的输入，空闲检查与提交非原子。--pure 禁用插件。新增 AGENTS.md 可能遮蔽 ~/.claude/CLAUDE.md 回退。',
}
