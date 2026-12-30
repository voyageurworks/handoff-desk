import { lstat, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertInside, readInside, removeInside } from "./inside.js";
import { withLock } from "./lock.js";
import { answerNote, findSecret, localIso, nextId, noteFileName, noteId, parseNote, renderNote, safeTitle, type AnswerStatus, type Item, type NoteType } from "./note.js";
import { replaceNote } from "./replace.js";
import { commitAndPush, EDITS_STASHED, EditsStashedError, git, pullRebase, PushFailedError, pushPending, READ_GIT_TIMEOUT_MS, type SyncHandle } from "./sync.js";

/**
 * `deskDir`: where notes live. `rootDir`: the folder holding handoff.md, Desk/ and Inbox/ (default: deskDir's parent).
 * `sync`: set when the desk is a git work tree with an upstream, so a cloud agent can reach it. `prepare` runs before
 * each synced operation, e.g. to clone the desk repo on first use in a cloud session.
 */
export type DeskConfig = { deskDir: string; rootDir?: string; now?: () => Date; sync?: SyncHandle; prepare?: () => Promise<void> };
export type SendInput = { type: NoteType; title: string; request: string; replyBy?: string; from?: string };
export const REQUEST_LIMIT = 4000;
/** How long `wait` lets a note settle before it looks again, when an agent may be saving it at that moment. */
const SETTLE_MS = 250;

export type Desk = ReturnType<typeof createDesk>;
type Sent = { id: number; path: string; warning?: string };
type Moved = { oldId: number; id: number; file: string; stashed?: EditsStashedError };
type Listed = Array<Pick<Item, "id" | "type" | "title" | "status" | "created">>;

