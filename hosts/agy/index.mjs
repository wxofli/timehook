import { isAbsolute, join } from 'node:path';

export default {
  binary: 'agy',
  rules({ HOME }) {
    if (!HOME || !isAbsolute(HOME)) throw new Error('agy 需要绝对路径 HOME');
    // 全局规则累加；避开 Gemini CLI 默认的 ~/.gemini/GEMINI.md。
    return join(HOME, '.gemini', 'config', 'AGENTS.md');
  },
  hint: '仅在原生 schedule 可用时，用 DurationSeconds（秒）、Prompt（给自己的消息）、TimerCondition="never" 发送一次性消息；以回执为准，用任务管理器查看，按 ID 取消指定计时器用 manage_task(Action="kill", TaskId=目标回执 ID)（CLI：/tasks）。',
  notes: '全局规则与 Antigravity App 共享。agy 1.5.32 的 stream-json 实测可同轮继续、按 ID 取消，到期高优先级通知触发同会话模型回复，但仍在同一 result 内。未验证本轮结束后空闲唤醒、用户队列与审批优先、交互 UI；不默认注入。卸载不取消已有预约，可在 /tasks 选中目标按 k 取消。',
};
