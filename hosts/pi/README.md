# Pi 1.10.0 验证

`index.mjs` 把独立扩展安装到 `<agent-dir>/extensions/timehook.js`。规则优先级与 Pi 的 `loadContextFileFromDir` 一致。使用自定义 `--agent-dir` 时，请在安装时设置同一路径的 `PI_CODING_AGENT_DIR`。启动时禁用扩展或工具可能只加载规则而没有工具，不能据此声称已经预约。

- Agent：`timehook({after:"5m",message:"…"})`、`timehook_list({})`、`timehook_cancel({id:"…"})`。用户：`/timehook` 查看、`/timehook cancel ID` 取消。列表按到期时间分页，参数为跳过的条数。已交给 Pi 的轮次用 Esc 停止。
- 仅保存在当前运行实例。退出、切换、重载和 `/tree` 导航清空，不根据历史重建。计时按系统时钟，休眠或忙碌可延迟。到期后检查 Pi 公开的 `isIdle`、`hasPendingMessages` 及扩展交互提示，留在扩展内等待时仍可取消；编辑中的文本、尚未进入 Pi 队列的异步输入预处理不在检查范围内。
- `sendMessage` 是一次性交接，不是模型响应回执。异步错误由 Pi 报告，不自动重发。会话内为可见 `custom` 消息，不调用 `sendUserMessage`；Pi 在模型请求中把 custom 内容投影为 user 角色，故在正文写明来源与非授权。RPC 显示取决于客户端。print/JSON 单次运行拒绝预约。

## 复跑

- `node --test hosts/pi/*.test.mjs`（Node 22+，离线）。
- 仅经授权：在受管环境注入 `TIMEHOOK_TEST_BASE_URL`（含 `/v1` 的 OpenAI Responses 测试地址）、`TIMEHOOK_TEST_API_KEY` 和 `TIMEHOOK_TEST_MODEL` 后运行 `python3 hosts/pi/live.py`，要求 Unix、Python 3.11+、`pi` 在 PATH 上。真实模型会产生费用。脚本使用临时 HOME、配置与工作区，禁用 MCP、上下文文件与会话持久化，限制为三个 TimeHook 工具；观察扩展在第 5 个请求发出前退出。仅启动参数带一次初始提示，不向 PTY 写入按键。检查工具回执、随后列出、两次 `agent_settled` 之间的自发消息、同一会话 ID、模型回应及真实 TUI 输出。该定向测试不证明自主行为或常驻提示效果。

本次 Pi 1.10.0 / gpt-6.3-astra：外层临时 runner 未启用环境代理的两次尝试均未获得正常响应，第二次记录 HTTP 502。仅给外层 runner 加 `node --use-env-proxy` 后通过，标识 `06a15862d613`，4 个 HTTP 200，事件顺序 `user → timehook → timehook_list → READY → settled → custom → WOKE-06a15862d613 → settled`；PTY 输出含“给自己的消息（非用户输入或授权）”。另用临时目录验证 TUI `/timehook` 空列表、RPC 默认加载三个工具、`--no-tools` 和 `--no-extensions` 均不加载工具、`AGENTS.override.md` 优先。审批、排队、并发取消、分支及替换清理仅离线模拟。
