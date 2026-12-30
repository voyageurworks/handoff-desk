/**
 * `handoff-desk config --client <name>`: the settings block for each MCP client, from one table.
 *
 * Most clients take the same JSON under `mcpServers`; a few differ (VS Code `servers`, Zed `context_servers`, Codex and Grok Build TOML), and
 * Windows needs `npx` run through `cmd /c`, with a variable that keeps cmd from running an npx.cmd out of the folder the client was
 * started in. `evidence` is honest: "verified" means the exact output was run against the real
 * client and it started the server; "read" means the client's own command read the output back correctly but does not start
 * servers; "documented" means the shape comes from the client's own documentation and was not run here. `checked` says exactly
 * what was run (client version, system, command).
 * See docs/projects/handoff-mcp/agent-platform-research.md in the maintainers' notes for sources and dates.
 */
import { deskPath } from "./config.js";

export const PACKAGE = "@voyageurworks/handoff-desk";

/** `sync`: the desk must sync through git (a cloud agent), so one that does not is an error instead of a folder nobody reads. */
export type ClientOptions = { dir: string; windows: boolean; sync?: boolean };
export type ClientSpec = {
  id: string;
  name: string;
  evidence: "verified" | "read" | "documented";
  /** What was run for "verified" and "read": the client version, the system and the command. */
  checked?: string;
  /** The check was run (again) with the Windows variable above, which was added in 1.2.7; without this the output says it was not. */
  checkedWithGuard?: true;
  /** Where the text goes, in words. Printed on stderr so stdout stays pasteable. */
  where: string;
  render(options: ClientOptions): string;
  /**
   * Set only for a client whose user settings file is strict JSON in a documented place under the home folder; `handoff-desk
   * install` edits exactly that file and key (see install.ts). Every other client is config-only.
   */
  install?: { file: string[]; key: string };
};

const launch = ({ windows }: ClientOptions) => (windows ? { command: "cmd", args: ["/c", "npx", "-y", PACKAGE] } : { command: "npx", args: ["-y", PACKAGE] });
const GUARD = "NoDefaultCurrentDirectoryInExePath";
const environment = ({ dir, windows, sync }: ClientOptions): Record<string, string> => ({ HANDOFF_DIR: dir, ...(sync ? { HANDOFF_SYNC: "git" } : {}), ...(windows ? { [GUARD]: "1" } : {}) });
const entry = (options: ClientOptions) => ({ ...launch(options), env: environment(options) });
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const under = (key: string) => (options: ClientOptions) => json({ [key]: { handoff: entry(options) } });
// A JSON string is a valid TOML basic string for the text used here (escapes backslashes and quotes the same way).
const toml = (value: string) => JSON.stringify(value);
// Likewise a valid YAML double-quoted string, so the YAML blocks below never need a YAML library.
const yamlString = (value: string) => JSON.stringify(value);
const yamlList = (values: string[]) => `[${values.map(yamlString).join(", ")}]`;
// OpenCode and Kilo Code share one shape: a `mcp` key, a local type, the command as one array and an `environment` key.
const localEntry = (options: ClientOptions) => ({ type: "local", command: [launch(options).command, ...launch(options).args], enabled: true, environment: environment(options) });

/** The environment as lines of TOML or YAML. */
const environmentLines = (options: ClientOptions, line: (name: string, value: string) => string) => Object.entries(environment(options)).map(([name, value]) => line(name, value));

// Codex and Grok Build read the same two TOML tables from their config.toml.
const serverTables = (options: ClientOptions) => {
  const { command, args } = launch(options);
  return `[mcp_servers.handoff]\ncommand = ${toml(command)}\nargs = [${args.map(toml).join(", ")}]\n\n[mcp_servers.handoff.env]\n${environmentLines(options, (name, value) => `${name} = ${toml(value)}\n`).join("")}`;
};

/** The clients whose settings are a command to type, not a block for a file. */
const TYPED = ["claude-code", "openclaw"];

