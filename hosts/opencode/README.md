# OpenCode 1.19.6（实验性）

在 `OPENCODE_CONFIG_DIR`（未设时为 `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`）下，`AGENTS.md` 放规则，`plugins/timehook.js` 放 `plugin.mjs`。初次创建全局 `AGENTS.md` 会优先于 `~/.claude/CLAUDE.md` 回退。`--pure` 不加载此插件。仅验证 Linux x64 上的 `serve` + 同一服务的 `attach`；不是 `opencode run` 结束后重启。

- `timehook({after:"5m",message:"…"})` 返回 `id` 与 ISO 到期时间；`timehook_list({})` 查看本会话未提交的预约；`timehook_cancel({id})` 只取消一条。内存计时；服务退出、实例销毁、删除或归档会话会清理，切换窗口或断开客户端不等于取消。已提交的轮次由宿主中断，要求停止某项工作时还须由 Agent 取消相关未提交预约。
- 使用 [v1 session.prompt](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/prompt.ts) 的单个 `synthetic:true` 文本，附来源、回执和时间，不提交普通用户文本、不模拟键盘。宿主仍以 `role:user` 储存，**不是独立的低权限角色**；插件不设置权限、工具开关或系统提示。运行时 agent 改变、会话回滚或上轮报错时不继续投递。结果不明不重发。
- [TUI](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/tui/src/routes/session/index.tsx) 隐藏 synthetic 正文。提交前显示短暂的来源和回执前缀 toast，不代表送达成功；可能显示在其他已连接窗口，故不含正文。历史中不会多出一条可见的用户气泡，回复是否主动重述来源由模型决定。
- [status](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/status.ts) 中缺席表示空闲。插件监听输入和 busy/idle，检查最后一条消息及当前 agent，提交前在 `chat.message` 再检查。**没有原子空闲入队 API**；看不到客户端尚未提交的队列，最后检查与写入间的竞态无法彻底排除，不能据此承诺无条件用户优先。等待审批按 busy 处理，未做真实审批、休眠和独立 TUI 进程内嵌服务测试。

## 复验

Node 22+；实测需 Linux `script`（util-linux）和官方 `opencode-linux-x64@1.19.6` 的 `bin/opencode`。从仓库根目录运行，`BIN` 指向该可执行文件。脚本隔离 HOME、XDG、工作区与配置；服务仅绑定回环，模型工具仅允许三个测试工具。TUI 只读 PTY 输出，首条测试请求来自 HTTP，唤醒由插件触发。

```sh
node --test hosts/opencode/*.test.mjs
node hosts/opencode/smoke.mjs "$BIN"
# 显式真实模型：由受管 runner 注入 TIMEHOOK_TEST_BASE_URL（含 /v1）、TIMEHOOK_TEST_MODEL、TIMEHOOK_TEST_API_KEY
node --use-env-proxy "$RUNNER" node hosts/opencode/smoke.mjs "$BIN" --live
```

默认实测为真宿主 + 本地模拟模型：两条均在忙时到期，撤销第二条、列出第一条，再插入测试用户请求，断言先回答用户、再且仅再处理第一条。`--live` 限四次 Responses 请求：真实模型预约、继续调用列表、结束、同会话自发新轮。两种模式均检查规则标识、原会话 synthetic 元数据和父消息、另一会话空白、同一 TUI 的来源 toast 与唯一回复。仅验证机制，不是常驻提示的行为对照实验。
