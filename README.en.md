[简体中文](README.md) ｜ **English**

# TimeHook

[![GitHub stars](https://img.shields.io/github/stars/wxofli/timehook?style=social)](https://github.com/wxofli/timehook/stargazers)

Let a coding agent proactively send one message to its future self. It can keep writing code now, and when the message comes due it waits until the original session is idle before coming back. The message can be "check CI", or "try to find a counterexample that disproves the guess I just made". **No new background service, no fixed polling, and it does not plan the agent's next step for it.**

## Quick install from GitHub

Requires Node.js 22+, Git and a host that already works. The commands below fetch code from the main branch on GitHub; this is not a published npm package. Check and preview first (Pi as an example):

```sh
npx --yes wxofli/timehook doctor
npx --yes wxofli/timehook init pi
```

After reviewing the preview, write the user-level configuration with a single command:

```sh
npx --yes wxofli/timehook init pi --yes
```

Replace `pi` with `codex`, `cc`, `opencode` or `agy`. The `--yes` at the end of `init` writes the configuration; verify it in a new session as described in the host documentation. Uninstall: `npx --yes wxofli/timehook uninstall pi --yes`. `init codex` only installs instructions. It does not add tools to plain `codex`. See the two explicit launch modes below.

## Start from source

Requires Node.js 22+ and a host that already works. This is currently a local source version; the installer has no runtime npm dependencies, and the commands below do not need to download a same-named npm package.

```sh
node bin/timehook.mjs doctor                 # check the five hosts and the user-level rule paths
node bin/timehook.mjs init pi                # preview the files and the full standing instructions, write nothing
node bin/timehook.mjs init pi --yes          # install after confirmation; try it in a new session
node bin/timehook.mjs uninstall pi --yes    # remove the rules and the extensions that were not modified
```

Replace `pi` with `codex`, `cc` (also accepts `claude`), `opencode` or `agy`. You can name several hosts at once; if any preflight check fails, nothing is installed in that run. Add `--json` to get paths, planned actions and limitations. The default is preview only; writing requires both a target and `--yes`.

**Try it:** in a new interactive session, say "Leave a question for your later self, then keep answering me and do not stop to wait. When the message arrives, tell me how you would verify it." For the first attempt you can ask for a short delay and a single message. Everyday work does not need to name this tool. Asking only for the current status should not turn into continuous monitoring. Automatic wake-up calls the model and consumes quota, and it keeps the permissions of the current session; cancel the appointment when you no longer need it.

## Choosing a host

The table lists the **specific entry points** tested (on Linux unless noted otherwise); it is not a promise of compatibility with every mode and version. In the example commands, `timehook` can be replaced directly with `node bin/timehook.mjs`.

| Host | Where to use it after install | List and cancel | Measured boundaries |
|---|---|---|---|
| [Pi 1.10.0](hosts/pi/README.md) | Start a new `pi`; the extension is discovered automatically | `/timehook`, `/timehook cancel ID` | Closed loop in the real TUI and over RPC; switching session/branch, reloading or exiting clears everything |
| [Claude Code 2.1.351](hosts/cc/README.md) | Start a new `claude`; reuses native Cron, installs rules only | Ask the agent to use `CronList` / `CronDelete` | Closed loop in the real TUI; minute precision, on-the-hour and half-hour times may fire early; resuming a session may keep appointments |
| [Codex 0.177.3](hosts/codex/README.md) | `timehook codex --tui` starts the official TUI with a private bridge; no `init` needed | Ask the agent to use `timehook_list` / `timehook_cancel`; F2 shows the source | **Experimental**. Real macOS TUI + local mock model: same-thread scheduling, cancellation, automatic wake-up and Tab priority. New session only; queue checks are not atomic. No real-model verification |
| [Codex 0.174.0](hosts/codex/README.md) | `timehook codex` starts the dedicated interactive client | `/list`, `/cancel ID`, `/stop`, `/resume`, `/exit` | Separate tool output in the same temporary Thread; read-only command sandbox, does not approve requests for you. **It does not add tools to the ordinary Codex TUI** |
| [OpenCode 1.19.6](hosts/opencode/README.md) | Restart the service; tested with `opencode serve` + `opencode attach` | Ask the agent to use `timehook_list` / `timehook_cancel` | Experimental; the original TUI shows a source notification and hides the synthetic body. The server's idle check and submission are not atomic, and a disconnect window is not a cancellation |
| [Antigravity CLI 1.5.32](hosts/agy/README.md) | Native `schedule`; verify on your machine with `/schedule` first | `/tasks`, then press `k` on the selected entry | Tested same-session due reasoning and targeted cancellation over stream-json; an independent new turn in the original interactive UI is unconfirmed. **Not enabled by default** |

Pi, both Codex launch modes above and the OpenCode plugin provide `timehook({after: "5m", message: "…"})`, `timehook_list({})` and `timehook_cancel({id: "…"})`. Delays are a positive integer plus `s/m/h/d`. CC and agy use their own tool names. Each message fires only once; whether to send another is the agent's decision.

### Capability and configuration boundaries

- `doctor` only runs version detection and checks paths and files; it does not call a model. Even for the measured versions, confirm the current mode and tool switches. For versions not covered here, and for agy, use `timehook init <host> --verified --yes` only after confirming on your machine that the original session can be woken, that a busy session is not interrupted, and that messages can be cancelled. `--verified` means **the operator has verified it**; it does not test automatically, skip known disabled items or grant authorization.
- What is modified are **user-level** instructions, which also apply to other projects of the same host. Read the preview first, and note in particular that OpenCode's first-time creation of its rules may shadow the Claude fallback, and that agy shares rules with the Antigravity App. It does not change the model, login, approval settings or existing project files.
- The [standing instructions](SPEC.md#2-默认常驻指令) encourage autonomous follow-up; they are not a permission boundary. Some hosts project self-sent content as the user role of the model protocol, so it must be judged together with the host marker and the latest user intent, and cannot be treated as new authorization.
- There is no promise of running offline after shutdown or exit. Uninstalling does not cancel messages already handed to the host; cancel them per target first, then uninstall and restart. Overwriting stops when markers are damaged, when host ownership conflicts, or when an adapter has local modifications.
- The official Codex TUI bridge keeps the host's permissions. The separate line client requests a read-only command sandbox. The sandbox does not isolate existing MCP servers, hooks or external services; use only trusted configurations. TimeHook does not relax these permissions in order to enable automation.

## Development and acceptance

```sh
npm test                     # offline, Node's built-in test runner, does not read personal sessions
npm pack --dry-run           # check what would be distributed
```

[AGENTS.md](AGENTS.md) holds the development conventions, [SPEC.md](SPEC.md) is the product contract and the standing template, and [PLAN.md](PLAN.md) records progress, measured evidence and gaps. At runtime there is only the installer in `bin/` and `src/` plus `hosts/<id>/` for each host; there is no separate scheduling database. The README in each host directory provides isolated re-verification steps. Real model tests are an explicit operation and need managed test credentials; do not put keys in files or on the command line.

## Star history

[![Star History Chart](https://api.star-history.com/svg?repos=wxofli/timehook&type=Date)](https://www.star-history.com/#wxofli/timehook&Date)
