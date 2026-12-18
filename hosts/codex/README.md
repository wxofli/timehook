# Codex：两个显式入口

`init codex` 只写常驻规则，不注册工具。以下入口均无需 `init` 就能提供工具。不要把 0.174.0 行式客户端的真实模型记录当作 0.177.3 官方 TUI 的证明。

## 官方 TUI 实验桥（仅 0.177.3）

在支持 Unix socket 的交互终端，从源码运行：

```sh
node bin/timehook.mjs codex --tui
```

这是官方 `codex --remote unix://…` 界面，不是行式模拟器。仅支持这次启动的首个新会话；不接管普通 `codex`、共享 daemon、历史窗口或其他终端。不接受透传参数。使用 Codex 自身的配置、认证和权限，**不强制行式客户端的只读模式**。仅在可信配置和工作区使用。审批请求交还 TUI，不代批。唤醒可能消耗模型额度，提供方须支持独立 `function_call_output`。

- 在 TUI 中请 Agent 调用 `timehook({after:"5m",message:"…"})`，取得 ID 和到期时间后照常工作。`after` 是正整数加 `s/m/h/d`。请 Agent 用 `timehook_list({})` 查看、`timehook_cancel({id:"th-1"})` 按回执取消；以实际工具回执为准。这里没有行式客户端的 `/list`、`/cancel` 命令。
- 到期在同一线程启动新轮。TUI 默认不展示独立工具输出正文；匹配 `item/completed` 后，桥向 TUI 的 **F2 警告列表**写入来源和回执（左右键切换）。这是来源提示，不是唤醒机制，也不证明模型已回复。工具输出注明过去的自己、非用户授权。
- 只在内存计时，退出、断连、切换线程、恢复或分叉时丢弃预约；不要在同一窗口切换任务后继续依赖这些工具。用户中断、失败或投递不明时清空待投递消息，不自动重试。**这不删除 Codex 自身的会话历史**，重开历史不恢复计时。已提交的轮次用宿主中断。
- 桥只接受一个本地连接，通过独占 `codex app-server --stdio` 转发 RPC，保留 TUI 原有 `dynamicTools`、沙箱和审批设置。只为首次非临时 `thread/start` 追加工具，不给临时标题线程注册。到期要求对应 `turn/completed` 正常、线程明确 `idle`、无在途提交和审批，再查 `thread/queue/list`，期间有新活动则放弃旧检查。通过 `turn/start` 的 `input: []` 和 `toolOutput` 投递，不伪造用户输入。
- **不是严格原子队列**：TUI 的 Tab 消息可能暂存本地；桥为其留出 300 ms 再检查，无法保证最后瞬间的输入、其他宿主内部活动或未发出的草稿优先。仅实测下述顺序。不支持多端竞争，不保证休眠后时效。无可用的队列检查或投递失败时不降级到 `codex queue`。

### TUI 复验（源码）

`python3 -I hosts/codex/verify-tui.py`：使用一次性 HOME、CODEX_HOME、工作区，真实官方 TUI、伪终端、本地回环 Responses 脚本，无真实凭据。只测试定时工具；遇到登录、信任或审批要求请停止，不应代为确认。脚本提交用户测试消息，不为唤醒输入文字；检查发给模拟模型的同线程不同轮次、工具输出内容和终端回复。macOS arm64、Node 24.15.0、Codex 0.177.3 实测：两条预约 → 同轮列出 → 下一轮取消 `th-1` → 无输入自动唤醒 `th-2` → 列表为空；第三条忙时到期，`BUSYDONE → HUMANFIRST → BUSYWAKE`，F2 可查回执。未验证真实模型、真实审批、其他版本或并发极限。`init` 的已验证版本名单未因此放宽。

## 独立行式客户端

`timehook codex` 不接受参数。它在当前工作目录新建**一个**临时 Thread 和一个行式终端客户端。之后所有轮次共用同一条 `codex app-server --stdio` 连接；不监听控制端口，不向普通 `codex`、已打开的 TUI 或历史会话投递。不依赖常驻服务。退出、断线或 RPC 失败即清空内存预约；状态不明不重试。只装用户规则不会让普通 TUI 获得工具。

