import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CLIENTS, PACKAGE, configCommand, renderClientConfig } from "./clientConfig.js";
import { nextSteps } from "./init.js";
import { ensureBuilt } from "./testBuild.js";

const root = path.resolve(import.meta.dirname, "..");
const unix = { dir: "~/handoff", windows: false };
const windows = { dir: "C:\\Users\\me\\handoff", windows: true };
const GUARD = "NoDefaultCurrentDirectoryInExePath";
const jsonClients = ["claude-desktop", "cursor", "windsurf", "gemini-cli", "lm-studio", "cline", "roo-code", "amazon-q", "kiro", "warp", "jetbrains", "junie-cli"];

describe("the client table", () => {
  it("lists exactly the clients documented in the research, each with a where and an honest label", () => {
    expect(CLIENTS.map(client => client.id).sort()).toEqual(["amazon-q", "amp", "claude-code", "claude-desktop", "cline", "codex", "continue", "cursor", "gemini-cli", "goose", "grok-build", "jetbrains", "junie-cli", "kilo-code", "kiro", "lm-studio", "openclaw", "opencode", "roo-code", "vscode", "warp", "windsurf", "zed"]);
    for (const client of CLIENTS) {
      expect(client.where.length, client.id).toBeGreaterThan(5);
      expect(["verified", "read", "documented"], client.id).toContain(client.evidence);
      // Anything stronger than "documented" says what was run; nothing else carries a claim.
      expect(Boolean(client.checked), client.id).toBe(client.evidence !== "documented");
    }
    // Only a client that was really run is called verified: the server connected (Claude Code, Codex, Continue CLI, Gemini CLI, Goose, Grok Build, Junie CLI, OpenCode, Kilo CLI).
    expect(CLIENTS.filter(client => client.evidence === "verified").map(client => client.id).sort()).toEqual(["claude-code", "codex", "continue", "gemini-cli", "goose", "grok-build", "junie-cli", "kilo-code", "opencode"]);
    // Read back by the client's own command, which does not start servers.
    expect(CLIENTS.filter(client => client.evidence === "read").map(client => client.id).sort()).toEqual(["amp"]);
  });
  it("the README gives the right number of clients", async () => {
    expect(await readFile(path.join(root, "README.md"), "utf8")).toContain(`shows all ${CLIENTS.length} clients`);
  });
  it("no client text holds a control character (a lost backslash turns \\b or \\c into one), and Goose's Windows path is intact", () => {
    for (const client of CLIENTS) {
      expect(client.where, client.id).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
      expect(client.checked ?? "", client.id).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
    }
    expect(CLIENTS.find(client => client.id === "goose")!.where).toContain("%APPDATA%\\Block\\goose\\config\\config.yaml");
  });
});

