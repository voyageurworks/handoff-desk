import { randomBytes } from "node:crypto";
import { access, chmod, constants, open, rename, unlink, writeFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { assertInside } from "./inside.js";

async function writeAll(handle: FileHandle, data: Buffer): Promise<void> {
  let done = 0;
  while (done < data.length) done += (await handle.write(data, done, data.length - done, done)).bytesWritten;
  await handle.truncate(data.length);
}

/**
 * Writes new text into the file itself without emptying it first. When that fails part-way (a full disk), the old text is put back:
 * it fits, because the file never gave up the space it had.
 */
async function writeInPlace(full: string, text: string): Promise<void> {
  const handle = await open(full, "r+");
  try {
    const before = await handle.readFile();
    try {
      await writeAll(handle, Buffer.from(text, "utf8"));
    } catch (error) {
      await writeAll(handle, before);
      throw error;
    }
  } finally {
    await handle.close();
  }
}

/**
 * Swaps a note's text in one step, so nobody reads half of it and a full disk can't empty it. Writes into the file itself only
 * when a swap is refused (Windows, while another program holds the file) or would hand the note to another owner (a shared desk).
 * Refuses when the note is not, or no longer, inside the desk folder `root`.
 */
export async function replaceNote(root: string, full: string, text: string, info: { mode: number; uid: number }): Promise<void> {
  await assertInside(root, full);
  // A swap would also replace a read-only note, which a plain write refuses.
  await access(full, constants.W_OK);
  if (process.getuid && process.getuid() !== info.uid) return writeInPlace(full, text);
  const temporary = path.join(path.dirname(full), `.handoff-${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temporary, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await chmod(temporary, info.mode & 0o777);
    await rename(temporary, full);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    if (!["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    await assertInside(root, full);
    await writeInPlace(full, text);
  }
}
