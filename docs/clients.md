# Connecting your MCP client

`handoff-desk` is a stdio MCP server. Every client needs the same three things:

| Setting | Value |
| --- | --- |
| Command | `npx` |
| Arguments | `-y`, `@voyageurworks/handoff-desk` |
| Environment | `HANDOFF_DIR`, the full path of the desk folder (see [the settings table](../README.md#settings) for the rest) |

**On Windows** the command is `cmd` with `/c`, `npx`, `-y`, `@voyageurworks/handoff-desk`, and the environment also gets `NoDefaultCurrentDirectoryInExePath=1`. The examples below show the macOS and Linux form; `npx -y @voyageurworks/handoff-desk config --client <name> --dir "<desk folder>"` prints the block for your client and your system, with the right key (`--list` shows the clients and whether each form was verified or only follows the client's documentation).

Create the desk first (`npx -y @voyageurworks/handoff-desk init "<desk folder>"`), and restart the client after changing its config. The formats below were checked in October 2026; if your client's version differs, its own MCP documentation wins.

Keep secrets such as the mail app password out of these files: use `HANDOFF_ENV_FILE` or `HANDOFF_MAIL_PASSWORD_COMMAND` ([keeping-secrets.md](keeping-secrets.md)).

## Claude Code, Cursor and Codex in one line each

No clone needed: these use the published package. On Windows put `cmd /c` in front of `npx` and add the variable `NoDefaultCurrentDirectoryInExePath=1` next to `HANDOFF_DIR`: without it Windows would run an `npx.cmd` that lies in the folder the client was started in. `config --client <name>` prints the exact form, and for Git Bash a line of its own. Restart or reload the client afterwards.

| Client | Command |
| --- | --- |
| Claude Code | `claude mcp add handoff -e HANDOFF_DIR="$HOME/handoff" -- npx -y @voyageurworks/handoff-desk` |
| Cursor | `npx -y @voyageurworks/handoff-desk install --client cursor --dir "<desk folder>" --write` (leave out `--write` to see what it would add) |
| Codex | `codex mcp add handoff --env HANDOFF_DIR="$HOME/handoff" -- npx -y @voyageurworks/handoff-desk`, then approve `handoff_send` when Codex asks, or pre-approve it ([Codex](#codex)) |

All three then do the same thing. Ask the assistant: "Hand this to my agent as a question: reply with pong." A note appears in the desk's `Desk/` folder with `from: claude-code`, `from: cursor` or `from: codex`; your agent answers it, and the assistant reads the reply with `handoff_read` or `handoff_wait`. [Check that it works](#check-that-it-works) shows the whole round trip with the bundled stand-in agent.

## Claude Code

```sh
claude mcp add handoff -e HANDOFF_DIR="$HOME/handoff" -- npx -y @voyageurworks/handoff-desk
```

In Windows PowerShell write the double dash in quotes (PowerShell 5.1 drops a bare `--`) and run `npx` through `cmd /c`:

```powershell
claude mcp add handoff -e HANDOFF_DIR="$HOME/handoff" -e NoDefaultCurrentDirectoryInExePath=1 '--' cmd /c npx -y '@voyageurworks/handoff-desk'
```

In Git Bash on Windows (it turns `/c` into `C:/` unless the variable in front stops it):

```sh
MSYS_NO_PATHCONV=1 claude mcp add handoff -e HANDOFF_DIR="~/handoff" -e NoDefaultCurrentDirectoryInExePath=1 '--' cmd /c npx -y '@voyageurworks/handoff-desk'
```

Check with `claude mcp list`. Remove with `claude mcp remove handoff`. Add `--scope user` to make it available in every project.

## Cursor

Add to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "handoff": {
      "command": "npx",
      "args": ["-y", "@voyageurworks/handoff-desk"],
      "env": { "HANDOFF_DIR": "/absolute/path/to/your/desk" }
    }
  }
}
```

## VS Code (GitHub Copilot)

Add to `.vscode/mcp.json` in your workspace (or use the "MCP: Open User Configuration" command for all workspaces), then use Copilot in agent mode:

```json
{
  "servers": {
    "handoff": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@voyageurworks/handoff-desk"],
      "env": { "HANDOFF_DIR": "/absolute/path/to/your/desk" }
    }
  }
}
```

## Codex

With the Codex CLI:

```sh
codex mcp add handoff --env HANDOFF_DIR=/absolute/path/to/your/desk -- npx -y @voyageurworks/handoff-desk
```

In Windows PowerShell 5.1 write the double dash in quotes (`'--'`), as for Claude Code above. Or edit `~/.codex/config.toml` (the CLI and the IDE extension share it):

```toml
[mcp_servers.handoff]
command = "npx"
args = ["-y", "@voyageurworks/handoff-desk"]

[mcp_servers.handoff.env]
HANDOFF_DIR = "/absolute/path/to/your/desk"
```

Codex asks before it calls a tool that is not marked read-only, and `handoff_send` writes a note. In an interactive session you approve the call. In `codex exec` (approval policy `never`) the call is refused with "MCP tool call requires approval, but approval policy is never"; to let that one tool through without a prompt, add this to `config.toml` (tested with Codex 0.166.0, where a note was created and answered end to end):

```toml
[mcp_servers.handoff.tools.handoff_send]
approval_mode = "approve"
```

Codex can also be the **agent** that answers your notes, not only the client: point it at the desk folder (or the private desk repository) and give it the rules in [cloud-agents.md](cloud-agents.md).

## Claude Desktop

Add to `claude_desktop_config.json` (Settings, Developer, Edit Config):

```json
{
  "mcpServers": {
    "handoff": {
      "command": "npx",
      "args": ["-y", "@voyageurworks/handoff-desk"],
      "env": { "HANDOFF_DIR": "/absolute/path/to/your/desk" }
    }
  }
}
```

## Every other client

The quickest way for any client is to let handoff-desk print (or write) the settings:

```sh
npx -y @voyageurworks/handoff-desk config --list                 # every client and how sure we are of it
npx -y @voyageurworks/handoff-desk config --client opencode --dir "<desk folder>"      # prints the block; the file to put it in goes to stderr
npx -y @voyageurworks/handoff-desk install --client gemini-cli --dir "<desk folder>"   # dry run; add --write to edit the file (see below)
```

Without `--dir` both take the desk in `HANDOFF_DIR`, or `~/handoff` when that is not set. They name the folder they used, and a relative one is written as a full path.

Each client has its own shape; the generator knows them (VS Code `servers`, OpenCode and Kilo Code `mcp` with the command as one array, Amp `amp.mcpServers`, Codex and Grok Build TOML, Continue and Goose YAML) and on Windows puts `cmd /c` before `npx` and sets `NoDefaultCurrentDirectoryInExePath` next to `HANDOFF_DIR`. The last column says what was actually run, never more; 1.2.7 added that variable, and only Claude Code (2.1.358) and Grok Build (2.0.25) were run again with it.

Set up on Windows with an older version? Run `config --client <name> --dir "<desk folder>"` or `install --client <name> --dir "<desk folder>" --write --force` again to add the variable. Name your desk folder: `--force` writes it into `HANDOFF_DIR`. Your other settings stay.

| Client | Where it goes | `install` can write it | Evidence |
| --- | --- | --- | --- |
| Claude Code | `claude mcp add` (above) | no | verified, Windows |
| Gemini CLI | `~/.gemini/settings.json` | yes | verified: started and handshake completed (Gemini CLI 0.66.0, Windows; needs folder trust, else Gemini shows it Disabled) |
| OpenCode | `opencode.json` (project) or the global OpenCode config | no | verified: `opencode mcp list` showed it connected (1.19.5, Windows) |
| Kilo Code | `~/.config/kilo/kilo.jsonc` or `kilo.jsonc` / `.kilo/kilo.jsonc` in a project | no | verified with the Kilo CLI: `kilo mcp list` showed it connected (7.8.18, Windows); the editor extension was not run |
| Codex | `~/.codex/config.toml` | no | verified: `codex exec` started the server, completed the handshake and offered all 8 tools to a local stand-in model (0.166.0, Windows); Codex answering notes as the agent was not run |
| Grok Build | `~/.grok/config.toml`, or `.grok/config.toml` in a project | no | verified: `grok mcp list-tools` started the server from the printed block and listed its 10 tools, and in a real conversation it sent an item and read the stand-in's reply (2.0.25, Windows). In a project's `.grok/config.toml` the server starts only after you trust the folder: run `grok --trust` there once. Notes say `from: cursor`, because that is the name Grok Build gives servers in a conversation |
| Cursor | `~/.cursor/mcp.json` | yes | documented |
| Amp | `~/.config/amp/settings.json` (a workspace `.amp/settings.json` needs your approval in Amp) | yes | read back by `amp mcp list` (0.0.1793664053, Windows); that command does not start the server, and `amp mcp doctor` needs a login |
| LM Studio | `~/.lmstudio/mcp.json` | yes | documented |
| Claude Desktop | `claude_desktop_config.json` (Settings, Developer, Edit Config) | no | documented |
| Windsurf (Devin Desktop) | `~/.config/devin/mcp_config.json`, older `~/.codeium/windsurf/mcp_config.json` | no | documented |
| Junie CLI (JetBrains) | `~/.junie/mcp/mcp.json` or `.junie/mcp/mcp.json`, or a folder passed with `--mcp-location` | no | verified: started the server, completed the handshake and offered the tools to a local stand-in model (1468.30, Windows; the JetBrains IDEs were not run, and its JVM ignores HOME and USERPROFILE, so set `JUNIE_HOME` when testing) |
| Continue | `mcpServers:` in the `config.yaml` you pass to the CLI (`cn --config`), or `.continue/mcpServers/handoff.yaml` in the editor extension | no | verified with the Continue CLI: it started the server, completed the handshake and offered all 8 tools to a local stand-in model (1.5.47, Windows); the CLI did not read the folder file, and the editor extension was not run |
| Goose | `extensions:` in `config.yaml`, or Extensions, Add custom extension | no | verified: started the server, completed the handshake and offered the tools to a local stand-in model (1.57.0, Windows); the desktop app was not run |
| OpenClaw (as the agent that answers notes) | `openclaw mcp add handoff ...` (printed by `config --client openclaw`; see [openclaw.md](openclaw.md)) | no | documented: not run against a live Gateway |
| Cline, Roo Code, Amazon Q | see `config --client <name>` | no | documented |

"Documented" means the shape follows the client's own documentation and has not been run here. If one of them does not work for you, please open an issue with the client's name and version.

#### Not supported yet

These four are outside the supported set for now. The generator still prints a block for each, copied from the client's own documentation, but none has been run, so treat the block as a starting point and expect to adjust it. They stay here until someone can run the real client; nothing above promises more.

| Client | Where it goes (from its documentation) | Status |
| --- | --- | --- |
| Kiro | `~/.kiro/settings/mcp.json` or `.kiro/settings/mcp.json` (`install --client kiro` can write it) | not tested, not supported yet |
| Warp | Settings, Agents, MCP servers, + Add, then paste the JSON | not tested, not supported yet |
| JetBrains IDEs (AI Assistant) | Settings, Tools, AI Assistant, Model Context Protocol (MCP), Add. The JetBrains page shows `command` and `args`; `env` is the common MCP key | not tested, not supported yet (only the Junie CLI above was run) |
| Zed | `context_servers` in Zed's settings file | not tested, not supported yet |

### `install`: let handoff-desk edit the file

`npx -y @voyageurworks/handoff-desk install --client <name>` adds the handoff entry to the client's own settings file. It is careful because it changes a file outside this project:

- **Dry run by default.** It prints the file it would change and only the handoff entry, never the rest of the file. `--write` makes the change.
- It adds one entry and leaves the rest of the file as it was (other servers, other settings, the indentation and the line endings), makes a timestamped backup first (never over an earlier one), and writes through a temporary file. On macOS and Linux the file and its backup keep the file's permissions.
- It refuses what it cannot read exactly: comments or a trailing comma (so JSONC files), a link, a folder where the file should be. It stops if the file changes while it works.
- A `handoff` entry that is already there and differs is left alone unless you pass `--force`; then the command, the arguments and `HANDOFF_DIR` are updated and everything else in the entry, including secrets already in its `env`, is kept.
- It can edit Cursor, Gemini CLI, LM Studio, Amp and Kiro (Kiro is not supported yet, see above). For every other client it tells you to use `config`.

### Check your setup

`npx -y @voyageurworks/handoff-desk doctor` checks Node, the desk folder, `handoff.md`, git, and the email, Telegram and Slack settings, and says what to fix. It never prints a secret and never runs a `*_COMMAND` setting. `doctor --client cursor` reads the handoff entry's settings from that client's file (a terminal does not have the settings a client passes), and `doctor --ping` sends one clearly labelled test message to Telegram and Slack.

## Running from a clone (contributors)

Build it (`npm install && npm run build`, or `pnpm install && pnpm build`), then use `node` as the command and the absolute path to `dist/main.js` as the only argument, on every system (on Windows with forward slashes: `C:/Users/you/handoff-desk/dist/main.js`). A relative path breaks when the client starts from another folder.

## Check that it works

Ask the client: "List my handoff items." You should get an empty list on a new desk. Then follow the [quick start](../README.md#quick-start-5-minutes-no-real-agent-needed) to hand over a first item and let the stand-in answer it.
