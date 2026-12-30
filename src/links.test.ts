import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { createDesk } from "./desk.js";
import { runDoctor } from "./doctor.js";
import { initDesk } from "./init.js";
import { renderNote } from "./note.js";
import { buildServer } from "./server.js";
import { setupCommand } from "./setup.js";
import { runStandIn } from "./standin.js";
import { detectSync, type SyncHandle } from "./sync.js";
import { ensureBuilt } from "./testBuild.js";
import { makeRemote, sh } from "./testRepos.js";

/**
 * The agent can push a link in place of any file or folder of a shared desk. Real links are used here: symbolic ones on macOS and Linux,
 * junctions for folders on Windows (no privilege needed).
 */
const WINDOWS = process.platform === "win32";
const linkFolder = (target: string, link: string) => symlinkSync(target, link, WINDOWS ? "junction" : "dir");
/** A link to a file needs a privilege on Windows that many accounts lack; false when this one does. */
const linkFile = (target: string, link: string) => symlink(target, link, "file").then(() => true, () => { if (!WINDOWS) throw new Error("no symbolic links here?"); return false; });
const temp = (name: string) => mkdtemp(path.join(tmpdir(), `handoff-${name}-`));

const PRIVATE = "# Private\n\nnot for the desk\n";
const waiting = renderNote({ id: 1, type: "errand", created: "2026-01-15T12:00:00+00:00", title: "Private item", request: "not for the desk" });
const ITEM = "2026-01-15 Item 01 - Private item.md";

/** Every file under `dir` with its text, to show that nothing at all happened there. */
function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort().map(file => [path.relative(dir, file), readFileSync(file, "utf8")]));
}

/** A folder outside the desk with a note and a waiting item in it. */
async function outsideFolder(): Promise<string> {
  const outside = await temp("outside");
  await writeFile(path.join(outside, "private.md"), PRIVATE);
  await writeFile(path.join(outside, ITEM), waiting);
  return outside;
}

async function connect(dir: string, options: { env?: Record<string, string>; sync?: SyncHandle | null; now?: () => Date } = {}) {
  const state = await temp("state");
  const server = buildServer(loadConfig({ HANDOFF_DIR: dir, HANDOFF_STATE_DIR: state, HANDOFF_TZ: "UTC", ...options.env }), options.sync ?? null, fetch, { now: options.now });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "links-test", version: "1.0.0" });
  await client.connect(clientSide);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
    return { failed: Boolean(result.isError), text: result.content[0]!.text };
  };
}

const INBOX_CALLS: Array<[string, Record<string, unknown>]> = [["handoff_inbox", {}], ["handoff_inbox_reply", { file: "private.md", reply: "hello" }]];
const DESK_CALLS: Array<[string, Record<string, unknown>]> = [
  ["handoff_list", {}], ["handoff_pending", {}], ["handoff_read", { id: 1 }], ["handoff_wait", { id: 1, seconds: 1 }],
  ["handoff_answer", { id: 1, reply: "hello" }], ["handoff_send", { type: "errand", title: "T", request: "r" }], ["handoff_status", { title: "T", line: "l" }],
];