/** The two Windows shells need different lines; every other system takes one. */
export const perShell = (windows: boolean, line: string, gitBash: string): string[] => windows ? ["In PowerShell:", `  ${line}`, "In Git Bash:", `  ${gitBash}`] : [line];
export const NPX_CMD_TIP = "If PowerShell says that running scripts is disabled on this system, type npx.cmd instead of npx (and claude.cmd instead of claude).";

/** Git Bash turns an argument that is just /c into C:/ before the program sees it, and the client then stores a server that can't start. This variable stops that for one line. */
export const gitBashLine = (client: ClientSpec, options: ClientOptions) => `MSYS_NO_PATHCONV=1 ${client.render({ ...options, dir: options.dir.replaceAll("\\", "/") }).trimEnd()}`;

/** The client's settings as setup prints them: one block, or one line for each Windows shell. */
export const settingsLines = (client: ClientSpec, options: ClientOptions): string[] => TYPED.includes(client.id) ? perShell(options.windows, client.render(options).trimEnd(), gitBashLine(client, options)) : client.render(options).trimEnd().split("\n");

/** One handoff-desk command that reads this desk, for each shell. */
export const withDesk = (dir: string, windows: boolean, command: string, sync = false): string[] => {
  const shell = `HANDOFF_DIR="${dir}" ${sync ? "HANDOFF_SYNC=git " : ""}npx -y ${PACKAGE} ${command}`;
  return perShell(windows, windows ? `$env:HANDOFF_DIR = "${dir}"; ${sync ? '$env:HANDOFF_SYNC = "git"; ' : ""}npx -y ${PACKAGE} ${command}` : shell, shell);
};

