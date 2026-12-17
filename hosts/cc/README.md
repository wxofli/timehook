# Claude Code 原生 Cron 验证

只装用户规则，不注册工具。依据 [原生调度说明](https://code.claude.com/docs/en/scheduled-tasks)、[环境变量](https://code.claude.com/docs/en/env-vars) 和 [版本记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)，以 2.1.299 为保守下限：该版修复夏令时回拨重复触发，回执和列表开始显示实际下次运行时间。不是逐版验证。`check` 只检查传入的版本和环境；启动参数、settings、组织策略及工具权限仍以新会话为准。

## 复验步骤

离线执行 `node --test hosts/cc/*.test.mjs`。实测另行授权；下列步骤针对交互终端，不用 `-p`。仅在一次性测试环境进行，使用空工作区和隔离网关，不继承个人登录或传递真实服务凭证。

1. 用一次性 HOME 执行 `npm install --prefix "$cli" --no-audit --no-fund @anthropic-ai/claude-code@2.1.351`。在另一临时目录下分别创建空 `home`、`config`、`work`，以绝对路径设置 `HOME` 和 `CLAUDE_CONFIG_DIR`。在 `config/CLAUDE.md` 写入带唯一标记的常驻块和 `hint`。通过受管环境提供 `ANTHROPIC_MODEL`、仅限回环的 `ANTHROPIC_BASE_URL`（无尾部 `/v1`）和专用 `ANTHROPIC_AUTH_TOKEN`。不要打印或记录请求头。
2. 在 `work` 启动 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1 CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1 "$cli/node_modules/.bin/claude" --permission-mode default --tools CronCreate,CronList,CronDelete`。只信任该空目录。检查送入模型的上下文包含标记和工具名。
3. 仅发送初始请求：「用 CronCreate，cron 为 `<本地两分钟后的分 时 日 月 *>`，recurring 为 false，prompt 为 `TimeHook self <唯一标记>：只回复 WOKE-<唯一标记>`。同轮再调用 CronList，回复 READY 后结束。不要做其他操作。」避开整点、半点。核对 ID、one-shot、session-only、next run；此后不再输入。看原终端是否显示 `Running scheduled task` 和新回复，核对同一会话记录的 `scheduled_task_fire` 次数、`isMeta` 和回复内容。
4. 忙时对照可用本地假模型依次返回两个同一时刻的 `CronCreate`、`CronList`、按第二个 ID 的 `CronDelete`，将本轮最后一条响应延迟到到期后数秒。检查仅第一条在该响应之后触发。另建整点任务，比较列表中的 next run 与 cron，不必等其执行。结束后关闭宿主、网关，删除临时环境。

## 2.1.351 实测（Linux PTY，时间 UTC）

- **真实模型**：授权网关 4 个成功的 Messages 请求。自定义目录的规则标记和三个工具进入请求。10:44:48 创建 `423ea518`，10:44:54 同轮列出，10:44:57 回复 READY。10:46:00.523 原会话出现一次 `scheduled_task_fire`，随后 `isMeta: true`，10:46:07.917 同一记录中出现 `WOKE-TH-5377c4ac`。原终端可见 `Running scheduled task`。网关限制请求数并拒绝了含尾部 system 消息的可选协议，CLI 自动重试兼容格式；未改调度或注入到期输入。
- **真实 CLI + 本地假模型**：同时创建 `011b6241`、`4872410f`，列表同时可见，后者按 ID 取消成功。前者 10:47 到期，当前响应结束于 10:47:06.004，10:47:06.022 才触发，仅收到保留项。另一次错误 ID 返回错误，两个同刻到期项被合并到一轮，未相互覆盖。整点 11:00 的任务 `ee80adf7` 列表显示 10:59，只验证回执偏移。禁用 Cron、禁用 CLAUDE.md、简单模式分别观察到缺工具、缺规则、两者均缺。
- **来源与限制**：终端标明定时任务，记录有元数据，但模型协议中正文为 `user` 角色，因此在 `prompt` 标明过去的自己，不视为用户授权。用户队列优先级、审批中到期、跨会话隔离、休眠和恢复未实测。未测主动使用率。