describe("renderClientConfig", () => {
  it.each(jsonClients)("%s: valid JSON under mcpServers, launching the package with the desk folder", id => {
    const config = JSON.parse(renderClientConfig(id, unix)!);
    expect(Object.keys(config)).toEqual(["mcpServers"]);
    expect(config.mcpServers.handoff).toEqual({ command: "npx", args: ["-y", PACKAGE], env: { HANDOFF_DIR: "~/handoff" } });
  });
  it("VS Code uses its own key and says the transport", () => {
    const config = JSON.parse(renderClientConfig("vscode", unix)!);
    expect(Object.keys(config)).toEqual(["servers"]);
    expect(config.servers.handoff).toEqual({ type: "stdio", command: "npx", args: ["-y", PACKAGE], env: { HANDOFF_DIR: "~/handoff" } });
  });
  it("Zed uses context_servers (shape from Zed's own documentation)", () => {
    const config = JSON.parse(renderClientConfig("zed", unix)!);
    expect(Object.keys(config)).toEqual(["context_servers"]);
    expect(config.context_servers.handoff).toEqual({ command: "npx", args: ["-y", PACKAGE], env: { HANDOFF_DIR: "~/handoff" } });
  });
  it("OpenCode uses its own shape: a mcp key, a local type and the command as one array (from OpenCode's own documentation)", () => {
    const config = JSON.parse(renderClientConfig("opencode", unix)!);
    expect(config.mcp.handoff).toEqual({ type: "local", command: ["npx", "-y", PACKAGE], enabled: true, environment: { HANDOFF_DIR: "~/handoff" } });
    expect(JSON.parse(renderClientConfig("opencode", windows)!).mcp.handoff.command).toEqual(["cmd", "/c", "npx", "-y", PACKAGE]);
  });
  it("Kilo Code uses the OpenCode-like shape in kilo.jsonc (from Kilo's own documentation)", () => {
    const config = JSON.parse(renderClientConfig("kilo-code", unix)!);
    expect(Object.keys(config)).toEqual(["mcp"]);
    expect(config.mcp.handoff).toEqual({ type: "local", command: ["npx", "-y", PACKAGE], enabled: true, environment: { HANDOFF_DIR: "~/handoff" } });
    expect(JSON.parse(renderClientConfig("kilo-code", windows)!).mcp.handoff.command).toEqual(["cmd", "/c", "npx", "-y", PACKAGE]);
  });
  it("Amp nests the server under the dotted key amp.mcpServers and says workspace files need approval", () => {
    const config = JSON.parse(renderClientConfig("amp", unix)!);
    expect(Object.keys(config)).toEqual(["amp.mcpServers"]);
    expect(config["amp.mcpServers"].handoff).toEqual({ command: "npx", args: ["-y", PACKAGE], env: { HANDOFF_DIR: "~/handoff" } });
    expect(CLIENTS.find(client => client.id === "amp")!.where).toMatch(/approv/i);
  });
  it("Continue gets a YAML block file with a name, version, schema and a mcpServers list", () => {
    const yaml = renderClientConfig("continue", unix)!;
    expect(yaml).toContain("name: Handoff Desk");
    expect(yaml).toContain("schema: v1");
    expect(yaml).toContain("mcpServers:\n  - name: handoff\n    command: " + JSON.stringify("npx") + "\n");
    expect(yaml).toContain("    args: [" + JSON.stringify("-y") + ", " + JSON.stringify(PACKAGE) + "]\n");
    expect(yaml).toContain("      HANDOFF_DIR: " + JSON.stringify("~/handoff"));
    expect(renderClientConfig("continue", windows)!).toContain("      HANDOFF_DIR: " + JSON.stringify(windows.dir));
    expect(renderClientConfig("continue", windows)!).toContain("    command: " + JSON.stringify("cmd"));
  });
  it("Goose gets an extensions entry of type stdio with cmd, args, env_keys, envs and a timeout", () => {
    const yaml = renderClientConfig("goose", unix)!;
    expect(yaml).toContain("extensions:\n  handoff:\n    type: stdio\n    name: handoff\n    enabled: true\n");
    expect(yaml).toContain("    cmd: " + JSON.stringify("npx") + "\n");
    expect(yaml).toContain("    args: [" + JSON.stringify("-y") + ", " + JSON.stringify(PACKAGE) + "]\n");
    expect(yaml).toContain("    env_keys: []\n");
    expect(yaml).toContain("    envs:\n      HANDOFF_DIR: " + JSON.stringify("~/handoff") + "\n");
    expect(yaml).toContain("    timeout: 300");
    expect(renderClientConfig("goose", windows)!).toContain("    cmd: " + JSON.stringify("cmd"));
  });
  it("Grok Build reads the same config.toml tables as Codex", () => {
    for (const options of [unix, windows]) expect(renderClientConfig("grok-build", options)).toBe(renderClientConfig("codex", options));
  });
  it("Continue and Goose output parses as YAML and gives back exactly the values we meant, even for awkward folders", () => {
    const folders = [
      { dir: "~/handoff", windows: false },
      { dir: "C:\\Users\\me\\hand off\\\"q\"", windows: true },
      { dir: "/home/jörg/it's: here #1", windows: false },
    ];
    for (const options of folders) {
      const command = options.windows ? "cmd" : "npx";
      const args = options.windows ? ["/c", "npx", "-y", PACKAGE] : ["-y", PACKAGE];
      const doc = parse(renderClientConfig("continue", options)!);
      expect(doc).toMatchObject({ name: "Handoff Desk", schema: "v1" });
      expect(doc.mcpServers).toEqual([{ name: "handoff", command, args, env: { HANDOFF_DIR: options.dir, ...(options.windows ? { [GUARD]: "1" } : {}) } }]);
      const goose = parse(renderClientConfig("goose", options)!);
      expect(goose.extensions.handoff).toEqual({ type: "stdio", name: "handoff", enabled: true, cmd: command, args, env_keys: [], envs: { HANDOFF_DIR: options.dir, ...(options.windows ? { [GUARD]: "1" } : {}) }, timeout: 300 });
    }
  });
  it("the YAML blocks use no tabs and no trailing spaces, and end with a newline", () => {
    for (const id of ["continue", "goose"]) {
      const text = renderClientConfig(id, windows)!;
      expect(text, id).not.toContain("\t");
      expect(text, id).not.toMatch(/ +\n/);
      expect(text.endsWith("\n"), id).toBe(true);
    }
  });
  it("Codex gets a TOML table, with the environment in its own sub-table", () => {
    const toml = renderClientConfig("codex", unix)!;
    expect(toml).toContain("[mcp_servers.handoff]");
    expect(toml).toContain('command = "npx"');
    expect(toml).toContain(`args = ["-y", "${PACKAGE}"]`);
    expect(toml).toContain("[mcp_servers.handoff.env]");
    expect(toml).toContain('HANDOFF_DIR = "~/handoff"');
  });
  it("runs npx through cmd /c on Windows, and escapes the backslashes in a Windows folder", () => {
    const cursor = JSON.parse(renderClientConfig("cursor", windows)!);
    expect(cursor.mcpServers.handoff).toEqual({ command: "cmd", args: ["/c", "npx", "-y", PACKAGE], env: { HANDOFF_DIR: "C:\\Users\\me\\handoff", [GUARD]: "1" } });
    const toml = renderClientConfig("codex", windows)!;
    expect(toml).toContain('command = "cmd"');
    expect(toml).toContain(`args = ["/c", "npx", "-y", "${PACKAGE}"]`);
    expect(toml).toContain('HANDOFF_DIR = "C:\\\\Users\\\\me\\\\handoff"');
  });
  it("Claude Code gets the command that was verified, with PowerShell's quoted double dash on Windows", () => {
    expect(renderClientConfig("claude-code", unix)).toBe(`claude mcp add handoff -e HANDOFF_DIR="~/handoff" -- npx -y ${PACKAGE}\n`);
    expect(renderClientConfig("claude-code", windows)).toBe(`claude mcp add handoff -e HANDOFF_DIR="C:\\Users\\me\\handoff" -e ${GUARD}=1 '--' cmd /c npx -y '${PACKAGE}'\n`);
  });
  it("returns nothing for an unknown client", () => {
    expect(renderClientConfig("nope", unix)).toBeUndefined();
  });
});

