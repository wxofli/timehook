# Antigravity CLI：同会话自动回复已实测，交互 UI 待验证

- [全局规则](https://antigravity.google/docs/rules)与[项目规则累加](https://antigravity.google/docs/customization-discovery)，没有 `AGENTS.md` 覆盖 `GEMINI.md` 的二选一优先级。只选 `$HOME/.gemini/config/AGENTS.md`：无需 YAML、默认常驻，与 Antigravity App 共享，避开 [Gemini CLI 的默认全局文件](https://google-gemini.github.io/gemini-cli/docs/cli/gemini-md.html) `~/.gemini/GEMINI.md`。未见官方规则根目录覆盖变量。单文件展开后超过 24,000 字节会截断；规则总计超过 20,000 tokens 时大文件可能降为按需读取。
- [`/schedule`](https://antigravity.google/docs/commands/schedule) 是交互命令，由模型调用 `schedule`，不是 `agy schedule` 子命令。官方称创建后结束本轮、到期高优先级通知，但下述无头实测实际可同轮继续；不能据此承诺不抢占。`TimerCondition="never"` 仅关闭消息到来时的提前取消。`/tasks` 中选目标按 `k` 取消；`x` 仅移除已结束记录。
- [认证](https://antigravity.google/docs/install?tab=cli#using-a-gemini-api-key)和[自定义模型](https://antigravity.google/docs/settings?tab=cli#custommodelsconfig-and-gcp)文档只为 CLI 列出 `modelProvider: "gemini"`，`GOOGLE_GEMINI_BASE_URL` 要求 Gemini 兼容协议。[OpenAI 兼容本地模型](https://antigravity.google/docs/sdk/local-models)是 Python SDK 能力，不是 CLI 的 OpenAI Responses 接口。不要把其他服务的密钥当成 `GEMINI_API_KEY`。

## 已复现：Linux，agy 1.5.32

离线：`node --test hosts/agy/*.test.mjs`。以下 Bash 在一次性目录验证真实 CLI 的缺密钥分支，不读取现有登录或密钥：

```bash
(
  set -eu
  bin=$(type -P agy)
  root=$(mktemp -d)
  trap 'rm -rf -- "$root"' EXIT
  home=$root/home
  mkdir -p "$home/.gemini/antigravity-cli" "$home/.gemini/config" "$root/work/.git"
  cd "$root/work"
  echo '{"modelProvider":"gemini"}' > "$home/.gemini/antigravity-cli/settings.json"
  echo "仅当收到‘检查规则’时，回复规则标识 $(cat /proc/sys/kernel/random/uuid)" > "$home/.gemini/config/AGENTS.md"
  run() { env -i HOME="$home" PATH=/usr/bin:/bin TERM=dumb timeout 10s "$bin" "$@" </dev/null; }
  run --version
  run --help
  expect_missing_key() {
    local output status=0
    output=$(run "$@" 2>&1) || status=$?
    test "$status" = 1
    grep -F 'GEMINI_API_KEY environment variable is not set' <<< "$output"
  }
  expect_missing_key models
  expect_missing_key --print-timeout 5s -p "/schedule in 30 seconds reply only $(cat /proc/sys/kernel/random/uuid)"
)
```

`--version`、`--help` 成功；`models` 和 `-p` 均退出 1，提示 `GEMINI_API_KEY environment variable is not set`。用 `strace -f -e trace=%file` 观察到读取临时 `settings.json`，未打开规则。
## 真实模型：同一进程自动接收，不是独立的下一轮

Linux、agy 1.5.32、授权模型 `gpt-6.3-astra`，经本地 Gemini 协议测试代理。两轮独立实验各向 [stream-json](https://antigravity.google/docs/cli/headless) 写入**一条**用户消息，保持 stdin 打开，不再输入。以下时间从各次启动算起：

| 实验 | 观察 |
| --- | --- |
| 一次性 10 秒 | +6.6s 出现 `schedule` 调用及回执，模型继续回复；+16.6s 自动发起含到期标识的模型请求，+24s 唯一 `result` 同时含预约确认、规则标识和到期回复。至 +42s 未重复。并非标题请求或仅有工具结果。 |
| 忙时、并发与取消 | +9.6s 两个 `schedule`（2s、40s，均为 `never`）各有回执。短计时器在模型请求进行中到期；该请求返回前未观察到并发推理。+13.1s 本轮执行 `manage_task`，`TaskId` 仅匹配第二条回执，结果含 `cancelled`。随后出现 `system_message`，模型上下文含高优先级的短计时器提醒。+20.95s 同一 `conversation_id` 返回短计时器标识和规则标识，至 +73s 未见长计时器触发或重复。 |

最终实验的第一次模型请求已含临时 `~/.gemini/config/AGENTS.md` 中的 SPEC 常驻块和仅规则中出现的随机标识；`init` 包含 `schedule`、`manage_task`。全程只有一次 `user_input`，自动回复发生在唯一的 `result`（`SUCCESS`，`num_turns=1`）之前。证明了原会话原生计时、到期自动推理、同轮继续和定向取消的样本，**没有证明**已结束的用户轮能在空闲后自动开始独立新轮。交互 CLI 在配色之后进入条款与数据收集页面，未同意或继续；UI、审批、排队用户优先、跨会话隔离仍待验证，不默认注入。

### 复现条件与操作

1. 仅在授权的隔离环境进行。按上面的 Bash 建立临时 HOME、空工作区和 `settings.json`，在规则中放入 SPEC 第 2 节替换过提示的标记块，再追加“每次回复附上 `<随机规则标识>`，勿读文件”。每场更换规则、A、B 标识。临时设置 `agentMode: ""`、`toolPermission: "request-review"`，只信任空工作区，不开启自动审批。
2. 给测试子进程传最小环境；受管入口将临时本地令牌仅放入 `GEMINI_API_KEY` 环境变量。`GOOGLE_GEMINI_BASE_URL` 指向受限 `http://127.0.0.1:<端口>` 根地址（移除 `/v1`）。本次用 Linux Landlock 限制 agy 只可连接测试代理端口，代理只向本地受管入口转发。不要传真实凭据、使用默认登录或记录原始请求。
3. 协议差异：直接转发两次 HTTP 400；测试代理只删除请求体中的 `generationConfig.thinkingConfig`（`includeThoughts: true, thinkingBudget: -1`）后 HTTP 200。工具声明、消息和调用结果未改写。上游为 `/v1beta/models/<模型>:streamGenerateContent?alt=sse`。此兼容处理**不属于安装内容**。共 11 次上游请求（2 次 400、9 次 200，含一次因本地限制中止的并发试验）。
4. 在上述隔离环境中运行 `agy --model "gemini-api://$TIMEHOOK_TEST_MODEL" --input-format stream-json --output-format stream-json`，基址已由环境指定，不要再拼进模型名。每个新进程只发下列一行，替换 `<A>`、`<B>`。用程序持有 stdin，不要用会立即关闭管道的单次 `echo`。设置请求上限，分别观察至少 42s、73s，且跨过所有预约到期时刻，再关闭 stdin、等待进程退出并移除临时目录。

```jsonl
{"event":"user","message":{"content":"用 schedule 预约 10 秒，TimerCondition=never，Prompt 为‘来自过去的自己：只回复 <A>，不续约’。创建后若允许用任务管理器列出计时器，回复 ARMED 和规则标识，不要等待。不要使用其他工具。"}}
{"event":"user","message":{"content":"并行创建两个 schedule，TimerCondition=never。2 秒后提醒自己回复 <A>，40 秒后提醒自己回复 <B>。收到回执立即用 manage_task 只取消 40 秒那条，即使 A 已到期也如此。回复已收到的 A 和取消结果及规则标识，不等待、不续约、不用其他工具。"}}
```

核对原生 `step_update` 的 `tool`、`system_message`、`agent_response` 和 `result`，不能仅采信模型自述。后续交互验收需另行授权：用 `agy` 和 `/tasks` 复查，确认已结束轮次后原 UI 的来源展示、另一会话不受影响，并复测忙时、排队及审批。
