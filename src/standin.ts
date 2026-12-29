import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { assertInside, readInside } from "./inside.js";
import { answerNote, localIso, parseNote } from "./note.js";
import { replaceNote } from "./replace.js";
import { commitAndPush, pullRebase, type SyncHandle } from "./sync.js";

/**
 * A stand-in for a real agent, for testing: answers every waiting note with a fixed line, sets status to done
 * and stamps `answered`. Notes that aren't waiting, or can't be parsed, are left untouched, and so are links. Returns how many it answered.
 * With `sync` it behaves like a cloud agent: pulls first, then commits and pushes exactly the notes it answered.
 */
export async function runStandIn(deskDir: string, options: { now?: () => Date; sync?: SyncHandle } = {}): Promise<number> {
  const now = options.now ?? (() => new Date());
  const root = path.dirname(deskDir);
  if (options.sync) await pullRebase(options.sync.root, options.sync.identity);
  await assertInside(root, deskDir);
  const answeredFiles: string[] = [];
  let names: string[];
  try {
    names = await readdir(deskDir);
  } catch {
    return 0;
  }
  let answered = 0;
  for (const name of names.filter(candidate => candidate.endsWith(".md")).sort()) {
    const file = path.join(deskDir, name);
    const info = await lstat(file);
    const text = info.nlink > 1 ? null : await readInside(root, file);
    const item = text === null ? null : parseNote(text, name);
    if (text === null || !item || item.status !== "waiting") continue;
    await replaceNote(root, file, answerNote(text, `Stand-in agent received: ${item.title}`, "done", localIso(now())), info);
    answeredFiles.push(file);
    answered++;
  }
  if (options.sync && answeredFiles.length) await commitAndPush(options.sync.root, answeredFiles, `Handoff: stand-in answered ${answered}`, options.sync.identity);
  return answered;
}