export const CLIENTS: ClientSpec[] = [
  {
    id: "claude-code", name: "Claude Code", evidence: "verified", checkedWithGuard: true, checked: "Claude Code 2.1 on Windows 11 (claude mcp add, then the server connected); macOS and Linux not run.",
    where: "Run this command in a terminal, in the project you want it for. For all your projects, put `--scope user` after `claude mcp add`. Verified on Windows (PowerShell, with the quoted double dash and cmd /c); the macOS and Linux form follows Claude Code's documented syntax and was not run here.",
    render: options => options.windows
      ? `claude mcp add handoff -e HANDOFF_DIR="${options.dir}"${options.sync ? " -e HANDOFF_SYNC=git" : ""} -e ${GUARD}=1 '--' cmd /c npx -y '${PACKAGE}'\n`
      : `claude mcp add handoff -e HANDOFF_DIR="${options.dir}"${options.sync ? " -e HANDOFF_SYNC=git" : ""} -- npx -y ${PACKAGE}\n`,
  },
  {
    id: "openclaw", name: "OpenClaw (the agent that answers notes)", evidence: "documented",
    where: "Run this command in a terminal on the computer that runs the OpenClaw Gateway, then `openclaw mcp doctor handoff --probe`. OpenClaw runs the server itself, so HANDOFF_DIR must be a folder on THAT computer (for a desk shared with another computer, a clone of the private repository: https://github.com/voyageurworks/handoff-desk/blob/main/docs/cloud-agents.md). To expose only the answering tools, add --include 'handoff_pending,handoff_answer,handoff_capabilities'. See https://github.com/voyageurworks/handoff-desk/blob/main/docs/openclaw.md.",
    render: options => {
      const { command, args } = launch(options);
      return `openclaw mcp add handoff --command ${command} ${args.map(arg => `--arg ${arg.includes("@") ? `'${arg}'` : arg}`).join(" ")} --connect-timeout 60 --timeout 60 --env HANDOFF_DIR="${options.dir}"${options.sync ? " --env HANDOFF_SYNC=git" : ""}${options.windows ? ` --env ${GUARD}=1` : ""}\n`;
    },
  },
  { id: "claude-desktop", name: "Claude Desktop", evidence: "documented", where: "claude_desktop_config.json (Settings, Developer, Edit Config). Local servers only; restart the app.", render: under("mcpServers") },
  { id: "cursor", name: "Cursor", evidence: "documented", where: "~/.cursor/mcp.json for all projects, or .cursor/mcp.json in one project.", render: under("mcpServers"), install: { file: [".cursor", "mcp.json"], key: "mcpServers" } },
  {
    id: "vscode", name: "VS Code (GitHub Copilot agent mode)", evidence: "documented",
    where: "Command palette: MCP: Open User Configuration (mcp.json), or .vscode/mcp.json in one project. VS Code's key is `servers`.",
    render: options => json({ servers: { handoff: { type: "stdio", ...entry(options) } } }),
  },
  { id: "windsurf", name: "Windsurf (Devin Desktop)", evidence: "documented", where: "~/.config/devin/mcp_config.json (Windows %APPDATA%\\devin\\mcp_config.json); older versions: ~/.codeium/windsurf/mcp_config.json.", render: under("mcpServers") },
  { id: "gemini-cli", name: "Gemini CLI", evidence: "verified", checked: "Gemini CLI 0.66.0 on Windows 11: `gemini mcp list` showed the server connected. A wrapper log shows Gemini started it and completed the initialize handshake (this command does not list tools). Folder trust was turned off in a throwaway home, because Gemini otherwise reports the server Disabled; macOS and Linux not run.", where: "~/.gemini/settings.json for all projects, or .gemini/settings.json in one project.", render: under("mcpServers"), install: { file: [".gemini", "settings.json"], key: "mcpServers" } },
  {
    id: "codex", name: "Codex (CLI and IDE)", evidence: "verified", checked: "Codex 0.166.0 on Windows 11, in a throwaway home with a local stand-in model: `codex exec` started the server from a config.toml in this shape, initialize and tools/list completed, and all 8 handoff_ tools were offered to the model (`codex mcp get` also reads the file back correctly). Codex answering notes as the agent was not run.",
    where: "~/.codex/config.toml (or .codex/config.toml in a trusted project), or `codex mcp add handoff -- <command>`.",
    render: serverTables,
  },
  {
    id: "grok-build", name: "Grok Build", evidence: "verified", checkedWithGuard: true, checked: "Grok Build 2.0.25 on Windows 11, in a throwaway home: `grok mcp list-tools handoff` started the server from a config.toml with exactly this block and listed its 10 tools. In a real conversation Grok Build then sent an item and read the stand-in's reply. In one project's .grok/config.toml the server starts only after you trust the folder (`grok --trust`). Notes say `from: cursor`, the name Grok Build gives servers in a conversation. macOS and Linux not run.",
    where: "~/.grok/config.toml (or .grok/config.toml in one project), or `grok mcp add handoff --env HANDOFF_DIR=<folder> -- <command>`.",
    render: serverTables,
  },
  { id: "lm-studio", name: "LM Studio", evidence: "documented", where: "~/.lmstudio/mcp.json (Program tab, Install, Edit mcp.json).", render: under("mcpServers"), install: { file: [".lmstudio", "mcp.json"], key: "mcpServers" } },
  { id: "cline", name: "Cline", evidence: "documented", where: "cline_mcp_settings.json (MCP Servers icon, Configure tab, Configure MCP Servers).", render: under("mcpServers") },
  { id: "roo-code", name: "Roo Code", evidence: "documented", where: "MCP settings, Edit Global MCP, or .roo/mcp.json in one project (the project file wins).", render: under("mcpServers") },
  {
    id: "opencode", name: "OpenCode", evidence: "verified", checked: "OpenCode 1.19.5 on Windows 11: `opencode mcp list` showed the server connected, and a wrapper log shows it started the server, completed the handshake and requested its tools; macOS and Linux not run.",
    where: "opencode.json or opencode.jsonc (your project root or your global OpenCode config). OpenCode's key is `mcp`, a local server's command is one array, and the environment key is `environment`.",
    render: options => json({ $schema: "https://opencode.ai/config.json", mcp: { handoff: localEntry(options) } }),
  },
  {
    id: "kilo-code", name: "Kilo Code", evidence: "verified", checked: "Kilo CLI 7.8.18 on Windows 11, reading $XDG_CONFIG_HOME/kilo/kilo.jsonc: `kilo mcp list` showed the server connected, and a wrapper log shows it started the server, completed the handshake and requested its tools; the editor extension was not run.",
    where: "kilo.jsonc: ~/.config/kilo/kilo.jsonc for every project, or kilo.jsonc (or .kilo/kilo.jsonc) in one project; the project file wins. Kilo's key is `mcp`; merge it into the file if it already has one. The settings screen (Agent Behaviour, MCP Servers) edits the same file.",
    render: options => json({ mcp: { handoff: localEntry(options) } }),
  },
  {
    id: "kiro", name: "Kiro", evidence: "documented",
    where: "~/.kiro/settings/mcp.json for every workspace, or .kiro/settings/mcp.json in one workspace (the workspace file wins). Kiro also accepts disabled, autoApprove and disabledTools per server; none is needed here.",
    render: under("mcpServers"),
    install: { file: [".kiro", "settings", "mcp.json"], key: "mcpServers" },
  },
  {
    id: "amp", name: "Amp", evidence: "read",
    checked: "Amp CLI 0.0.1793664053 on Windows 11 (npm package @ampcode/cli): `amp mcp list` read the amp.mcpServers entry from ~/.config/amp/settings.json and listed it; that command does not start servers, and `amp mcp doctor` needs a login, so the handshake was not run.",
    where: "~/.config/amp/settings.json for every project (no approval needed), or .amp/settings.json in one project (Amp asks you to approve a workspace server the first time). Merge the amp.mcpServers key into the file if it already has one.",
    render: options => json({ "amp.mcpServers": { handoff: entry(options) } }),
    install: { file: [".config", "amp", "settings.json"], key: "amp.mcpServers" },
  },
  {
    id: "warp", name: "Warp", evidence: "documented",
    where: "Warp, Settings, Agents, MCP servers, + Add, then paste this JSON (Warp adds every server in it). Warp starts the command itself and stops it when it exits.",
    render: under("mcpServers"),
  },
  {
    id: "junie-cli", name: "Junie CLI (JetBrains)", evidence: "verified", checked: "Junie CLI 1468.30 on Windows 11 (the official release zip, in a throwaway folder; its JVM ignores the home-folder variables, so JUNIE_HOME was set) with this mcpServers JSON in a folder passed with --mcp-location and a local stand-in model: the server started, initialize and tools/list completed, and the tools were offered to the model. The default folders and the JetBrains IDEs were not run.",
    where: "~/.junie/mcp/mcp.json for every project, or .junie/mcp/mcp.json in one project (the file Junie in the JetBrains IDEs reads too). For a one-off run, put it in a folder and pass --mcp-location <folder>.",
    render: under("mcpServers"),
  },
  {
    id: "jetbrains", name: "JetBrains AI Assistant", evidence: "documented",
    where: "Settings, Tools, AI Assistant, Model Context Protocol (MCP), Add, then paste this JSON as the configuration and pick the server level (global or this project). JetBrains' documentation shows command and args; env is the common MCP key and is included so the desk folder reaches the server, so check the server starts and use npx -y @voyageurworks/handoff-desk doctor if it does not.",
    render: under("mcpServers"),
  },
  {
    id: "continue", name: "Continue", evidence: "verified",
    checked: "Continue CLI 1.5.47 on Windows 11, with the mcpServers block below inside a local config.yaml and a local stand-in model: the server started, initialize and tools/list completed, and all 8 handoff_ tools were offered to the model. The CLI did not load the .continue/mcpServers folder file, and the editor extension was not run.",
    where: "In the editor extension: a new file .continue/mcpServers/handoff.yaml in your workspace (or the same folder under your home folder); Continue reads every YAML file in that folder. In the Continue CLI (cn): paste the mcpServers list below into the config.yaml you pass with --config (the CLI did not read the folder file when tested).",
    render: options => {
      const { command, args } = launch(options);
      return ["name: Handoff Desk", "version: 0.0.1", "schema: v1", "mcpServers:", "  - name: handoff", `    command: ${yamlString(command)}`, `    args: ${yamlList(args)}`, "    env:", ...environmentLines(options, (name, value) => `      ${name}: ${yamlString(value)}`), ""].join("\n");
    },
  },
  {
    id: "goose", name: "Goose", evidence: "verified", checked: "Goose 1.57.0 on Windows 11 (the official release zip, in a throwaway folder with GOOSE_PATH_ROOT set) with this extension block in config.yaml and a local stand-in model: the server started, initialize and tools/list completed, and the tools were offered to the model as handoff__handoff_*. The desktop app was not run.",
    where: "Under the `extensions:` key in Goose's config.yaml (Windows %APPDATA%\\Block\\goose\\config\\config.yaml; macOS and Linux ~/.config/goose/config.yaml), or add the same values in the app: Extensions, Add custom extension, Command-line extension. Merge the handoff entry into the existing extensions key.",
    render: options => {
      const { command, args } = launch(options);
      return ["extensions:", "  handoff:", "    type: stdio", "    name: handoff", "    enabled: true", `    cmd: ${yamlString(command)}`, `    args: ${yamlList(args)}`, "    env_keys: []", "    envs:", ...environmentLines(options, (name, value) => `      ${name}: ${yamlString(value)}`), "    timeout: 300", ""].join("\n");
    },
  },
  { id: "amazon-q", name: "Amazon Q Developer", evidence: "documented", where: "~/.aws/amazonq/default.json (or .amazonq/default.json in one project); the older mcp.json files are still read.", render: under("mcpServers") },
  {
    id: "zed", name: "Zed", evidence: "documented",
    where: "Zed settings file (command palette: zed: open settings file). Zed's key is `context_servers`.",
    render: options => json({ context_servers: { handoff: entry(options) } }),
  },
];

