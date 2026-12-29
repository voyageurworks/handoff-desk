import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDesk } from "./desk.js";
import { withLock } from "./lock.js";
import { replaceNote } from "./replace.js";

/** Faults a test switches on: a code makes that call fail, after part of the data was written where that can happen. */
const fault = vi.hoisted(() => ({ writeFile: "", rename: "", inPlace: "", lock: "" }));
const fail = vi.hoisted(() => (code: string) => Object.assign(new Error(`${code}: made up by the test`), { code }));

vi.mock("node:fs/promises", async importOriginal => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: async (file: string, data: string, options?: object) => {
      if (!fault.writeFile) return real.writeFile(file, data, options);
      await real.writeFile(file, data.slice(0, Math.floor(data.length / 2)), options);
      throw fail(fault.writeFile);
    },
    rename: async (from: string, to: string) => {
      if (fault.rename) throw fail(fault.rename);
      return real.rename(from, to);
    },
    open: async (file: string, flags: string) => {
      const handle = await real.open(file, flags);
      if (fault.inPlace && flags === "r+") {
        const write = handle.write.bind(handle) as (data: Buffer, offset: number, length: number, position: number) => Promise<{ bytesWritten: number }>;
        let first = true;
        handle.write = (async (data: Buffer, offset: number, length: number, position: number) => {
          if (!first) return write(data, offset, length, position);
          first = false;
          await write(data, offset, Math.floor(length / 2), position);
          throw fail(fault.inPlace);
        }) as unknown as typeof handle.write;
      }
      if (fault.lock && flags === "wx") handle.writeFile = async () => { throw fail(fault.lock); };
      return handle;
    },
  };
});

afterEach(() => { Object.assign(fault, { writeFile: "", rename: "", inPlace: "", lock: "" }); });

const note = async (text: string) => {
  const dir = await mkdtemp(path.join(tmpdir(), "handoff-replace-"));
  const file = path.join(dir, "note.md");
  await writeFile(file, text);
  return { dir, file, info: await stat(file) };
};

describe("replacing a note's text when something goes wrong", () => {
  it("a full disk leaves the note as it was, and no temporary file", async () => {
    const { dir, file, info } = await note("the old text\n");
    fault.writeFile = "ENOSPC";
    await expect(replaceNote(path.dirname(file), file, "a much longer new text\n", info)).rejects.toThrow("ENOSPC");
    expect(await readFile(file, "utf8")).toBe("the old text\n");
    expect(await readdir(dir)).toEqual(["note.md"]);
  });

  it("writes into the note itself when the swap is refused, longer or shorter", async () => {
    const { dir, file, info } = await note("the old text\n");
    fault.rename = "EPERM";
    for (const text of ["a much longer new text, é\n", "short\n"]) {
      await replaceNote(path.dirname(file), file, text, info);
      expect(await readFile(file, "utf8")).toBe(text);
    }
    expect(await readdir(dir)).toEqual(["note.md"]);
  });

  it("puts the old text back when writing into the note itself fails part-way", async () => {
    for (const text of ["x".repeat(500), "short"]) {
      const { file, info } = await note("the old text, é\n");
      fault.rename = "EBUSY";
      fault.inPlace = "ENOSPC";
      await expect(replaceNote(path.dirname(file), file, text, info)).rejects.toThrow("ENOSPC");
      expect(await readFile(file, "utf8")).toBe("the old text, é\n");
    }
  });
});

describe("a full disk leaves nothing half-made behind", () => {
  it("no half note after a failed send", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoff-replace-"));
    const desk = createDesk({ deskDir: path.join(dir, "Desk") });
    fault.writeFile = "ENOSPC";
    await expect(desk.send({ type: "errand", title: "T", request: "r" })).rejects.toThrow("ENOSPC");
    fault.writeFile = "";
    expect(await readdir(path.join(dir, "Desk"))).toEqual([]);
  });

  it("no lock that keeps the desk busy", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoff-replace-"));
    fault.lock = "ENOSPC";
    await expect(withLock(dir, async () => "ran")).rejects.toThrow("ENOSPC");
    fault.lock = "";
    expect(await readdir(dir)).toEqual([]);
    expect(await withLock(dir, async () => "ran", { waitMs: 200 })).toBe("ran");
  });
});
