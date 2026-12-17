# Codex：专属交互会话

`timehook codex` 不接受参数。它在当前工作目录新建**一个**临时 Thread 和一个行式终端客户端。之后所有轮次共用同一条 `codex app-server --stdio` 连接；不监听控制端口，不向普通 `codex`、已打开的 TUI 或历史会话投递。不依赖常驻服务。退出、断线或 RPC 失败即清空内存预约；状态不明不重试。只装用户规则不会让普通 TUI 获得工具。

- 逐行输入。已提交的用户消息排队，优先于到期消息；尚未回车的草稿不算排队。每个轮次从发出请求到收到对应线程、轮次的 `turn/completed` 都占用槽位；非 idle 状态也阻止派发。
- `timehook({after:"5m",message:"…"})` 的 `after` 是正整数加 `s/m/h/d`，按本机时钟计，繁忙、睡眠或系统时间改变可能影响送达。回执含 ID 和 ISO 到期时间。`timehook_list({})` 或 `/list` 查看；`timehook_cancel({id:"th-1"})` 或 `/cancel th-1` 单独撤销。改期先确认取消再创建。
- `/stop` 请求中断当前轮、暂停自动投递，不删除其他预约，也不清空已提交的用户消息。中断或失败后先 `/list`，按 ID 取消不再需要的消息，再 `/resume` 恢复投递。`/exit` 或 EOF 结束整个会话。
- 使用已有 Codex 配置及认证，请只在可信环境启动。要求只读且无网络访问的命令沙箱；客户端不批准审批请求，不实现完整 TUI。沙箱并不限制模型提供方、已配置的外部工具或 Hook。模型提供方须支持独立 `function_call_output`，版本/提供方不兼容时不改用用户输入。

## 为什么不直接连接 --remote

依据 [App Server 文档](https://developers.openai.com/codex/app-server) 和 0.174.0 的 `codex --help`、`codex app-server generate-ts --experimental --out <空目录>`：`--remote` 可以连接共享服务，但 `ThreadQueueAddParams` 只接受 `UserInput[]`，不能安全排入自发工具输出；`TurnStartParams` 虽有 `toolOutput`，却没有“空闲且用户队列为空才启动”的原子条件，还明确提及请求可 steer 活跃轮。查询 `thread/queue/list` 再请求仍可能与另一客户端竞争。`dynamicTools` 也属于 `thread/start` 参数。故采用单客户端独占临时 Thread，不声称已验证官方 TUI 的显示或多端安全。

## 复验与证据

- `node --test hosts/codex/*.test.mjs`：纯离线，模拟时钟和协议，包括取消、线程隔离、忙闲、错误和中断。
- 实机验证须由受管入口提供 `TIMEHOOK_TEST_BASE_URL`（含 `/v1`）、`TIMEHOOK_TEST_API_KEY`、`TIMEHOOK_TEST_MODEL`，运行 `node hosts/codex/verify.mjs`。入口应限制真实请求额度。脚本启用一次性 HOME、CODEX_HOME 和空工作目录，认证只经环境变量传递。它驱动同一行式客户端的 stdin/stdout；用户只发起测试和一条优先消息，**不发送唤醒输入**。
- 0.174.0 + 受管 Responses 实测：5 次 HTTP 200，`receipt → list → SENT → completed → PRIORITY → completed → toolOutput → AWAKE-<唯一标识> → completed`。客户端仅把来自同一 Thread、匹配轮次及输出的 `item/completed.functionCallOutput` 显示为 `TimeHook · past self`，投递请求使用 `input: []`。此为指定工具调用测试，不是主动性对照。之后加严了非 idle 门控，用模拟提供方复验。
- 0.174.0 + 本地模拟 Responses：确认 `AGENTS.override.md` 优先于同目录 `AGENTS.md`；独立输出在发往模型的历史中为 `function_call_output`。在伪终端中可见回执、自发消息和后续回复。另一次在回执后保持模型响应未结束，输入 `/stop`，实收 `interrupted`，过期后 `/list` 仍显示暂停，`/cancel th-1` 后 `/resume` 列表为空。可在临时环境中请模型发送后继续工作，再按以上命令手动复核。测试机提示 Linux bubblewrap 缺少 user namespace；未验证真实命令执行、审批操作或休眠恢复。
