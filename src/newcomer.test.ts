import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLIENTS, configCommand } from "./clientConfig.js";
import { loadConfig } from "./config.js";
import { runDoctor } from "./doctor.js";
import { nextSteps } from "./init.js";
import { installClient } from "./install.js";
import { buildServer } from "./server.js";
import { AGENTS, SETUP_PROMPT, setupCommand, setupSteps } from "./setup.js";
import { detectSync } from "./sync.js";
import { ensureBuilt } from "./testBuild.js";
import { makeRemote, sh } from "./testRepos.js";

/** What a first-time user types, reads and copies, on every system and shell. */
const root = path.resolve(import.meta.dirname, "..");
const PACKAGE = "@voyageurworks/handoff-desk";
const temp = (name: string) => mkdtemp(path.join(tmpdir(), `handoff ${name}-`));
const lines = (text: string) => text.split("\n").map(line => line.trim());

const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const hasGitBash = process.platform === "win32" && spawnSync(GIT_BASH, ["-c", "true"]).status === 0;

describe("the printed lines say which Windows shell they are for", () => {
  const add = `claude mcp add handoff -e HANDOFF_DIR="C:/my desk" -e NoDefaultCurrentDirectoryInExePath=1 '--' cmd /c npx -y '${PACKAGE}'`;
  const doctor = `npx -y ${PACKAGE} doctor`;
  it.each([
    ["init", () => nextSteps("C:/my desk", true)],
    ["setup", () => setupSteps({ client: "claude-code", agent: "local", dir: "C:/my desk", windows: true })],
  ])("%s: PowerShell and Git Bash, for adding the server and for doctor", (_name, print) => {
    const text = lines(print());
    const at = (line: string) => { expect(text).toContain(line); return text[text.indexOf(line) - 1]; };
    expect(at(add)).toBe("In PowerShell:");
    expect(at(`MSYS_NO_PATHCONV=1 ${add}`)).toBe("In Git Bash:");
    expect(at(`$env:HANDOFF_DIR = "C:/my desk"; ${doctor}`)).toBe("In PowerShell:");
    expect(at(`HANDOFF_DIR="C:/my desk" ${doctor}`)).toBe("In Git Bash:");
    expect(text.join(" ")).toMatch(/npx\.cmd instead of npx/);
  });
  it.each(["claude-code", "openclaw"])("config --client %s: the note gives the Git Bash line", client => {
    const { out, err } = configCommand(["--client", client, "--dir", "C:\\my desk"], "win32");
    expect(err).toContain("for PowerShell");
    expect(lines(err!)).toContain(`MSYS_NO_PATHCONV=1 ${out!.trim().replace("C:\\my desk", "C:/my desk")}`);
    expect(configCommand(["--client", client], "linux").err).not.toMatch(/Git Bash/);
  });
  it("the setup prompt tells the assistant to take the line for its own shell", () => {
    expect(SETUP_PROMPT).toMatch(/PowerShell or Git Bash/);
  });
  // Git Bash turns an argument that is just /c into C:/, and the client then stored a server that can't start.
  it.runIf(hasGitBash)("in the real Git Bash the printed line hands claude exactly what the PowerShell line means", async () => {
    const bin = await temp("stub");
    await writeFile(path.join(bin, "args.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
    await writeFile(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath.replaceAll("\\", "/")}" "${path.join(bin, "args.mjs").replaceAll("\\", "/")}" "$@"\n`);
    await chmod(path.join(bin, "claude"), 0o755);
    const run = (line: string) => JSON.parse(spawnSync(GIT_BASH, ["-c", `PATH="$(cygpath -u "$STUB"):$PATH"; ${line}`], { encoding: "utf8", env: { ...process.env, STUB: bin } }).stdout) as string[];
    const wanted = ["mcp", "add", "handoff", "-e", "HANDOFF_DIR=C:/my desk", "-e", "NoDefaultCurrentDirectoryInExePath=1", "--", "cmd", "/c", "npx", "-y", PACKAGE];
    expect(run(add), "control: the PowerShell line is broken here").not.toEqual(wanted);
    expect(run(lines(nextSteps("C:/my desk", true)).find(line => line.startsWith("MSYS_NO_PATHCONV=1 claude"))!)).toEqual(wanted);
  });
});

describe("the README quick start and init", () => {
  it("give the same commands: same server name, stand-in and clean-up", async () => {
    const readme = lines(await readFile(path.join(root, "README.md"), "utf8")).slice(0, 130);
    const command = /^(MSYS_NO_PATHCONV=1 )?(claude mcp|HANDOFF_DIR=|\$env:HANDOFF_DIR)/;
    // Git Bash hands on "$HOME" as /c/Users/..., so with conversion off the tilde form is used; handoff-desk expands it.
    const wanted = [...lines(nextSteps("$HOME/handoff-demo", false)), ...lines(nextSteps("$HOME/handoff-demo", true)).filter(line => !line.startsWith("MSYS")), ...lines(nextSteps("~/handoff-demo", true)).filter(line => line.startsWith("MSYS"))].filter(line => command.test(line) && !line.endsWith("doctor"));
    expect(wanted.some(line => line.endsWith("stand-in"))).toBe(true);
    expect(wanted).toContain("claude mcp remove handoff");
    for (const line of wanted) expect(readme, line).toContain(line);
    expect(readme.join("\n")).toMatch(/npx\.cmd/);
    expect(readme.join("\n")).not.toMatch(/mcp (add|remove) handoff-demo/);
  });
});

/** Runs the built program as a newcomer would: from some folder, with a throwaway home. */
async function program(args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
  const home = await temp("home");
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("HANDOFF_"))) as Record<string, string>;
  const result = spawnSync(process.execPath, [await ensureBuilt(), ...args], { cwd: options.cwd ?? home, encoding: "utf8", timeout: 60_000, env: { ...clean, HOME: home, USERPROFILE: home, ...options.env } });
  return { ...result, home };
}
const deskIn = (json: string) => (JSON.parse(json) as { mcpServers: { handoff: { env: { HANDOFF_DIR: string } } } }).mcpServers.handoff.env.HANDOFF_DIR;