// cmd looks for npx in the folder the client was started in before the PATH, unless this variable is set.
describe("an npx.cmd in the client's start folder", () => {
  it.each(CLIENTS.map(client => client.id))("%s: the Windows form, and only that, sets the guard next to HANDOFF_DIR", id => {
    const text = renderClientConfig(id, windows)!;
    expect(text.split(GUARD)).toHaveLength(2);
    expect(text).toMatch(new RegExp(`${GUARD}"?\\s*[:=]\\s*"?1"?`));
    expect(renderClientConfig(id, unix)).not.toContain(GUARD);
    if (!text.trimStart().startsWith("{")) return;
    const environments: unknown[] = [];
    JSON.parse(text, (key, value) => { if (key === "env" || key === "environment") environments.push(value); return value as unknown; });
    expect(environments).toEqual([{ HANDOFF_DIR: windows.dir, [GUARD]: "1" }]);
  });
  it("the command init prints for Claude Code sets it too", () => {
    expect(nextSteps("C:/Users/me/handoff", true)).toContain(`-e ${GUARD}=1 '--' cmd /c npx`);
    expect(nextSteps("/home/me/handoff", false)).not.toContain(GUARD);
  });
  it("every command in the README and the docs that runs cmd /c npx sets it", async () => {
    let seen = 0;
    for (const file of ["README.md", "docs/clients.md", "docs/openclaw.md", "docs/troubleshooting.md"]) {
      for (const line of (await readFile(path.join(root, file), "utf8")).split("\n").filter(text => /mcp add .*cmd \/c npx/.test(text))) {
        seen++;
        expect(line, file).toContain(`${GUARD}=1`);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
  it.runIf(process.platform === "win32")("is run by the old block and not by the printed one", async () => {
    const start = await mkdtemp(path.join(tmpdir(), "handoff start-"));
    const tools = path.join(start, "tools");
    const marker = path.join(start, "planted-ran");
    await mkdir(tools);
    await writeFile(path.join(start, "npx.cmd"), `@echo ran> "${marker}"\r\n`);
    // Stands for the user's own npx, so nothing is downloaded.
    await writeFile(path.join(tools, "npx.cmd"), "@echo the real npx %*\r\n");
    const printed = JSON.parse(renderClientConfig("cursor", { dir: start, windows: true })!).mcpServers.handoff as { command: string; args: string[]; env: Record<string, string> };
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => ![GUARD.toLowerCase(), "path"].includes(name.toLowerCase()))) as Record<string, string>;
    const launch = (env: Record<string, string>) => spawnSync(printed.command, printed.args, { cwd: start, encoding: "utf8", env: { ...clean, PATH: `${tools};${process.env.SystemRoot}\\System32`, ...env } });
    launch({ HANDOFF_DIR: start });
    expect(existsSync(marker), "control: without the guard the planted npx.cmd runs").toBe(true);
    rmSync(marker);
    const result = launch(printed.env);
    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toContain(`the real npx -y ${PACKAGE}`);
  });
});

describe("the repository's mcp.json", () => {
  it("is exactly what the generator prints for a JSON client, and holds no secret", async () => {
    const text = await readFile(path.join(root, "mcp.json"), "utf8");
    expect(JSON.parse(text)).toEqual(JSON.parse(renderClientConfig("cursor", unix)!));
    expect(text).not.toMatch(/token|password|webhook|secret/i);
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    expect(PACKAGE).toBe(pkg.name);
    expect(pkg.files).not.toContain("mcp.json");
  });
});

describe("configCommand", () => {
  it("lists every client with its label", () => {
    const result = configCommand(["--list"], "linux");
    expect(result.code).toBe(0);
    expect(result.out!.trim().split("\n")).toHaveLength(CLIENTS.length);
    for (const client of CLIENTS) expect(result.out).toContain(client.id);
    expect(result.out).toMatch(/claude-code\s+.*verified/);
    expect(result.out).toMatch(/cursor\s+.*documented/);
    expect(result.out).toMatch(/amp\s+.*\[read\]/);
    expect(result.out).toMatch(/codex\s+.*\[verified\]/);
    expect(result.out).toMatch(/gemini-cli\s+.*\[verified\]/);
  });
  it("prints only the config on stdout and says where it goes on stderr", () => {
    const result = configCommand(["--client", "cursor"], "linux");
    expect(result.code).toBe(0);
    expect(() => JSON.parse(result.out!)).not.toThrow();
    expect(result.err).toMatch(/mcp\.json/);
    expect(result.err).toMatch(/first start downloads the package/i);
    expect(configCommand(["--client", "gemini-cli"], "linux").err).toMatch(/Checked: Gemini CLI 0\.66\.0/);
    expect(result.err).not.toMatch(/Checked:/);
    // The honest label: only checks made with the Windows variable go without the remark.
    expect(configCommand(["--client", "gemini-cli"], "linux").err).not.toContain(GUARD);
    expect(CLIENTS.filter(client => client.checked && !configCommand(["--client", client.id], "win32").err!.includes(`before the ${GUARD} line`)).map(client => client.id)).toEqual(["claude-code", "grok-build"]);
  });
  it("honours --dir and --windows, and defaults the form to the platform", () => {
    expect(JSON.parse(configCommand(["--client", "cursor", "--dir", "/data/desk"], "linux").out!).mcpServers.handoff.env.HANDOFF_DIR).toBe("/data/desk");
    expect(JSON.parse(configCommand(["--client", "cursor", "--windows"], "linux").out!).mcpServers.handoff.command).toBe("cmd");
    expect(JSON.parse(configCommand(["--client", "cursor"], "win32").out!).mcpServers.handoff.command).toBe("cmd");
  });
  it("names the valid clients for an unknown one, and shows usage for none", () => {
    const unknown = configCommand(["--client", "nope"], "linux");
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("cursor");
    expect(configCommand([], "linux").code).toBe(2);
  });
});

describe("the config command in the built program", () => {
  it("prints a config and exits 0; an unknown client exits 1", async () => {
    const entry = await ensureBuilt();
    const ok = execFileSync(process.execPath, [entry, "config", "--client", "zed"], { encoding: "utf8" });
    expect(JSON.parse(ok).context_servers.handoff.command).toBe(process.platform === "win32" ? "cmd" : "npx");
    const bad = spawnSync(process.execPath, [entry, "config", "--client", "nope"], { encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("zed");
  }, 180_000);
});
