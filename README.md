**简体中文** ｜ [English](README.en.md)

# TimeHook

[![GitHub stars](https://img.shields.io/github/stars/wxofli/timehook?style=social)](https://github.com/wxofli/timehook/stargazers)

让 Coding Agent 主动给未来的自己发一条消息。现在可以继续写代码，到期等原会话空闲后再回来。消息可以是「看看 CI」，也可以是「试试找个反例推翻刚才的猜想」。**不需要新的后台服务，不用固定轮询，也不替 Agent 规划下一步。**

## 从 GitHub 快速安装

需要 Node.js 22+、Git 和已正常工作的宿主。以下命令从 GitHub 的 main 获取代码，不是已发布的 npm 包。先检查并预览（以 Pi 为例）：

```sh
npx --yes wxofli/timehook doctor
npx --yes wxofli/timehook init pi
```

确认预览后，一条命令写入用户级配置：

```sh
npx --yes wxofli/timehook init pi --yes
```

将 `pi` 换成 `codex`、`cc`、`opencode` 或 `agy`。`init` 末尾的 `--yes` 会写入配置；请在新会话中按宿主文档验证。卸载：`npx --yes wxofli/timehook uninstall pi --yes`。`init codex` 只装规则，不会给普通 `codex` 注入工具。两个显式入口见下表。

## 从源码开始

需要 Node.js 22+ 和已经能正常工作的宿主。当前是本地源码版，安装器没有运行时 npm 依赖，下面的命令不需要下载同名 npm 包。

```sh
node bin/timehook.mjs doctor                 # 检查五个宿主和用户级规则路径
node bin/timehook.mjs init pi                # 预览文件和完整常驻指令，不写入
node bin/timehook.mjs init pi --yes          # 确认后安装；在新会话里试用
node bin/timehook.mjs uninstall pi --yes    # 移除规则和未被修改的扩展
```

把 `pi` 换成 `codex`、`cc`（也接受 `claude`）、`opencode` 或 `agy`。可以一次指定多个宿主；任何一个预检失败，这次都不安装。加 `--json` 获取路径、计划动作和限制。默认只预览，写入必须指定目标和 `--yes`。

**试用：** 在新交互会话中说「给稍后的自己留个问题，然后继续回答我，不要停下来等。收到消息时说说你会怎样验证它。」第一次可要求短延迟、只发一次。日常工作无需点名这个工具。只要求当前状态时不应变成持续监控。自动唤醒会调用模型、消耗额度，沿用当前会话权限；需要时请取消预约。

## 选择宿主

下表列出实测的**具体入口**（除标注外为 Linux），不是对所有模式和版本的兼容承诺。示例命令中的 `timehook` 可直接替换为 `node bin/timehook.mjs`。

| 宿主 | 安装后从哪里使用 | 查看与取消 | 实测边界 |
|---|---|---|---|
| [Pi 1.10.0](hosts/pi/README.md) | 新开 `pi`，自动发现扩展 | `/timehook`、`/timehook cancel ID` | 真实 TUI 和 RPC 闭环；切换会话/分支、重载或退出清空 |
| [Claude Code 2.1.351](hosts/cc/README.md) | 新开 `claude`，复用原生 Cron，只装规则 | 请 Agent 用 `CronList` / `CronDelete` | 真实 TUI 闭环；分钟精度，整点、半点可能提前；恢复会话可能保留预约 |
| [Codex 0.177.3](hosts/codex/README.md) | `timehook codex --tui` 启动官方 TUI + 私有桥，无需 `init` | 请 Agent 用 `timehook_list` / `timehook_cancel`；F2 看来源 | **实验性**。macOS 真实 TUI + 本地模拟模型：同线程预约、取消、自动唤醒、Tab 优先。只限新会话，用户队列检查非原子，未验证真实模型 |
| [Codex 0.174.0](hosts/codex/README.md) | `timehook codex` 启动专属交互客户端 | `/list`、`/cancel ID`、`/stop`、`/resume`、`/exit` | 同一临时 Thread 的独立工具输出；只读命令沙箱，不代批请求。**不是给普通 Codex TUI 加工具** |
| [OpenCode 1.19.6](hosts/opencode/README.md) | 重启服务；已测 `opencode serve` + `opencode attach` | 请 Agent 用 `timehook_list` / `timehook_cancel` | 实验性；原 TUI 显示来源通知，synthetic 正文隐藏。服务端检查空闲与提交非原子，断开窗口不等于取消 |
| [Antigravity CLI 1.5.32](hosts/agy/README.md) | 原生 `schedule`，先用 `/schedule` 本机验收 | `/tasks`，选中后按 `k` | 已测 stream-json 同会话到期推理和定向取消，未确认原交互 UI 的独立新轮。**不默认启用** |

Pi、上述两个 Codex 入口和 OpenCode 插件提供 `timehook({after: "5m", message: "…"})`、`timehook_list({})`、`timehook_cancel({id: "…"})`。延迟使用正整数加 `s/m/h/d`。CC 和 agy 使用各自工具名。每条只触发一次，再发由 Agent 决定。

### 能力与配置边界

- `doctor` 只运行版本检测、检查路径和文件，不调用模型。已实测版本也要核对当前模式和工具开关。未覆盖版本及 agy 在本机确认原会话可唤醒、忙时不打断、可取消后，才使用 `timehook init <宿主> --verified --yes`。`--verified` 表示**操作者已验证**，不会自动测试、跳过已知禁用项或授权。
- 修改的是**用户级**指令，对相应宿主的其他项目也生效。先看预览，尤其注意 OpenCode 首次创建规则可能遮蔽 Claude 回退，agy 与 Antigravity App 共享规则。不会更改模型、登录、审批设置或现有项目文件。
- [常驻指令](SPEC.md#2-默认常驻指令) 鼓励自主跟进，不是权限边界。部分宿主把自发内容投影成模型协议的 user 角色，须结合宿主标识及最新用户意图判断，不能视为新增授权。
- 不承诺关机、退出后离线运行。卸载不取消已交给宿主的消息；请先按目标取消，再卸载并重启。标记损坏、宿主归属冲突、适配器有本地修改时停止覆盖。
- Codex 官方 TUI 桥沿用宿主权限，独立行式客户端要求只读命令沙箱。沙箱不等于隔离已有 MCP、Hook 或外部服务；仅在可信配置中使用。TimeHook 不会为启用自动化而放宽这些权限。

## 开发与验收

```sh
npm test                     # 离线，Node 内置测试，不读取个人会话
npm pack --dry-run           # 检查分发内容
```

[AGENTS.md](AGENTS.md) 是开发约定，[SPEC.md](SPEC.md) 是产品契约和常驻模板，[PLAN.md](PLAN.md) 记录进度、实测证据与缺口。运行时仅有安装器 `bin/`、`src/` 与各宿主的 `hosts/<id>/`，没有独立调度数据库。宿主目录的 README 提供隔离复验步骤。真实模型测试是显式操作，需受管的测试凭据，不要将密钥写入文件或命令行。

## Star 历史

[![Star History Chart](https://api.star-history.com/svg?repos=wxofli/timehook&type=Date)](https://www.star-history.com/#wxofli/timehook&Date)