describe("config and install write the desk the person just made", () => {
  it("HANDOFF_DIR is the default, --dir wins, and the folder is named", async () => {
    const desk = path.join(await temp("mine"), "my desk");
    const config = await program(["config", "--client", "cursor"], { env: { HANDOFF_DIR: desk } });
    expect(deskIn(config.stdout)).toBe(desk);
    expect(config.stderr).toContain(`Desk folder: ${desk}`);
    const install = await program(["install", "--client", "cursor", "--write"], { env: { HANDOFF_DIR: desk } });
    expect(install.stdout).toContain(`Desk folder: ${desk}`);
    expect(deskIn(await readFile(path.join(install.home, ".cursor", "mcp.json"), "utf8"))).toBe(desk);
    const other = path.join(desk, "other");
    expect(deskIn((await program(["config", "--client", "cursor", "--dir", other], { env: { HANDOFF_DIR: desk } })).stdout)).toBe(other);
    const plain = await program(["config", "--client", "cursor"]);
    expect(deskIn(plain.stdout)).toBe(path.join(plain.home, "handoff"));
  }, 180_000);
});

describe("a relative desk folder", () => {
  it("is written as a full path by init, setup, config and install", async () => {
    // The temp folder of macOS is a link (/var is /private/var), and a program started there sees the real path.
    const cwd = realpathSync(await temp("project"));
    const full = path.join(cwd, "desk");
    const shown = full.replaceAll("\\", "/");
    expect((await program(["init", "desk"], { cwd })).stdout).toContain(`HANDOFF_DIR="${shown}"`);
    expect((await program(["setup", "--client", "claude-code", "--dir", "desk"], { cwd })).stdout).toContain(`HANDOFF_DIR="${shown}"`);
    expect(deskIn((await program(["config", "--client", "cursor", "--dir", "desk"], { cwd })).stdout)).toBe(full);
    const install = await program(["install", "--client", "cursor", "--dir", "desk", "--write"], { cwd });
    expect(deskIn(await readFile(path.join(install.home, ".cursor", "mcp.json"), "utf8"))).toBe(full);
  }, 180_000);
  it("setup takes ~ for the home folder, also when the shell left it as it is", async () => {
    const result = await program(["setup", "--dir", "~/desk"]);
    expect(existsSync(path.join(result.home, "desk", "Desk"))).toBe(true);
    expect(existsSync(path.join(result.home, "~"))).toBe(false);
  }, 180_000);
  it("a folder for a Windows computer, asked for on another system, is left as it was typed", () => {
    const other = process.platform === "win32" ? "linux" : "win32";
    const dir = process.platform === "win32" ? "/data/desk" : "C:\\data\\desk";
    expect(deskIn(configCommand(["--client", "cursor", "--dir", dir], other).out!)).toBe(dir);
  });
  it("doctor warns about it", async () => {
    const env = { HANDOFF_DIR: "some/desk", HANDOFF_SYNC: "off", HANDOFF_STATE_DIR: await temp("state") };
    expect((await runDoctor({ env })).checks).toContainEqual({ name: "Setting", status: "warn", detail: expect.stringMatching(/HANDOFF_DIR is a relative path.*full path/) as string });
    expect((await runDoctor({ env: { ...env, HANDOFF_DIR: "~/handoff-not-there" } })).checks.filter(check => check.name === "Setting")).toEqual([]);
  });
});

