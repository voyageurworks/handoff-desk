import { lstat, readFile, realpath, unlink } from "node:fs/promises";
import path from "node:path";

const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Where `target` really is. For something that does not exist yet: where it would be made, judged by the nearest folder that does exist. */
async function whereabouts(target: string, again = 5): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    if (!missing(error)) throw error;
    const there = await lstat(target).catch(() => null);
    // It is there and still has no real path: a link to something that does not exist, which a write would create.
    if (there?.isSymbolicLink() || (there && !again)) throw new Error(`Refused: ${path.basename(target)} is a link that leads nowhere.`);
    // Made between the two looks (the first call into a new desk makes folders while it checks others): look again.
    if (there) return whereabouts(target, again - 1);
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(await whereabouts(parent), path.basename(target));
  }
}

/**
 * Throws unless `target` really is inside the desk folder `root`. The agent can push a link in place of any file or folder of a shared
 * desk (`Inbox` itself, say), and everything read, written or deleted through it would be somewhere else on this computer. The desk
 * folder itself may be a link: the user chose it. The repository's own `.git` folder doesn't count as inside.
 *
 * Ask again right before every use, never once for several: a git pull in between can swap a folder for a link.
 */
export async function assertInside(root: string, target: string): Promise<void> {
  const [desk, real] = await Promise.all([whereabouts(root), whereabouts(target)]);
  const relative = path.relative(desk, real);
  const first = relative.split(path.sep)[0]!;
  if (first === ".." || path.isAbsolute(relative) || first.toLowerCase() === ".git") {
    throw new Error(`Refused: ${path.relative(root, target) || path.basename(target)} is, or is reached through, a link that leads out of the desk folder.`);
  }
}

/** The text of a regular file inside the desk, or null for a link, a folder or anything else. Throws when it is outside. */
export async function readInside(root: string, file: string): Promise<string | null> {
  if (!(await lstat(file)).isFile()) return null;
  const text = await readFile(file, "utf8");
  // Judged after reading, so a folder swapped for a link meanwhile is noticed before anyone sees the text.
  await assertInside(root, file);
  return text;
}

/** Deletes a file inside the desk; anything outside is left alone. Never throws: it is only used to clean up. */
export async function removeInside(root: string, file: string): Promise<void> {
  await assertInside(root, file).then(() => unlink(file)).catch(() => undefined);
}
