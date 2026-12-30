![pi-agy: Google Antigravity models in Pi over the official agy CLI](https://raw.githubusercontent.com/huaxel/pi-agy/main/assets/banner.svg)

# pi-agy

[![npm version](https://img.shields.io/npm/v/@juanbenjumea/pi-agy)](https://www.npmjs.com/package/@juanbenjumea/pi-agy)
[![npm downloads](https://img.shields.io/npm/dm/@juanbenjumea/pi-agy)](https://www.npmjs.com/package/@juanbenjumea/pi-agy)
[![license](https://img.shields.io/npm/l/@juanbenjumea/pi-agy)](LICENSE)

**Google Antigravity models — Gemini 4 and Claude — inside [Pi](https://pi.dev). Official `agy` CLI, your existing sign-in, no API key.**

`pi-agy` connects Pi to `agy`, Google's official Antigravity command-line tool, using the account you're already signed in to. You can use it in two ways:

| | Chat with a model | Delegate a task |
| --- | --- | --- |
| **How** | Pick an `antigravity/*` model in `/model` | Run `/agy <task>`, or ask Pi to use agy |
| **What happens** | The model powers your Pi conversation | agy works on the task separately and reports back |
| **Tools used** | Pi's tools for edits and commands; agy can still read files itself | agy's own tools |
| **Before changes** | Follows your Pi setup; Pi doesn't ask by default | `accept-edits` asks once, then runs without further prompts |

## Why pi-agy

- **Official CLI only.** Sign-in and model requests go through your installed `agy`. No third-party OAuth client, no spoofed wire headers, no copied credentials.
- **Pi's tools, native cards.** While chatting, the model can call the tools active in your Pi session through a localhost MCP bridge, so edits, commands, hooks and permissions stay in Pi. If the bridge cannot run, the turn stops before agy starts instead of silently falling back to agy's own shell.
- **Two engines, one install.** `stream-json` (default) keeps a warm agy process between turns; `acp` speaks the Agent Client Protocol through `agy acp`. Switch with `/agy engine`; each engine keeps its own conversations.
- **More than chat.** `/agy` and `agy_execute` delegate self-contained tasks, including background runs, `json_schema` output, continued conversations, custom agents, and `/agy usage` quota checks.
- **Handles the sharp edges.** Long tool results are paged instead of linked to files the model will not open. Resumed turns reuse workspace-stable directories so the prompt cache survives. Delegated runs warn about missing writes or leftover uncommitted changes.

**Compliance and privacy:** `pi-agy` does not implement Google login, does not store tokens in Pi's `auth.json`, and sends requests only through `agy`. Review Google's Antigravity terms for your use. This project is not affiliated with or endorsed by Google.

## Install

You need Pi on Node.js 22.19.0 or newer.

1. Install the `agy` CLI, if you don't have it:

   ```bash
   curl -fsSL https://antigravity.google/cli/install.sh | bash
   ```

   On Windows, use PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`

2. Install the extension:

   ```bash
   pi install npm:@juanbenjumea/pi-agy
   ```

3. Start Pi and run `/agy setup`. It checks `agy` and helps you sign in.

4. Pick an `antigravity/*` model in `/model` and start chatting.

If something doesn't work, run `/agy doctor`.

Install only one Antigravity extension at a time. Another package that registers `antigravity/*` models or the `/agy` command will conflict with this one.

![pi-agy models in Pi's /model picker](https://raw.githubusercontent.com/huaxel/pi-agy/main/assets/model-picker.png)

## Chat with a model

The `/model` list comes from your installed `agy`, so new models appear without a pi-agy update. Depending on your account, it can include Gemini 4 (Neon, Carbon, Helium, Hydrogen), Claude Opus and Claude Sonnet. Models with several thinking levels appear once, with a thinking toggle.

- **Tools:** the model can use the tools active in your Pi session. pi-agy calls this connection the *tool bridge*.
- **Images:** you can attach images to your messages.
- **Long tool results:** agy replaces results over about 10 KB with a link to a file, which the model may not open. pi-agy sends longer results in pages instead, so the model always sees the start and can keep reading.
- **Resuming:** when you reopen a Pi session, pi-agy continues the same agy conversation when it can.
- **Messages while a tool runs:** agy receives them with the tool's result, or with your next prompt if it finished without reading that result.

## Delegate a task

Use `/agy` to hand agy a self-contained task:

```text
/agy plan flash investigate the failing tests
/agy accept-edits fix the failing tests
/agy continue fix the remaining issues
```

If you leave out the mode, model or task, Pi asks you for it.

| Mode | Use it to |
| --- | --- |
| `plan` | Investigate and propose changes without making them |
| `accept-edits` | Edit files and run commands, after you approve the run |
| `sandbox` | Run a task under agy's own `--sandbox` restrictions |

Before an `accept-edits` run, pi-agy shows the task, the model, any uncommitted changes, and the project's check command if it finds one. Afterwards, in a git repository, it lists the files that changed. Files that already had uncommitted changes are marked separately, because pi-agy can't tell whose edits they contain.

After any delegated run, pi-agy warns you if a file agy says it wrote isn't there, or if one it says it deleted still is.

You can also ask Pi in plain language, for example "use agy to review this module". Pi then calls the `agy_execute` tool, which can also:

- run in the background (`background`), with `agy_tasks` to check on, collect or cancel the run
- continue an earlier conversation (`continue` or `conversation_id`)
- return JSON that matches a schema you provide (`json_schema`)
- include some of your Pi conversation (`context`), which is off by default and asks you first

`/agy` works only in Pi's interactive terminal. `accept-edits` always needs a session where Pi can ask for your approval.

## Safety and privacy

**What can change your files**

- **Chatting:** agy's own shell and file-writing tools are blocked, so edits and commands go through Pi's tools. Pi doesn't ask before each tool call unless you've added an extension that does.
- **If the tool bridge fails:** the turn stops before agy starts, and your next message tries the bridge again. To let agy continue with its own shell and file tools instead, without asking, set `providerBridgeFallback` to `true`. pi-agy then tells you after the answer.
- **With the bridge turned off** (`/agy bridge off`): agy always uses its own shell and file tools, without asking.
- **Delegating with `accept-edits`:** you approve the run once. After that, agy can edit files and run commands without asking again. To block its shell and file-writing tools, set `skipPermissions` to `false`.
- **Not restricted:** agy can read files itself, and any MCP servers you've configured in `agy` stay available to it.

For untrusted code or unattended work, run Pi in a container or virtual machine.

**Your account and data**

- `agy` handles sign-in and every request to the model. pi-agy has no Google login of its own, doesn't copy or store your Google credentials, and doesn't write them to Pi's `auth.json`.
- Your prompts, and any files or tool output the model reads, are sent through `agy` to the model provider.

pi-agy is not affiliated with or endorsed by Google.

## Commands

| Command | What it does |
| --- | --- |
| `/agy [mode] [model] <task>` | Delegate a task |
| `/agy continue <task>` | Continue the most recent agy conversation in this directory, which may be a chat |
| `/agy sessions` | Browse earlier agy conversations |
| `/agy agents` | List your custom agy agents |
| `/agy usage` or `/agy quota` | Show your account limits |
| `/agy setup` | Check the `agy` installation and sign-in |
| `/agy doctor` | Diagnose problems |
| `/agy bridge on\|off\|status` | Control whether chat models use Pi's tools |
| `/agy engine stream-json\|acp\|status` | Choose how pi-agy talks to `agy` (see [Advanced](#advanced)) |
| `/agy lean on\|off\|status` | Turn experimental lean mode on or off (see [Advanced](#advanced)) |

## Configuration

Configuration is optional. Settings live in `~/.pi/agent/agy-config.json`, or in `$PI_CODING_AGENT_DIR/agy-config.json` if you set that variable.

```json
{
  "defaultModel": "flash-high",
  "providerEngine": "stream-json"
}
```

| Setting | Default | What it does |
| --- | --- | --- |
| `defaultModel` | `flash-medium` | Model Pi uses for `agy_execute` when none is chosen. `/agy` asks you instead |
| `skipPermissions` | `true` | Lets `accept-edits` runs use agy's own shell and file-writing tools. `false` blocks them |
| `providerBridge` | `true` | Gives chat models Pi's tools and blocks agy's own shell and file-writing tools |
| `providerBridgeFallback` | `false` | Lets a chat turn use agy's own shell and file tools, without asking, when the bridge fails |
| `providerEngine` | `stream-json` | How chat models connect to `agy`: `stream-json` or `acp` |
| `providerLean` | `false` | Experimental lean mode |
| `defaultModelCommand` | none | Shell command that prints the default model for `agy_execute`. Used only if `defaultModel` is not set |
| `quotaBalancing` | `false` | Switches the `agy_execute` default to Claude Sonnet after heavy recent Gemini use. Used only if `defaultModel` and `defaultModelCommand` are not set |

If the file exists but can't be read, chat turns stop with an error, and delegated runs can't use agy's own shell and file-writing tools until you fix it.

Environment variables:

| Variable | Default | What it does |
| --- | --- | --- |
| `PI_AGY_COMMAND` | `agy` | Runs a specific `agy` program, such as a pinned copy |
| `PI_AGY_BACKEND_RETRIES` | `3` | In chat, how many failed attempts agy makes before pi-agy stops the turn with a quota error. Server errors get twice as many. `0` turns this off |
| `AGY_CLI_DISABLE_AUTO_UPDATE` | `true` | Stops agy updating itself while pi-agy is using it. Set by pi-agy unless you set it |
| `AGY_CLI_AUTO_COMPACT_OVERRIDE` | `99%` | In chat, delays agy's own conversation compaction so Pi's runs first. Set by pi-agy unless you set it |

## Advanced

**Engines.** Both engines run your installed `agy`, and each keeps its own conversations. A change takes effect on the next turn.

- `stream-json` (default) keeps an `agy` process running between turns.
- `acp` uses the [Agent Client Protocol](https://agentclientprotocol.com) through `agy acp`. It is newer and opt-in, and doesn't support lean mode.

**Lean mode** (experimental) starts `agy` with a minimal agent that uses only Pi's tools. It needs the tool bridge and the `stream-json` engine.

**Sign-in files.** Lean mode and the `acp` engine give `agy` a private settings folder that links to your existing sign-in files instead of copying them.

## Development

```bash
npm install
npm run gate           # type check, all tests, package check and bridge checks
npm run gate:portable  # the smaller set CI runs on macOS and Windows
```

These checks don't call a model. To update the recorded `agy` output used by the tests, see [tests/fixtures/agy-corpus/README.md](tests/fixtures/agy-corpus/README.md).

Related packages: [`pi-agent-runtime`](https://github.com/huaxel/pi-agent-runtime) (the process layer pi-agy uses), [`pi-vibe-acp`](https://github.com/huaxel/pi-vibe-acp) (Mistral Vibe in Pi) and [`pi-claude-code`](https://github.com/huaxel/pi-claude-code) (Claude Code in Pi).

## License

MIT
