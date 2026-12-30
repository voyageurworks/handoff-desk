import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { configCommand } from "./clientConfig.js";
import { nextSteps } from "./init.js";
import { SETUP_PROMPT, setupSteps } from "./setup.js";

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