- 逐行输入。已提交的用户消息排队，优先于到期消息；尚未回车的草稿不算排队。每个轮次从发出请求到收到对应线程、轮次的 `turn/completed` 都占用槽位；非 idle 状态也阻止派发。
- `timehook({after:"5m",message:"…"})` 的 `after` 是正整数加 `s/m/h/d`，按本机时钟计，繁忙、睡眠或系统时间改变可能影响送达。回执含 ID 和 ISO 到期时间。`timehook_list({})` 或 `/list` 查看；`timehook_cancel({id:"th-1"})` 或 `/cancel th-1` 单独撤销。改期先确认取消再创建。
- `/stop` 请求中断当前轮、暂停自动投递，不删除其他预约，也不清空已提交的用户消息。中断或失败后先 `/list`，按 ID 取消不再需要的消息，再 `/resume` 恢复投递。`/exit` 或 EOF 结束整个会话。
- 使用已有 Codex 配置及认证，请只在可信环境启动。要求只读且无网络访问的命令沙箱；客户端不批准审批请求，不实现完整 TUI。沙箱并不限制模型提供方、已配置的外部工具或 Hook。模型提供方须支持独立 `function_call_output`，版本/提供方不兼容时不改用用户输入。

## 为什么不直接连接共享 --remote

依据 [App Server 文档](https://developers.openai.com/codex/app-server) 和 0.174.0 的 `codex --help`、`codex app-server generate-ts --experimental --out <空目录>`：`--remote` 可以连接共享服务，但 `ThreadQueueAddParams` 只接受 `UserInput[]`，不能安全排入自发工具输出；`TurnStartParams` 虽有 `toolOutput`，却没有“空闲且用户队列为空才启动”的原子条件，还明确提及请求可 steer 活跃轮。查询 `thread/queue/list` 再请求仍可能与另一客户端竞争。`dynamicTools` 也属于 `thread/start` 参数。故两个入口都使用独占连接，不接管现有窗口。0.177.3 通过同样的官方命令生成的 `ThreadQueueAddParams` 仍要求用户输入；`codex queue` 探针在原 TUI 显示为用户消息，忙时曾与 Tab 输入进入同一轮，不适合作为自发工具输出。

## 离线测试与独立行式客户端证据

- `node --test hosts/codex/*.test.mjs`：纯离线，模拟时钟和协议，包括取消、线程隔离、忙闲、错误和中断。
- 实机验证须由受管入口提供 `TIMEHOOK_TEST_BASE_URL`（含 `/v1`）、`TIMEHOOK_TEST_API_KEY`、`TIMEHOOK_TEST_MODEL`，运行 `node hosts/codex/verify.mjs`。入口应限制真实请求额度。脚本启用一次性 HOME、CODEX_HOME 和空工作目录，认证只经环境变量传递。它驱动同一行式客户端的 stdin/stdout；用户只发起测试和一条优先消息，**不发送唤醒输入**。
- 0.174.0 + 受管 Responses 实测：5 次 HTTP 200，`receipt → list → SENT → completed → PRIORITY → completed → toolOutput → AWAKE-<唯一标识> → completed`。客户端仅把来自同一 Thread、匹配轮次及输出的 `item/completed.functionCallOutput` 显示为 `TimeHook · past self`，投递请求使用 `input: []`。此为指定工具调用测试，不是主动性对照。之后加严了非 idle 门控，用模拟提供方复验。
- 0.174.0 + 本地模拟 Responses：确认 `AGENTS.override.md` 优先于同目录 `AGENTS.md`；独立输出在发往模型的历史中为 `function_call_output`。在伪终端中可见回执、自发消息和后续回复。另一次在回执后保持模型响应未结束，输入 `/stop`，实收 `interrupted`，过期后 `/list` 仍显示暂停，`/cancel th-1` 后 `/resume` 列表为空。可在临时环境中请模型发送后继续工作，再按以上命令手动复核。测试机提示 Linux bubblewrap 缺少 user namespace；未验证真实命令执行、审批操作或休眠恢复。
