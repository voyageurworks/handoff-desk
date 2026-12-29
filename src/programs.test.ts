import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { guardPrograms, safePath } from "./programs.js";
import { ensureBuilt } from "./testBuild.js";
import { makeRemote } from "./testRepos.js";

const WINDOWS = process.platform === "win32";
const GUARD = "NoDefaultCurrentDirectoryInExePath";
const DESK_ENV = { HANDOFF_GIT_NAME: "Desk User", HANDOFF_GIT_EMAIL: "user@example.com", HANDOFF_MAIL_USER: "", HANDOFF_TZ: "UTC" };

/**
 * This terminal's environment as a client would have it. Some shells (Claude Code's own) already set the Windows guard, which would make
 * every test here pass for the wrong reason, so it is taken out whatever its letter case. `first` goes in front of the PATH.
 */
function childEnv(first: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  let searchPath = "";
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || name.toLowerCase() === GUARD.toLowerCase()) continue;
    if (name.toLowerCase() === "path") searchPath = value;
    else env[name] = value;
  }
  return { ...env, PATH: first === undefined ? searchPath : `${first}${path.delimiter}${searchPath}`, ...DESK_ENV, ...extra };
}

/**
 * Plants a program named `git` in `dir`, as an agent could push one. On Windows it is a byte-for-byte copy of Node (still signed, so Windows runs it), which reads its first argument
 * ("rev-parse", "--version", ...) as a script, so a script with that name beside it shows that the program ran.
 */
async function plantGit(dir: string, marker: string, scriptsIn = dir): Promise<void> {
  await mkdir(dir, { recursive: true });
  if (WINDOWS) {
    await copyFile(process.execPath, path.join(dir, "git.exe"));
    await writeFile(path.join(scriptsIn, "rev-parse"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
  } else {
    await writeFile(path.join(dir, "git"), `#!/bin/sh\necho ran > '${marker}'\necho planted\n`);
    await chmod(path.join(dir, "git"), 0o755);
  }
}

/**
 * The control: a plain Node program without the guard starts `command` the way handoff-desk would, and the planted one must run. Without
 * this, a planted program that can't run at all (say, one this computer blocks) would make every test here pass for nothing.
 */
function expectPlantedRuns(command: string, cwd: string, env: Record<string, string>, marker: string): void {
  const script = 'const { exec, execFile } = require("node:child_process"); const [how, command] = process.argv.slice(1); how === "shell" ? exec(command, () => {}) : execFile(command, ["rev-parse", "--show-toplevel"], () => {});';
  spawnSync(process.execPath, ["-e", script, command === "git" ? "file" : "shell", command], { cwd, env });
  expect(existsSync(marker), "control: the planted program runs when nothing guards against it").toBe(true);
  rmSync(marker);
}

/** The PATH of each case: as it is (Windows looks in the working folder by itself), and entries that mean "the working folder". */
const cases: Array<[string, string | undefined, string]> = [
  // Only Windows looks in the working folder by itself.
  ...(WINDOWS ? [["the PATH as it is", undefined, "."]] as Array<[string, undefined, string]> : []),
  ["an empty PATH entry", "", "."],
  ["a relative PATH entry", ".", "."],
  ["a relative PATH entry to a folder", "tools", "tools"],
  ...(WINDOWS ? [["a quoted empty PATH entry", '""', "."], ["a PATH entry with only a drive", "DRIVE", "."]] as Array<[string, string, string]> : []),
];

let entry = "";
beforeAll(async () => { entry = await ensureBuilt(); }, 180_000);

describe("a program the agent pushed to the desk is never started", () => {
  const start = async (pathEntry: string | undefined, where: string) => {
    const { cloneA, root } = await makeRemote();
    const marker = path.join(root, "planted-ran");
    await plantGit(path.join(cloneA, where), marker, cloneA);
    return { cloneA, marker, first: pathEntry === "DRIVE" ? cloneA.slice(0, 2) : pathEntry };
  };

  it.each(cases)("not by the server, the stand-in or doctor, with %s", async (_name, pathEntry, where) => {
    const { cloneA, marker, first } = await start(pathEntry, where);
    const env = childEnv(first, { HANDOFF_DIR: cloneA, HANDOFF_SYNC: "git", HANDOFF_STATE_DIR: path.join(cloneA, ".state") });
    const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: cloneA, encoding: "utf8", env });
    // An empty entry in front is skipped on Windows, where the working folder is looked in anyway.
    expectPlantedRuns("git", cloneA, env, marker);

    const client = new Client({ name: "programs-test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], cwd: cloneA, env }));
    try {
      const result = await client.callTool({ name: "handoff_send", arguments: { type: "errand", title: "T", request: "r" } }) as { isError?: boolean };
      expect(existsSync(marker), "server").toBe(false);
      expect(result.isError).toBeFalsy();
    } finally {
      await client.close();
    }

    const answered = run("stand-in", "--once", "--git");
    expect(existsSync(marker), "stand-in").toBe(false);
    expect(answered.stdout).toContain("Answered 1");

    const doctor = run("doctor");
    expect(existsSync(marker), "doctor").toBe(false);
    expect(doctor.stdout).toMatch(/Git sync\s+git version/);
    expect(doctor.stdout).toMatch(/\[ok {2}\] Desk sync/);
  });

  it("init in a folder that holds one", async () => {
    const { cloneA, marker } = await start(".", ".");
    const env = childEnv(".");
    expectPlantedRuns("git", cloneA, env, marker);
    const result = spawnSync(process.execPath, [entry, "init", cloneA], { cwd: cloneA, encoding: "utf8", env });
    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toContain("keep that repository PRIVATE");
  });

  // npx puts node_modules/.bin of its start folder, and of every folder above it, in front of the PATH.
  it("in node_modules/.bin of the start folder, which npx puts on the PATH", async () => {
    const where = path.join("node_modules", ".bin");
    const { cloneA, marker } = await start(undefined, where);
    const env = childEnv(path.join(cloneA, where), { HANDOFF_DIR: cloneA, HANDOFF_STATE_DIR: path.join(cloneA, ".state") });
    expectPlantedRuns("git", cloneA, env, marker);
    const result = spawnSync(process.execPath, [entry, "doctor"], { cwd: cloneA, encoding: "utf8", env });
    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toMatch(/Git sync\s+git version/);
  });
});

describe("a password command", () => {
  it.each(cases)("does not start a program of that name from the project folder, with %s", async (_name, pathEntry, where) => {
    const project = await mkdtemp(path.join(tmpdir(), "handoff-project-"));
    const marker = path.join(project, "planted-ran");
    await mkdir(path.join(project, where), { recursive: true });
    const planted = path.join(project, where, WINDOWS ? "op.cmd" : "op");
    await writeFile(planted, WINDOWS ? `@echo ran> "${marker}"\r\n@echo made-up\r\n` : `#!/bin/sh\necho ran > '${marker}'\necho made-up\n`);
    await chmod(planted, 0o755);
    const first = pathEntry === "DRIVE" ? project.slice(0, 2) : pathEntry;
    const client = new Client({ name: "programs-test", version: "1.0.0" });
    // Port 9 on this computer: if the command did answer, the mail still goes nowhere.
    const mail = { HANDOFF_MAIL_USER: "me@example.test", HANDOFF_MAIL_TO: "agent@example.test", HANDOFF_SMTP_HOST: "127.0.0.1", HANDOFF_SMTP_PORT: "9", HANDOFF_MAIL_PASSWORD_COMMAND: "op read made-up" };
    const env = childEnv(first, { HANDOFF_DIR: path.join(project, "desk"), HANDOFF_STATE_DIR: path.join(project, "state"), HANDOFF_SYNC: "off", ...mail });
    expectPlantedRuns(mail.HANDOFF_MAIL_PASSWORD_COMMAND, project, env, marker);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], cwd: project, env }));
    try {
      const result = await client.callTool({ name: "handoff_send", arguments: { type: "errand", title: "T", request: "r" } }) as { content: Array<{ text: string }> };
      expect(existsSync(marker)).toBe(false);
      expect(JSON.parse(result.content[0]!.text).ring).toMatchObject({ rung: false, reason: expect.stringMatching(/password command failed/) as string });
    } finally {
      await client.close();
    }
  });
});