describe("a folder of the desk that is a link to somewhere else", () => {
  it.each([
    ["Inbox", "Inbox", "Inbox", "", INBOX_CALLS],
    ["the folder above the inbox", "notes", "notes/Inbox", "Inbox", INBOX_CALLS],
    ["Desk", "Desk", "Inbox", "", DESK_CALLS],
  ] as Array<[string, string, string, string, typeof DESK_CALLS]>)("%s: every tool refuses, and nothing outside is read, changed, made or deleted", async (_name, link, inboxDir, below, calls) => {
    const root = await temp("desk");
    const outside = await outsideFolder();
    if (below) {
      await mkdir(path.join(outside, below));
      await writeFile(path.join(outside, below, "private.md"), PRIVATE);
    }
    linkFolder(outside, path.join(root, link));
    const before = snapshot(outside);
    const call = await connect(root, { env: { HANDOFF_INBOX_DIR: inboxDir } });
    for (const [tool, args] of calls) {
      const result = await call(tool, args);
      expect(result, tool).toMatchObject({ failed: true, text: expect.stringMatching(/^Refused: .*link that leads out of the desk/) as string });
      expect(result.text).not.toContain("not for the desk");
      expect(snapshot(outside), tool).toEqual(before);
    }
  });

  it("the stand-in, doctor, init and setup leave it alone too", async () => {
    const root = await temp("desk");
    const outside = await outsideFolder();
    linkFolder(outside, path.join(root, "Desk"));
    const before = snapshot(outside);
    await expect(runStandIn(path.join(root, "Desk"))).rejects.toThrow(/Refused/);
    await expect(initDesk(root)).rejects.toThrow(/Refused/);
    expect(await setupCommand(["--dir", root], { defaultDir: root })).toMatchObject({ code: 1, out: expect.stringMatching(/Refused/) as string });
    const checks = (await runDoctor({ env: { HANDOFF_DIR: root, HANDOFF_STATE_DIR: await temp("state"), HANDOFF_SYNC: "off" } })).checks;
    expect(checks.find(check => check.name === "Links")).toMatchObject({ status: "fail", detail: expect.stringMatching(/Desk/) as string });
    expect(checks.find(check => check.name === "Notes")).toBeUndefined();
    expect(snapshot(outside)).toEqual(before);
    expect(existsSync(path.join(root, "handoff.md"))).toBe(false);
  });

  it("init in the program says why, without a stack trace", async () => {
    const entry = await ensureBuilt();
    const root = await temp("desk");
    linkFolder(await outsideFolder(), path.join(root, "Inbox"));
    const result = spawnSync(process.execPath, [entry, "init", root], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^Refused: Inbox/);
  });

  it("a mail folder: the copy of the email is not saved there, and the send still works", async () => {
    const root = await temp("desk");
    const outside = await outsideFolder();
    linkFolder(outside, path.join(root, "mail"));
    const before = snapshot(outside);
    const sent = await (await connect(root))("handoff_send", { type: "errand", title: "T", request: "r" });
    expect(sent.failed).toBe(false);
    expect(JSON.parse(sent.text)).toMatchObject({ id: 1, emailCopyError: expect.any(String) as string });
    expect(readdirSync(outside).length).toBe(Object.keys(before).length);
    expect(snapshot(outside)).toEqual(before);
    // A mail folder the user put elsewhere on purpose is no link of the agent's.
    const chosen = await (await connect(root, { env: { HANDOFF_MAIL_DIR: path.join(outside, "my mail") } }))("handoff_send", { type: "errand", title: "T", request: "r" });
    expect(JSON.parse(chosen.text).emailCopy).toContain("my mail");
  });

  it("the repository's own .git folder does not count as inside the desk", async () => {
    const root = await temp("desk");
    await mkdir(path.join(root, ".git", "x"), { recursive: true });
    linkFolder(path.join(root, ".git", "x"), path.join(root, "Desk"));
    expect(await (await connect(root))("handoff_send", { type: "errand", title: "T", request: "r" })).toMatchObject({ failed: true, text: expect.stringMatching(/Refused/) as string });
    expect(readdirSync(path.join(root, ".git", "x"))).toEqual([]);
  });
});

describe("links that are fine", () => {
  it("the desk folder itself, which the user chose", async () => {
    const real = await temp("desk");
    const root = path.join(await temp("links"), "my desk");
    linkFolder(real, root);
    await mkdir(path.join(real, "Inbox"));
    await writeFile(path.join(real, "Inbox", "idea.md"), "# Idea\n\ntext\n");
    const call = await connect(root);
    expect(JSON.parse((await call("handoff_send", { type: "errand", title: "T", request: "r" })).text).id).toBe(1);
    expect((await call("handoff_answer", { id: 1, reply: "done" })).failed).toBe(false);
    expect(JSON.parse((await call("handoff_read", { id: 1 })).text)).toMatchObject({ status: "done", reply: "done" });
    expect((await call("handoff_inbox_reply", { file: "idea.md", reply: "ok" })).failed).toBe(false);
    expect(await readFile(path.join(real, "Inbox", "idea.md"), "utf8")).toContain("ok");
  });

  it("a folder that is a link to another folder of the same desk", async () => {
    const root = await temp("desk");
    await mkdir(path.join(root, "For Claude"));
    await writeFile(path.join(root, "For Claude", "idea.md"), "# Idea\n\ntext\n");
    linkFolder(path.join(root, "For Claude"), path.join(root, "Inbox"));
    expect(JSON.parse((await (await connect(root))("handoff_inbox")).text).notes).toMatchObject([{ file: "idea.md" }]);
  });
});