describe("init with an option instead of a folder", () => {
  it.each([["--help", 0], ["-h", 0], ["--force", 2]] as Array<[string, number]>)("%s prints the usage and creates nothing", async (flag, code) => {
    const result = await program(["init", flag]);
    expect(result.status).toBe(code);
    expect(code ? result.stderr : result.stdout).toMatch(/Usage: .*init/);
    expect(existsSync(path.join(result.home, flag))).toBe(false);
  }, 180_000);
});

describe("install over an entry that differs", () => {
  it("says that --force changes the desk folder too", async () => {
    const home = await temp("home");
    await mkdir(path.join(home, ".cursor"));
    await writeFile(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { handoff: { command: "npx", args: ["-y", PACKAGE], env: { HANDOFF_DIR: "/old" } } } }));
    const result = await installClient("cursor", { home, dir: "/new", windows: false, write: true, force: false });
    expect(result.message).toMatch(/--force to update the command, the arguments and the desk folder \(HANDOFF_DIR becomes \/new\)/);
    expect(result.message).not.toMatch(/including the values in its env, is kept/);
  });
});

describe("a mistyped desk folder", () => {
  it("the stand-in stops and says so", async () => {
    const missing = path.join(await temp("typo"), "hanndoff");
    const result = await program(["stand-in", "--once"], { env: { HANDOFF_DIR: missing } });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/does not exist.*init/s);
    expect(result.stdout).toBe("");
    expect(existsSync(missing)).toBe(false);
  }, 180_000);
  it("handoff_send still creates it, and warns that it did, once", async () => {
    const missing = path.join(await temp("typo"), "hanndoff");
    const server = buildServer(loadConfig({ HANDOFF_DIR: missing, HANDOFF_STATE_DIR: await temp("state") }), null);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "newcomer-test", version: "1.0.0" });
    await client.connect(clientSide);
    const send = async () => (await client.callTool({ name: "handoff_send", arguments: { type: "question", title: "T", request: "r" } })).structuredContent as { id: number; warning?: string };
    const first = await send();
    expect(first).toMatchObject({ id: 1, warning: expect.stringContaining(missing) as string });
    expect(first.warning).toMatch(/did not exist.*HANDOFF_DIR/);
    expect((await send()).warning).toBeUndefined();
  });
});