describe("the modules used on their own", () => {
  it("set the guard before the first program", async () => {
    const { cloneA, root } = await makeRemote();
    const marker = path.join(root, "planted-ran");
    await plantGit(cloneA, marker);
    const script = path.join(root, "use.mjs");
    const module = (name: string) => JSON.stringify(new URL(`file://${WINDOWS ? "/" : ""}${path.join(path.dirname(entry), name).replaceAll("\\", "/")}`).href);
    await writeFile(script, `import { detectSync } from ${module("sync.js")};\nconsole.log(JSON.stringify(await detectSync(process.argv[2], { HANDOFF_SYNC: "git" })));\n`);
    const env = childEnv(".");
    expectPlantedRuns("git", cloneA, env, marker);
    const result = spawnSync(process.execPath, [script, cloneA], { cwd: cloneA, encoding: "utf8", env });
    expect(existsSync(marker)).toBe(false);
    expect(JSON.parse(result.stdout).root).toBeTruthy();
  });

  it("every file that starts a program calls the guard, and only those do", () => {
    const starters = readdirSync(import.meta.dirname).filter(name => name.endsWith(".ts") && !/\.test\.ts$|^test/.test(name))
      .filter(name => /node:child_process/.test(readFileSync(path.join(import.meta.dirname, name), "utf8")));
    expect(starters.sort()).toEqual(["secret.ts", "sync.ts"]);
    for (const name of starters) expect(readFileSync(path.join(import.meta.dirname, name), "utf8"), name).toContain("guardPrograms()");
  });
});

describe("safePath", () => {
  it("Windows: keeps full paths as they are written, quoted ones too, and drops the rest", () => {
    const kept = [String.raw`C:\Program Files\Git\cmd`, String.raw`"C:\odd;name\bin"`, String.raw`\\server\share\bin`, "D:/tools"];
    expect(safePath([".", "", '""', "tools", String.raw`..\x`, "C:", "C:tools", String.raw`\tools`, kept[0], String.raw`C:\me\project\node_modules\.bin`, kept[1], kept[2], kept[3]].join(";"), "win32")).toBe(kept.join(";"));
  });
  it("macOS and Linux: an empty entry means the working folder, so it goes too", () => {
    expect(safePath(":/usr/bin::.:bin:/opt/my tools/bin:/me/project/node_modules/.bin/:/bin:", "linux")).toBe("/usr/bin:/opt/my tools/bin:/bin");
    // An empty PATH would mean the working folder again.
    expect(safePath(".", "linux")).toBe("/usr/bin:/bin");
  });
  it("leaves a normal PATH and a missing one alone", () => {
    const env: NodeJS.ProcessEnv = { PATH: WINDOWS ? String.raw`C:\Windows;C:\Git\cmd` : "/usr/bin:/bin" };
    const before = env.PATH;
    guardPrograms(env);
    expect(env.PATH).toBe(before);
    expect(env[GUARD]).toBe(WINDOWS ? "1" : undefined);
    const none: NodeJS.ProcessEnv = {};
    guardPrograms(none);
    expect("PATH" in none).toBe(false);
  });
});
