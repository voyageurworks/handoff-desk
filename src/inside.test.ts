import { symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertInside } from "./inside.js";

describe("assertInside", () => {
  it("takes a folder that is being made at that very moment for what it is, not for a dangling link", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "handoff-inside-"));
    // The first call into a new desk: one part makes the folders while another asks whether a path is inside. The gap is tiny, so many tries.
    for (let i = 0; i < 400; i++) {
      const desk = path.join(base, `home ${i}`, "notes", "desk");
      const asked = Array.from({ length: 4 }, () => assertInside(desk, path.join(desk, "Desk")));
      await Promise.all([...asked, mkdir(path.join(desk, "Desk"), { recursive: true })]);
    }
    await rm(base, { recursive: true, force: true });
  }, 60_000);

  it("still refuses a link that leads nowhere", async () => {
    const desk = await mkdtemp(path.join(tmpdir(), "handoff-inside-"));
    symlinkSync(path.join(desk, "..", "not there"), path.join(desk, "Inbox"), process.platform === "win32" ? "junction" : "dir");
    await expect(assertInside(desk, path.join(desk, "Inbox", "n.md"))).rejects.toThrow(/Inbox is a link that leads nowhere/);
  });
});