describe("files of the desk that are links to somewhere else", () => {
  it("handoff.md is not read, and .gitignore is not written", async () => {
    const root = await temp("desk");
    const outside = await temp("outside");
    await writeFile(path.join(outside, "rules.md"), "## Never\n\n- private rule\n");
    await writeFile(path.join(outside, "profile"), "keep\n");
    if (!await linkFile(path.join(outside, "rules.md"), path.join(root, "handoff.md"))) return;
    const read = await (await connect(root))("handoff_capabilities");
    expect(read).toMatchObject({ failed: true, text: expect.stringMatching(/^Refused: handoff\.md/) as string });
    expect(read.text).not.toContain("private rule");
    const doctor = await runDoctor({ env: { HANDOFF_DIR: root, HANDOFF_STATE_DIR: await temp("state"), HANDOFF_SYNC: "off" } });
    expect(doctor.checks.find(check => check.name === "handoff.md")).toMatchObject({ status: "warn", detail: expect.stringMatching(/Refused/) as string });

    await rm(path.join(root, "handoff.md"));
    await linkFile(path.join(outside, "profile"), path.join(root, ".gitignore"));
    await expect(initDesk(root)).rejects.toThrow(/Refused: \.gitignore/);
    expect(await readFile(path.join(outside, "profile"), "utf8")).toBe("keep\n");
  });

  it("a link to a file that does not exist yet is not written through", async () => {
    const root = await temp("desk");
    const outside = await temp("outside");
    if (!await linkFile(path.join(outside, "new.md"), path.join(root, "handoff.md"))) return;
    await expect(initDesk(root)).rejects.toThrow(/Refused/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("the stand-in does not answer through a link or a hard link", async () => {
    const root = await temp("desk");
    const outside = await outsideFolder();
    await mkdir(path.join(root, "Desk"));
    if (!await linkFile(path.join(outside, ITEM), path.join(root, "Desk", ITEM))) return;
    expect(await runStandIn(path.join(root, "Desk"))).toBe(0);
    expect(await readFile(path.join(outside, ITEM), "utf8")).toBe(waiting);
  });
});

const IDENTITY = { HANDOFF_GIT_NAME: "Desk User", HANDOFF_GIT_EMAIL: "user@example.com" };
async function synced(options: { now?: () => Date } = {}) {
  const remote = await makeRemote();
  // As on macOS and Linux; Windows accounts that may create links set this too.
  if (!WINDOWS) sh(remote.cloneA, ["config", "core.symlinks", "true"]);
  const sync = (await detectSync(remote.cloneA, IDENTITY))!;
  return { ...remote, sync, call: await connect(remote.cloneA, { sync, env: IDENTITY, now: options.now }) };
}
/** What the agent would push: `name` as a link to `target`, whatever this system allows on disk. */
function pushLink(clone: string, name: string, target: string): void {
  sh(clone, ["pull", "-q", "--rebase"]);
  sh(clone, ["rm", "-rq", "--cached", "--ignore-unmatch", "--", name]);
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: clone, input: target, encoding: "utf8" }).trim();
  sh(clone, ["update-index", "--add", "--cacheinfo", `120000,${blob},${name}`]);
  sh(clone, ["commit", "-q", "-m", `agent: ${name} is a link now`]);
  sh(clone, ["push", "-q"]);
}

describe("a shared desk", () => {
  it.each(["Inbox", "Desk"])("the agent pushes %s as a link: nothing outside is read, changed or deleted", async name => {
    const { cloneB, call } = await synced();
    const outside = await outsideFolder();
    const before = snapshot(outside);
    pushLink(cloneB, name, outside.replaceAll("\\", "/"));
    for (const [tool, args] of name === "Inbox" ? INBOX_CALLS : DESK_CALLS) {
      const result = await call(tool, args);
      // Windows normally checks a pushed link out as a small text file, which is no folder at all.
      if (!WINDOWS) expect(result, tool).toMatchObject({ failed: true, text: expect.stringMatching(/Refused/) as string });
      expect(result.text).not.toContain("not for the desk");
      expect(snapshot(outside), tool).toEqual(before);
    }
  });

  it("a link in this computer's clone: the clean-up after a refused reply deletes nothing", async () => {
    const { cloneA, call } = await synced();
    const outside = await outsideFolder();
    const before = snapshot(outside);
    linkFolder(outside, path.join(cloneA, "Inbox"));
    expect((await call("handoff_inbox_reply", { file: "private.md", reply: "hello" })).failed).toBe(true);
    expect(snapshot(outside)).toEqual(before);
  });

  it("the agent swaps the folder for a link while a reply is being pushed: the pull in between brings it, and nothing outside changes", async () => {
    let meanwhile = () => {};
    const { cloneA, cloneB, call } = await synced({ now: () => { const once = meanwhile; meanwhile = () => {}; once(); return new Date("2026-01-15T12:00:00Z"); } });
    const outside = await outsideFolder();
    const before = snapshot(outside);
    await mkdir(path.join(cloneB, "Inbox"));
    await writeFile(path.join(cloneB, "Inbox", "private.md"), "# Mine\n\nquestion\n");
    sh(cloneB, ["add", "-A"]);
    sh(cloneB, ["commit", "-q", "-m", "agent: a question"]);
    sh(cloneB, ["push", "-q"]);
    meanwhile = () => pushLink(cloneB, "Inbox", outside.replaceAll("\\", "/"));
    expect((await call("handoff_inbox_reply", { file: "private.md", reply: "hello" })).failed).toBe(true);
    expect(snapshot(outside)).toEqual(before);
    if (!WINDOWS) expect((await call("handoff_inbox")).text).toMatch(/Refused/);
    expect(existsSync(path.join(cloneA, ".git", "rebase-merge"))).toBe(false);
  });
});

describe("a folder swapped for a link between the check and the use", () => {
  /** `now()` is read after the note was checked and before anything is written, so the swap happens exactly there. */
  async function swapped(folder: string, tool: string, args: Record<string, unknown>, withGit: boolean) {
    let meanwhile = () => {};
    const now = () => { const once = meanwhile; meanwhile = () => {}; once(); return new Date("2026-01-15T12:00:00Z"); };
    const root = withGit ? undefined : await temp("desk");
    const git = withGit ? await synced({ now }) : undefined;
    const dir = root ?? git!.cloneA;
    const call = git?.call ?? await connect(dir, { now });
    await mkdir(path.join(dir, folder));
    await writeFile(path.join(dir, folder, "private.md"), "# Mine\n\nquestion\n");
    await writeFile(path.join(dir, folder, ITEM), waiting);
    const outside = await outsideFolder();
    const before = snapshot(outside);
    meanwhile = () => {
      renameSync(path.join(dir, folder), path.join(dir, "moved away"));
      linkFolder(outside, path.join(dir, folder));
    };
    const result = await call(tool, args);
    expect(result).toMatchObject({ failed: true, text: expect.stringMatching(/Refused/) as string });
    expect(snapshot(outside)).toEqual(before);
  }
  const uses: Array<[string, string, Record<string, unknown>]> = [
    ["handoff_inbox_reply", "Inbox", { file: "private.md", reply: "hello" }],
    ["handoff_answer", "Desk", { id: 1, reply: "hello" }],
  ];
  it.each(uses)("%s in a plain folder", (tool, folder, args) => swapped(folder, tool, args, false));
  it.each(uses)("%s in a shared desk", (tool, folder, args) => swapped(folder, tool, args, true));
  it("handoff_send in a shared desk", () => swapped("Desk", "handoff_send", { type: "errand", title: "T", request: "r" }, true));
});

describe("the clean-up after a failed commit deletes only what the same call made", () => {
  async function refusingCommits() {
    const remote = await synced();
    const hook = path.join(remote.cloneA, ".git", "hooks", "pre-commit");
    await mkdir(path.dirname(hook), { recursive: true });
    await writeFile(hook, "#!/bin/sh\nexit 1\n");
    await chmod(hook, 0o755);
    return remote;
  }

  it.each([
    ["an inbox note", "Inbox", "idea.md", "# Idea\n\ntext\n", "handoff_inbox_reply", { file: "idea.md", reply: "hello" }],
    ["a desk item", "Desk", ITEM, waiting, "handoff_answer", { id: 1, reply: "hello" }],
  ] as Array<[string, string, string, string, string, Record<string, unknown>]>)("%s that was never committed stays, as it was", async (_name, folder, file, text, tool, args) => {
    const { cloneA, call } = await refusingCommits();
    await mkdir(path.join(cloneA, folder));
    await writeFile(path.join(cloneA, folder, file), text);
    expect((await call(tool, args)).failed).toBe(true);
    expect(await readFile(path.join(cloneA, folder, file), "utf8")).toBe(text);
  });

  // A person has the file open in an editor, saved something and has not committed it: that text exists nowhere else.
  it.each([
    ["an inbox note", "Inbox", "idea.md", "# Idea\n\ntext\n", "handoff_inbox_reply", { file: "idea.md", reply: "hello" }],
    ["a desk item", "Desk", ITEM, waiting, "handoff_answer", { id: 1, reply: "hello" }],
  ] as Array<[string, string, string, string, string, Record<string, unknown>]>)("%s that git knows keeps what a person wrote in it since", async (_name, folder, file, text, tool, args) => {
    const { cloneA, call } = await refusingCommits();
    const full = path.join(cloneA, folder, file);
    await mkdir(path.join(cloneA, folder));
    await writeFile(full, text);
    sh(cloneA, ["add", "-A"]);
    sh(cloneA, ["commit", "-q", "--no-verify", "-m", "a note"]);
    sh(cloneA, ["push", "-q"]);
    const edited = text.replace("text", "text and my unsaved thought").replace("not for the desk", "my unsaved thought");
    await writeFile(full, edited);
    expect((await call(tool, args)).failed).toBe(true);
    expect(await readFile(full, "utf8")).toBe(edited);
  });

  it("what a person writes while the commit is being refused stays too", async () => {
    const { cloneA, sync } = await refusingCommits();
    const desk = createDesk({ deskDir: path.join(cloneA, "Desk"), rootDir: cloneA, sync });
    const file = path.join(cloneA, "README.md");
    const before = await readFile(file, "utf8");
    // The hook stands for a slow commit during which the person saves the file again.
    await writeFile(path.join(cloneA, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'saved just now' > README.md\nexit 1\n");
    await expect(desk.writeFiles(async () => {
      await writeFile(file, `${before}our line\n`);
      return { files: [file], before: { [file]: before }, message: "Handoff: x", result: {} };
    })).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("saved just now\n");
  });

  it("writeFiles: a file named in `touches` gets a person's text back when the task fails half-way", async () => {
    const { cloneA, sync } = await refusingCommits();
    const desk = createDesk({ deskDir: path.join(cloneA, "Desk"), rootDir: cloneA, sync });
    const file = path.join(cloneA, "README.md");
    await writeFile(file, "my unsaved thought\n");
    await expect(desk.writeFiles(async () => {
      await writeFile(file, "half");
      throw new Error("stopped half-way");
    }, [file])).rejects.toThrow("stopped half-way");
    expect(await readFile(file, "utf8")).toBe("my unsaved thought\n");
  });

  it("writeFiles: a file named in `touches` comes back when the task deleted it and then failed", async () => {
    const { cloneA, sync } = await refusingCommits();
    const desk = createDesk({ deskDir: path.join(cloneA, "Desk"), rootDir: cloneA, sync });
    const file = path.join(cloneA, "README.md");
    await writeFile(file, "my unsaved thought\n");
    await expect(desk.writeFiles(async () => {
      await rm(file);
      throw new Error("stopped half-way");
    }, [file])).rejects.toThrow("stopped half-way");
    expect(await readFile(file, "utf8")).toBe("my unsaved thought\n");
  });

  it("a new note of the call itself is removed", async () => {
    const { cloneA, call } = await refusingCommits();
    expect((await call("handoff_send", { type: "errand", title: "T", request: "r" })).failed).toBe(true);
    expect(readdirSync(path.join(cloneA, "Desk"))).toEqual([]);
  });

  it("writeFiles: a file named in `touches` goes only when it was not there before", async () => {
    const { cloneA, sync } = await refusingCommits();
    const desk = createDesk({ deskDir: path.join(cloneA, "Desk"), rootDir: cloneA, sync });
    const [old, made, unnamed] = ["old.md", "made.md", "unnamed.md"].map(name => path.join(cloneA, name)) as [string, string, string];
    await writeFile(old, "mine\n");
    await writeFile(unnamed, "mine\n");
    await expect(desk.writeFiles(async () => {
      await writeFile(made, "new\n");
      return { files: [old, made, unnamed], message: "Handoff: x", result: {} };
    }, [old, made])).rejects.toThrow();
    expect([old, made, unnamed].map(file => existsSync(file))).toEqual([true, false, true]);
  });
});