describe("setup for a cloud agent", () => {
  const order = (text: string, parts: string[]) => parts.map(part => { expect(text).toContain(part); return text.indexOf(part); });
  it("starts with the clone, makes no desk that git clone would then refuse, and leaves out no step", async () => {
    const dir = path.join(await temp("cloud"), "desk");
    const { out, code } = await setupCommand(["--client", "cursor", "--agent", "cloud", "--dir", dir], { defaultDir: dir });
    expect(code).toBe(0);
    expect(existsSync(dir)).toBe(false);
    const shown = process.platform === "win32" ? dir.replaceAll("\\", "/") : dir;
    const at = order(out, [`git clone <address of your private repository> "${shown}"`, `npx -y ${PACKAGE} init "${shown}"`, `Edit ${shown}/handoff.md`, `git -C "${shown}" add handoff.md .gitignore`, `git -C "${shown}" commit -m "Set up the desk"`, `git -C "${shown}" push -u origin HEAD`, "Add handoff-desk to Cursor", "https://github.com/voyageurworks/handoff-desk/blob/main/templates/agent-skill/SKILL.md", "Check the setup"]);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
  it("in a clone it makes the desk at once and goes on from there", async () => {
    const { cloneA } = await makeRemote();
    const { out } = await setupCommand(["--agent", "cloud", "--dir", cloneA], { defaultDir: cloneA });
    expect(existsSync(path.join(cloneA, "handoff.md"))).toBe(true);
    expect(out).not.toContain("git clone <");
    expect(out).toContain("push -u origin HEAD");
  });
  it("every client's settings, and doctor, require the sync; other setups are left alone", () => {
    for (const client of CLIENTS) for (const windows of [false, true]) {
      const print = (agent: "cloud" | "local") => setupSteps({ client: client.id, agent, dir: "/d", windows });
      expect(print("cloud").match(/HANDOFF_SYNC["=: ]+git/g)?.length, client.id).toBeGreaterThanOrEqual(2);
      expect(print("local"), client.id).not.toContain("HANDOFF_SYNC");
    }
    expect(setupSteps({ client: "cursor", agent: "cloud", dir: "/d", windows: true })).toContain(`$env:HANDOFF_DIR = "/d"; $env:HANDOFF_SYNC = "git"; npx -y ${PACKAGE} doctor`);
  });
  it("with that setting a desk that does not sync is an error, in the server and in doctor", async () => {
    const env = { HANDOFF_DIR: await temp("plain"), HANDOFF_SYNC: "git", HANDOFF_STATE_DIR: await temp("state") };
    const server = buildServer(loadConfig(env), () => detectSync(env.HANDOFF_DIR, env));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "newcomer-test", version: "1.0.0" });
    await client.connect(clientSide);
    const result = await client.callTool({ name: "handoff_send", arguments: { type: "question", title: "T", request: "r" } }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/not inside a git repository/);
    expect((await runDoctor({ env })).code).toBe(1);
  });
  it("the printed git commands make a desk that syncs, from an empty private repository", async () => {
    const base = await temp("empty");
    const [remote, dir] = [path.join(base, "remote.git"), path.join(base, "desk")];
    sh(base, ["init", "-q", "--bare", "-b", "main", remote]);
    sh(base, ["clone", "-q", remote, dir]);
    for (const [key, value] of [["user.name", "me"], ["user.email", "me@example.test"], ["commit.gpgsign", "false"]]) sh(dir, ["config", key!, value!]);
    const { out } = await setupCommand(["--agent", "cloud", "--dir", dir], { defaultDir: dir });
    const commands = lines(out).filter(line => line.startsWith("git -C "));
    expect(commands).toHaveLength(3);
    for (const command of commands) sh(base, [...command.slice(4).matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]!));
    expect(await detectSync(dir, { HANDOFF_SYNC: "git" })).toBeTruthy();
  });
});

describe("commands and links for someone who only has npx", () => {
  // Contributors do have a clone: the README's folded section and the notes for maintainers.
  const documents = ["README.md", ...readdirSync(path.join(root, "docs")).filter(name => !["releasing.md", "going-public-checklist.md"].includes(name)).map(name => `docs/${name}`)];
  const bare = /(?<!@voyageurworks\/)handoff-desk (init|setup|config|install|doctor|stand-in|--)/;
  it("the documents never use a bare handoff-desk or a built clone", () => {
    const problems: string[] = [];
    for (const file of documents) {
      const text = readFileSync(path.join(root, file), "utf8").replace(/<details>[\s\S]*?<\/details>/g, "").replace(/^## Running from a clone[\s\S]*?(?=^## )/m, "");
      for (const line of text.split("\n")) if (bare.test(line) || /dist\/main\.js/.test(line)) problems.push(`${file}: ${line.slice(0, 120)}`);
    }
    expect(problems).toEqual([]);
  });
  it("printed text gives whole commands and whole links", async () => {
    const texts: string[] = [];
    for (const client of CLIENTS) for (const platform of ["linux", "win32"]) { const { out, err } = configCommand(["--client", client.id], platform); texts.push(out!, err!); }
    for (const agent of AGENTS) for (const windows of [false, true]) texts.push(setupSteps({ client: "claude-code", agent: agent.id, dir: "/d", windows }));
    texts.push(configCommand([]).err!, (await setupCommand(["--help"], { defaultDir: "/d" })).out, nextSteps("/d", true));
    for (const args of [["--help"], ["nonsense"], ["install"], ["install", "--client", "codex"], ["install", "--client", "cursor"]]) { const result = await program(args); texts.push(result.stdout, result.stderr); }
    const dir = await temp("plain");
    for (const env of [{ HANDOFF_DIR: dir }, { HANDOFF_DIR: path.join(dir, "missing") }]) texts.push(...(await runDoctor({ env: { ...env, HANDOFF_STATE_DIR: dir } })).checks.map(check => check.detail));
    for (const client of ["cursor", "codex"]) texts.push(...(await runDoctor({ env: {}, client, home: dir })).checks.map(check => check.detail));
    expect(texts.flatMap(text => text.split("\n")).filter(line => bare.test(line) || /(?<!blob\/main\/)(docs|templates)\/[\w-]+/.test(line)).map(line => line.trim().slice(0, 160))).toEqual([]);
  }, 180_000);
});