export function createDesk(config: DeskConfig) {
  const now = config.now ?? (() => new Date());
  const folder = path.basename(config.deskDir);
  const rootDir = config.rootDir ?? path.dirname(config.deskDir);
  const sync = config.sync;
  /** Asked right before every read, write and delete: the agent can push a link in place of any folder, and each pull can bring one. */
  const inside = (target: string) => assertInside(rootDir, target);

  // With git: one operation at a time, queued in this process and locked across processes (every Claude Code or
  // Cursor session runs its own server). Each operation first pulls, then delivers any commit an earlier failed push
  // left. Reads (`offlineOk`) still answer when the pull fails, from this clone, with a `stale` reason.
  let queue: Promise<unknown> = Promise.resolve();
  /** Numbers of ours that a later call had to change, old to new: whoever saw the old one may still ask for it. */
  const renumbered = new Map<number, number>();
  /** Notes with an answer of ours that a commit hook held back: only these go out with a retry, never one a person is still writing. */
  const heldBack = new Set<string>();
  const serial = <T>(task: (stale?: string) => Promise<T>, options: { offlineOk?: boolean; pullMs?: number } = {}): Promise<T> => {
    if (!sync) return task();
    const locked = async () => (await config.prepare?.(), withLock(sync.gitDir, async () => {
      const stale = (error: unknown) => `Couldn't update the desk from the remote, so this is this computer's last copy and may be out of date: ${error instanceof Error ? error.message : String(error)}`;
      try {
        await pullRebase(sync.root, sync.identity, options.offlineOk ? options.pullMs ?? READ_GIT_TIMEOUT_MS : undefined).catch(async (error: unknown) => {
          // A note left by an earlier failed push whose name another computer has taken since would stop every pull from here on.
          const moved = await moveClashingNote();
          if (!moved) throw error;
          for (const [from, to] of renumbered) if (to === moved.oldId) renumbered.set(from, moved.id);
          renumbered.set(moved.oldId, moved.id);
          if (moved.stashed) throw moved.stashed;
        });
      } catch (error) {
        if (!options.offlineOk) throw error;
        return task(stale(error));
      }
      try {
        await pushPending(sync.root, options.offlineOk ? READ_GIT_TIMEOUT_MS : undefined);
      } catch (error) {
        if (!options.offlineOk) throw error;
        return task(stale(error));
      }
      return task();
    }));
    const result = queue.then(locked, locked);
    queue = result.catch(() => undefined);
    return result;
  };

  /** A note whose commit never landed is unstaged and removed, so it can't block later pulls or take a number. */
  async function discardNote(file: string) {
    if (!sync) return;
    await git(sync.root, ["reset", "-q", "--", file]).catch(() => undefined);
    await removeInside(rootDir, file);
  }

  /**
   * Puts paths back as they were: unstaged, and with their text from `before`, which may hold edits that were never committed. Without
   * that text a tracked file is checked out, and any other file is deleted only when this same call made it (`made`), because anything
   * else is someone's only copy. A file that no longer holds what this call wrote (`written`) was saved by a person meanwhile and stays.
   */
  async function restore(paths: string[], before: Record<string, string> = {}, made: ReadonlySet<string> = new Set(), written: Record<string, string> = {}) {
    if (!sync || !paths.length) return;
    await git(sync.root, ["reset", "-q", "--", ...paths]).catch(() => undefined);
    for (const file of paths) {
      if (written[file] !== undefined && await readInside(rootDir, file).catch(() => null) !== written[file]) continue;
      if (before[file] !== undefined) {
        const info = await lstat(file).catch(() => null);
        if (!info) await inside(file).then(() => writeFile(file, before[file]!, { encoding: "utf8", flag: "wx" })).catch(() => undefined);
        else if (info.isFile()) await replaceNote(rootDir, file, before[file]!, info).catch(() => undefined);
        continue;
      }
      const tracked = await git(sync.root, ["ls-files", "--", file]).catch(() => "");
      if (tracked) await git(sync.root, ["checkout", "-q", "--", file]).catch(() => undefined);
      else if (made.has(file)) await removeInside(rootDir, file);
    }
  }

  /**
   * After a push that failed twice: if the remote moved on and our one new commit couldn't be rebased onto it (the agent
   * and Claude edited the same lines), our commit is dropped so the clone isn't stuck failing every later pull. A push
   * that failed for another reason (offline) keeps its commit for the next call. `putBack` returns the commit's own files to the text they
   * had before the call, so edits a person had not committed yet are stashed below instead of going down with the commit.
   */
  async function dropConflictedCommit(message: string, edited: string[], putBack: () => Promise<void>): Promise<false | { editsInStash: boolean }> {
    if (!sync) return false;
    const rebased = await git(sync.root, ["merge-base", "--is-ancestor", "@{u}", "HEAD"]).then(() => true, () => false);
    const ahead = Number(await git(sync.root, ["rev-list", "--count", "@{u}..HEAD"]).catch(() => "0"));
    const ours = (await git(sync.root, ["log", "-1", "--format=%s"]).catch(() => "")) === message.split("\n")[0];
    if (rebased || ahead !== 1 || !ours) return false;
    let editsInStash = false;
    await git(sync.root, ["reset", "-q", "--soft", "HEAD~1"]);
    await putBack();
    // Staged, so that a note git doesn't know yet goes into the stash too.
    if (edited.length) await git(sync.root, ["add", "--", ...edited]).catch(() => undefined);
    // The user's own uncommitted edits to other tracked files (say, handoff.md) ride out the reset in a stash.
    const dirty = Boolean(await git(sync.root, ["status", "--porcelain", "--untracked-files=no"]).catch(() => ""));
    const who = sync.identity ? ["-c", `user.name=${sync.identity.name}`, "-c", `user.email=${sync.identity.email}`] : ["-c", "user.name=handoff-desk", "-c", "user.email=handoff-desk@localhost"];
    if (dirty) await git(sync.root, [...who, "stash", "push", "--quiet", "--message", "handoff-desk: your uncommitted edits"]);
    // --keep, not --hard: a file git doesn't know that stands where the remote has one is someone's only copy, and --hard would replace it.
    await git(sync.root, ["reset", "-q", "--keep", "@{u}"]).catch(async (error: unknown) => {
      if (dirty) await git(sync.root, ["stash", "pop", "--quiet"]).catch(() => undefined);
      throw error;
    });
    // A conflict here leaves the edits in `git stash`, where nothing is lost; the caller says so, because the file then looks reverted.
    if (dirty) {
      const back = await git(sync.root, ["stash", "pop", "--quiet"]).then(() => true, () => false);
      if (!back) {
        editsInStash = true;
        await git(sync.root, ["reset", "--hard", "--quiet", "HEAD"]).catch(() => undefined);
      }
    }
    return { editsInStash };
  }

  async function readAll(): Promise<Item[]> {
    await inside(config.deskDir);
    let names: string[];
    try {
      names = await readdir(config.deskDir);
    } catch {
      return [];
    }
    // Only regular files: the agent can push a link or a folder named x.md, and one odd entry must not hide the other items.
    const read = async (name: string): Promise<Item | null> => {
      try {
        const text = await readInside(rootDir, path.join(config.deskDir, name));
        return text === null ? null : parseNote(text, name);
      } catch {
        return null;
      }
    };
    const items = await Promise.all(names.filter(name => name.endsWith(".md")).map(read));
    return items.filter((item): item is Item => item !== null).sort((a, b) => a.id - b.id);
  }

  /**
   * Two computers that send with the same day, number and title give their notes the same file name, and git can't rebase the second one
   * onto the first. The remote's note stays; ours, which nobody has seen yet, takes the next free number inside its own commit, and then
   * goes up. Returns null when that is not what is wrong. `stashed`: the pull put a person's own edits in the stash; the caller says so.
   */
  async function moveClashingNote(): Promise<Moved | null> {
    if (!sync) return null;
    let moved: Moved | null = null;
    let firstId: number | undefined;
    // Once more when yet another sender takes the new name first.
    for (let attempt = 0; attempt < 3; attempt++) {
      await inside(config.deskDir);
      if (!Number(await git(sync.root, ["rev-list", "--count", "@{u}..HEAD"]).catch(() => "0"))) return moved;
      const remote = await git(config.deskDir, ["ls-tree", "-z", "--name-only", "@{u}"]).then(text => text.split("\0"), (): string[] => []);
      const added = await git(config.deskDir, ["show", "--format=", "--name-only", "--no-renames", "--diff-filter=A", "--relative", "-z", "HEAD"]).then(text => text.split("\0").filter(Boolean), (): string[] => []);
      const subject = await git(sync.root, ["log", "-1", "--format=%s"]).catch(() => "");
      const [name] = added;
      const oldId = name ? noteId(name) : null;
      if (!name || added.length > 1 || oldId === null || !remote.includes(name) || !/^Handoff: (errand|question|status) \d+ - /.test(subject)) return moved;
      const id = nextId([...await readdir(config.deskDir), ...remote]);
      const file = name.replace(/ Item \d+ - /, ` Item ${String(id).padStart(2, "0")} - `);
      const [from, to] = [path.join(config.deskDir, name), path.join(config.deskDir, file)];
      const text = await readInside(rootDir, from).catch(() => null) ?? `${await git(config.deskDir, ["show", `HEAD:./${name}`])}\n`;
      await writeFile(to, text.replace(/^id: \d+(\r?)$/m, `id: ${id}$1`), { encoding: "utf8", flag: "wx" });
      const who = sync.identity ? ["-c", `user.name=${sync.identity.name}`, "-c", `user.email=${sync.identity.email}`] : [];
      try {
        await git(sync.root, ["add", "--", to]);
        await git(sync.root, ["rm", "-q", "--cached", "--", from]);
        await removeInside(rootDir, from);
        await git(sync.root, [...who, "commit", "--quiet", "--amend", "-m", `${subject.replace(/^(Handoff: \w+ )\d+/, `$1${id}`).replace(/ \(renumbered from .*\)$/, "")} (renumbered from ${oldId}: that number was taken)`, "--", from, to]);
      } catch (error) {
        await writeFile(from, text, { encoding: "utf8", flag: "wx" }).catch(() => undefined);
        await git(sync.root, ["reset", "-q", "--", from, to]).catch(() => undefined);
        await removeInside(rootDir, to);
        throw error;
      }
      firstId ??= oldId;
      moved = { oldId: firstId, id, file };
      const failed = await pullRebase(sync.root, sync.identity).then(() => null, (error: unknown) => error);
      if (!failed) return moved;
      if (failed instanceof EditsStashedError) return { ...moved, stashed: failed };
    }
    return moved;
  }

  /** Moves our just-pushed note to the next free number, rewrites its `id:` line, and pushes the rename. */
  async function renumber(input: SendInput, oldId: number, created: string, oldFull: string): Promise<{ id: number; path: string }> {
    await inside(oldFull);
    const id = nextId(await readdir(config.deskDir));
    const file = noteFileName(created, id, input.title);
    const full = path.join(config.deskDir, file);
    const text = (await readFile(oldFull, "utf8")).replace(new RegExp(`^id: ${oldId}\\r?$`, "m"), `id: ${id}`);
    await writeFile(full, text, { encoding: "utf8", flag: "wx" });
    await unlink(oldFull);
    await commitAndPush(sync!.root, [oldFull, full], `Handoff: ${input.type} ${id} - ${safeTitle(input.title)} (renumbered from ${oldId}: that number was taken)`, sync!.identity);
    return { id, path: `${folder}/${file}` };
  }

  async function writeNote(input: SendInput): Promise<Sent> {
    await inside(config.deskDir);
    await mkdir(config.deskDir, { recursive: true });
    const id = nextId(await readdir(config.deskDir));
    const created = localIso(now());
    const file = noteFileName(created, id, input.title);
    const full = path.join(config.deskDir, file);
    await inside(full);
    await writeFile(full, renderNote({ id, type: input.type, created, title: input.title, request: input.request, replyBy: input.replyBy, from: input.from }), { encoding: "utf8", flag: "wx" }).catch(async (error: NodeJS.ErrnoException) => {
      // Half a note (a full disk) would be listed as waiting. EEXIST: the file is someone else's.
      if (error.code !== "EEXIST") await removeInside(rootDir, full);
      throw error;
    });
    let sent = { id, file };
    let warning: string | undefined;
    if (sync) {
      try {
        await commitAndPush(sync.root, [full], `Handoff: ${input.type} ${id} - ${safeTitle(input.title)}`, sync.identity);
      } catch (error) {
        if (!(error instanceof PushFailedError)) {
          await discardNote(full);
          throw error;
        }
        const moved = await moveClashingNote().catch(() => null);
        if (!moved || await pushPending(sync.root).then(() => false, () => true)) throw moved?.stashed ? new Error(`${error.message} ${moved.stashed.message}`) : error;
        sent = moved;
        // The note went out, so this is no error: an error would make the caller send it again.
        warning = moved.stashed?.message;
      }
      // Another sender (a second tool, or an agent) may have filed the same number between our pull and our push. Whoever
      // pushes second takes the next free number; our note had not reached the remote yet, so no one has seen the old one.
      const taken = (await readdir(config.deskDir)).some(name => name !== sent.file && noteId(name) === sent.id);
      if (taken) return { ...await renumber(input, sent.id, created, path.join(config.deskDir, sent.file)), ...(warning ? { warning } : {}) };
    }
    renumbered.delete(sent.id);
    return { id: sent.id, path: `${folder}/${sent.file}`, ...(warning ? { warning } : {}) };
  }

  async function send(input: SendInput): Promise<Sent> {
    if (input.request.length > REQUEST_LIMIT) throw new Error(`A request can be at most ${REQUEST_LIMIT} characters (this one has ${input.request.length}).`);
    const secret = findSecret([input.title, input.request, input.replyBy ?? ""].join("\n"));
    if (secret) throw new Error(`Refused: this item looks like it contains ${secret}. Desk notes never hold passwords, codes or keys.`);
    if (!sync) {
      // The lock is a file in that folder too.
      await inside(config.deskDir);
      return withLock(config.deskDir, () => writeNote(input));
    }
    try {
      return await serial(() => writeNote(input));
    } catch (error) {
      // The pull comes first, so when it fails nothing has been written: say so, so the caller knows to retry.
      if (error instanceof EditsStashedError || error instanceof Error && error.message.startsWith("Couldn't update the desk")) throw new Error(`Nothing was sent or saved. ${error.message}`);
      throw error;
    }
  }

  const numberChanged = (from: number, to: number) => `Your note #${from} is now #${to}, because another computer's note already had the number #${from}.`;

  const read = (id: number, pullMs?: number): Promise<Item & { path: string; stale?: string; warning?: string }> => serial(async stale => {
    // Two senders can briefly file the same number (the second renames its note when it notices); the older note is shown.
    const matches = (await readAll()).filter(candidate => candidate.id === id).sort((a, b) => a.created.localeCompare(b.created) || a.file.localeCompare(b.file));
    const item = matches[0];
    if (!item) throw new Error(stale ? `No desk item #${id} in this computer's copy. ${stale}` : `No desk item #${id}.`);
    const current = renumbered.get(id);
    const warning = current !== undefined ? `${numberChanged(id, current)} This is the other computer's note; read #${current} for yours.` : matches.length > 1 ? `Another note also has the number #${id} (${matches[1].file}); this is the older one. The newer one is renumbered when its sender next syncs.` : undefined;
    return { ...item, path: `${folder}/${item.file}`, ...(stale ? { stale } : {}), ...(warning ? { warning } : {}) };
  }, { offlineOk: true, pullMs });

  /**
   * Re-reads an item until it is no longer waiting, for at most `maxMs`. Without `everyMs`: every 2 seconds in a plain folder, where a
   * look costs next to nothing, and every 15 in a shared repository, where each look is a git pull.
   */
  async function wait(id: number, options: { maxMs: number; everyMs?: number; sleep?: (ms: number) => Promise<void>; clock?: () => number }): Promise<{ item: Item & { path: string; stale?: string; warning?: string }; answered: boolean; waitedMs: number }> {
    const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const clock = options.clock ?? Date.now;
    const everyMs = options.everyMs ?? (sync ? 15_000 : 2_000);
    const started = clock();
    let slept = 0;
    let followed: string | undefined;
    let stashed: string | undefined;
    // Reads can be slow (a git pull each), so the limit is wall-clock time, not the sum of the sleeps.
    const elapsed = () => Math.max(slept, clock() - started);
    // In a plain folder an agent may be saving the note at the moment of a look: it is then empty for an instant, so look once more.
    const look = async (pullMs?: number) => {
      const known = renumbered.get(id);
      const item = await read(id, pullMs).catch(async (error: unknown) => {
        if (sync) throw error;
        await sleep(SETTLE_MS);
        return read(id);
      });
      // Said by one look only, but the person's edit stays out of the file until they fetch it from the stash.
      if (item.stale?.includes(EDITS_STASHED)) stashed = EDITS_STASHED;
      const to = renumbered.get(id);
      if (to === undefined || to === known) return item;
      // The pull of this very look gave our note another number: go on with ours, not with the note that has the old number now.
      followed = numberChanged(id, to);
      id = to;
      return read(id, pullMs);
    };
    let item = await look();
    while (item.status === "waiting" && elapsed() < options.maxMs) {
      const step = Math.min(everyMs, options.maxMs - elapsed());
      await sleep(step);
      slept += step;
      // A slow remote must not push the whole call past what the client waits: later reads get only the time that is left (and a little more).
      item = await look(Math.max(3_000, Math.min(READ_GIT_TIMEOUT_MS, options.maxMs - elapsed() + 5_000)));
    }
    // For the same reason an answer counts once two looks agree. One without a reply gets longer: some agents save the status first.
    while (!sync && item.status !== "waiting" && elapsed() < options.maxMs + 3_000) {
      const pause = item.reply || item.status === "info" ? SETTLE_MS : everyMs;
      await sleep(pause);
      slept += pause;
      const next = await look();
      const settled = next.status === item.status && next.reply === item.reply;
      item = next;
      if (settled) break;
    }
    const warning = [stashed, followed].filter(Boolean).join(" ");
    return { item: warning ? { ...item, warning } : item, answered: item.status !== "waiting", waitedMs: elapsed() };
  }

  /**
   * An answer of ours that is in the file but in no commit: a commit hook changed the note and then refused, so it no longer was what we
   * wrote and was left alone. Without this it would stay here for good, because the note no longer counts as waiting.
   */
  async function unsentAnswer(item: Item): Promise<{ files: string[]; before: Record<string, string> } | null> {
    if (!sync || !heldBack.has(item.file) || !item.reply?.trim() || !["done", "declined", "info"].includes(item.status)) return null;
    const full = path.join(config.deskDir, item.file);
    const committed = await git(config.deskDir, ["show", `HEAD:./${item.file}`]).then(text => parseNote(text, item.file), () => null);
    if (committed?.status !== "waiting") return null;
    const text = await readInside(rootDir, full);
    return text === null ? null : { files: [full], before: { [full]: text } };
  }

  /** The agent's answer to a waiting item: written into the note, then committed and pushed like any other desk change. */
  async function answer(id: number, reply: string, status: AnswerStatus) {
    const secret = findSecret(reply);
    if (secret) throw new Error(`Refused: this reply looks like it contains ${secret}. Desk notes never hold passwords, codes or keys.`);
    let file: string | undefined;
    const result = await desk.writeFiles(async () => {
      // Two senders can briefly file the same number: answer the oldest one that is still waiting, so the other is not stuck behind it.
      const same = (await readAll()).filter(candidate => candidate.id === id).sort((a, b) => a.created.localeCompare(b.created) || a.file.localeCompare(b.file));
      const found = same.find(candidate => candidate.status === "waiting") ?? same[0];
      if (!found) throw new Error(`No desk item #${id}.`);
      file = found.file;
      const unsent = found.status === "waiting" ? null : await unsentAnswer(found);
      if (unsent) return { ...unsent, message: `Handoff: answered ${id} (${found.status})`, result: { id, answered: true, status: found.status, note: `Item #${id} was already marked ${found.status} here, but that was never sent. The reply saved then has now gone out, not the one in this call.` } };
      if (found.status !== "waiting") return { files: [], message: "", result: { id, answered: false, status: found.status, note: found.status === "info" ? "This item is a status line; nothing to answer." : `Item #${id} is already ${found.status}; nothing was changed.` } };
      const full = path.join(config.deskDir, found.file);
      const info = await lstat(full);
      // A link would let an answer be written into some other file.
      if (info.isSymbolicLink() || info.nlink > 1) throw new Error(`Refused: ${found.file} is a symbolic or hard link, not a regular note file.`);
      // A status line is passed on, not done: the contract's `info`.
      const final: string = found.type === "status" && status === "done" ? "info" : status;
      const before = await readInside(rootDir, full);
      if (before === null) throw new Error(`Refused: ${found.file} is not a regular note file.`);
      await replaceNote(rootDir, full, answerNote(before, reply, final as AnswerStatus, localIso(now())), info);
      return { files: [full], before: { [full]: before }, message: `Handoff: answered ${id} (${final})`, result: { id, answered: true, status: final, note: `Item #${id} marked ${final}.` } };
    }).catch(async (error: unknown) => {
      // Only when our answer stayed in the file: otherwise the note is waiting again, and the retry answers it as usual.
      const left = file && !(error instanceof PushFailedError) ? await readInside(rootDir, path.join(config.deskDir, file)).catch(() => null) : null;
      if (file && left && parseNote(left, file)?.status !== "waiting") heldBack.add(file);
      throw error;
    });
    if (file) heldBack.delete(file);
    return result;
  }

  const desk = {
    send,
    statusUpdate: (input: { title: string; line: string }) => send({ type: "status", title: input.title, request: input.line }),
    read,
    wait,
    list: (status?: string) => serial(async (stale): Promise<Listed | { stale: string; items: Listed }> => {
      const items = (await readAll())
        .filter(item => !status || item.status === status.toLowerCase())
        .map(({ id, type, title, status: itemStatus, created }) => ({ id, type, title, status: itemStatus, created }));
      return stale ? { stale, items } : items;
    }, { offlineOk: true }),
    /** Runs a read-only look at the desk folder after pulling it (offline: this computer's copy, with a `stale` note). */
    inRoot: <T extends object>(task: (root: string) => Promise<T>) => serial(async (stale): Promise<T & { stale?: string }> => {
      const result = await task(rootDir);
      return stale ? { ...result, stale } : result;
    }, { offlineOk: true }),
    /**
     * Writes files after a pull, then commits and pushes exactly the files the task names (never anything else in the
     * clone). Nothing changed: no commit. A task that fails part-way has `touches` (or the files it named) put back as
     * they were, so a half-written note can't block later pulls: one that wasn't there before the call is removed. A file git doesn't know
     * yet gets its text from `before` back, and is never deleted. Without git it just runs the task under the lock.
     * `files`, `touches` and the keys of `before` are absolute paths.
     */
    /** Items still waiting, with the request text, for the agent that answers them (offline: this computer's copy, with a `stale` note). */
    pending: () => serial(async (stale) => {
      const items = (await readAll()).filter(item => item.status === "waiting").map(({ id, type, from, title, created, request, file }) => ({ id, type, from, title, created, request, path: `${folder}/${file}` }));
      return stale ? { stale, items } : items;
    }, { offlineOk: true }),
    answer: (id: number, reply: string, status: AnswerStatus = "done") => answer(id, reply, status),
    writeFiles: <T extends object>(task: (root: string) => Promise<{ files: string[]; message: string; result: T; before?: Record<string, string> }>, touches: string[] = []): Promise<T & { committed: boolean }> => {
      if (!sync) return withLock(rootDir, async () => ({ ...(await task(rootDir)).result, committed: false }));
      return serial(async () => {
        let files = touches;
        const before: Record<string, string> = {};
        const written: Record<string, string> = {};
        const made = new Set<string>();
        for (const file of touches) if (await lstat(file).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT")) made.add(file);
        for (const file of touches) await readInside(rootDir, file).then(text => { if (text !== null) before[file] = text; }, () => undefined);
        try {
          const done = await task(rootDir);
          files = [...new Set([...touches, ...done.files])];
          Object.assign(before, done.before);
          for (const file of done.files) await readInside(rootDir, file).then(text => { if (text !== null) written[file] = text; }, () => undefined);
          // Judged after staging: a rewrite that only differs in line endings (Windows checkouts) isn't a change.
          if (done.files.length) await git(sync.root, ["add", "--", ...done.files]);
          const changed = done.files.length ? await git(sync.root, ["diff", "--cached", "--name-only", "--", ...done.files]) : "";
          if (!changed) {
            await restore(done.files, before, made, written);
            return { ...done.result, committed: false };
          }
          try {
            await commitAndPush(sync.root, done.files, done.message, sync.identity);
          } catch (error) {
            const dropped = error instanceof PushFailedError ? await dropConflictedCommit(done.message, done.files.filter(file => before[file] !== undefined), () => restore(done.files, before, made, written)) : false;
            if (dropped) {
              const stashNote = dropped.editsInStash ? " Your own unsaved edits in the desk folder clashed with the new changes, so they are kept in git stash (run git stash list, then git stash pop there)." : "";
              throw new Error(`The desk changed meanwhile: the agent edited the same note at the same time, so nothing was saved. Read the note again and redo the change.${stashNote}`);
            }
            throw error;
          }
          return { ...done.result, committed: true };
        } catch (error) {
          if (!(error instanceof PushFailedError)) await restore(files, before, made, written);
          throw error;
        }
      });
    },
  };
  return desk;
}