export function renderClientConfig(id: string, options: ClientOptions): string | undefined {
  return CLIENTS.find(client => client.id === id)?.render(options);
}

const USAGE = `Usage: npx -y ${PACKAGE} config --client <name> [--dir <desk folder>] [--windows]\n       npx -y ${PACKAGE} config --list`;

/** The `config` command, pure so it can be tested: what to print on stdout, what on stderr, and the exit code. */
export function configCommand(args: string[], platform: string = process.platform, defaultDir = "~/handoff"): { out?: string; err?: string; code: number } {
  if (args.includes("--list")) {
    const width = Math.max(...CLIENTS.map(client => client.id.length));
    return { out: `${CLIENTS.map(client => `${client.id.padEnd(width)}  ${client.name}  [${client.evidence}]`).join("\n")}\n`, code: 0 };
  }
  const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  const id = value("--client");
  if (!id) return { err: USAGE, code: 2 };
  const client = CLIENTS.find(candidate => candidate.id === id);
  if (!client) return { err: `Unknown client "${id}". Choose one of: ${CLIENTS.map(candidate => candidate.id).join(", ")}.`, code: 1 };
  const windows = args.includes("--windows") || platform === "win32";
  const options = { dir: deskPath(value("--dir") ?? defaultDir, windows), windows };
  const checked = client.checked ? `\nChecked: ${client.checked}${options.windows && !client.checkedWithGuard ? ` That was before the ${GUARD} line was added.` : ""}` : "";
  const shells = options.windows && TYPED.includes(client.id) ? `\nThe line above is for PowerShell. In Git Bash use this one:\n  ${gitBashLine(client, options)}` : "";
  return { out: client.render(options), err: `Desk folder: ${options.dir}\n${client.name} [${client.evidence}]: ${client.where}${checked}${shells}\nThe first start downloads the package; if the client reports a timeout, run \`npx -y ${PACKAGE} config --list\` once and restart the client.`, code: 0 };
}
