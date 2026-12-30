import { appendFile, constants, copyFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLIENTS, NPX_CMD_TIP, PACKAGE, settingsLines, withDesk } from "./clientConfig.js";
import { assertInside } from "./inside.js";

const TEMPLATE = fileURLToPath(new URL("../templates/handoff.md", import.meta.url));
/** Never committed: mail copies, and the lock file a synced desk uses. */
const IGNORED = ["mail/", ".handoff.lock"];

const exists = (file: string) => stat(file).then(() => true, () => false);

/** Adds the lines in IGNORED that `.gitignore` doesn't have yet, leaving every other line alone. */
async function ensureIgnored(dir: string): Promise<void> {
  const file = path.join(dir, ".gitignore");
  const current = await readFile(file, "utf8").catch(() => "");
  const have = new Set(current.split(/\r?\n/).map(line => line.trim()));
  const missing = IGNORED.filter(line => !have.has(line));
  if (!missing.length) return;
  const lead = current && !current.endsWith("\n") ? "\n" : "";
  await appendFile(file, `${lead}${missing.join("\n")}\n`, "utf8");
}

/**
 * Sets up a desk folder: Desk/, an inbox folder, mail/ and a handoff.md for the user to edit (step one).
 * Safe to run again: an existing folder or handoff.md is kept exactly as it is. Throws, and makes nothing, when one of them is a link
 * that leads out of the desk (in a clone the agent may have pushed it).
 */
export async function initDesk(dir: string, options: { inboxDir?: string } = {}): Promise<{ created: string[]; kept: string[] }> {
  const created: string[] = [];
  const kept: string[] = [];
  await mkdir(dir, { recursive: true });
  const folders = ["Desk", options.inboxDir ?? "Inbox", "mail"];
  for (const name of [...folders, "handoff.md", ".gitignore"]) await assertInside(dir, path.join(dir, name));
  for (const name of folders) {
    const target = path.join(dir, name);
    (await exists(target) ? kept : created).push(name);
    await mkdir(target, { recursive: true });
  }
  const rules = path.join(dir, "handoff.md");
  if (await exists(rules)) kept.push("handoff.md");
  else {
    await copyFile(TEMPLATE, rules, constants.COPYFILE_EXCL);
    created.push("handoff.md");
  }
  await ensureIgnored(dir);
  return { created, kept };
}

/**
 * What to do after `init`, with the real folder filled in: the exact command to add the server to Claude Code (the Windows forms quote the
 * double dash and run npx through cmd, as PowerShell 5.1 needs, and keep cmd from running an npx.cmd out of the current folder), the check, a
 * try-out with the stand-in and how to clean up. The README quick start gives the same commands; a test keeps them equal.
 */
export function nextSteps(dir: string, windows: boolean): string {
  const shown = windows ? dir.split(path.sep).join("/") : dir;
  const block = (lines: string[]) => lines.map(line => `       ${line}`);
  return [
    "Next steps:",
    `  1. Edit ${shown}/handoff.md: what your agent may do alone, must ask first, and must never do.`,
    `  2. Add the server to Claude Code (other clients, including OpenClaw: npx -y ${PACKAGE} config --list):`,
    ...block(settingsLines(CLIENTS.find(client => client.id === "claude-code")!, { dir: shown, windows })),
    "  3. Check the setup (doctor reads this terminal's settings, so it needs the folder too):",
    ...block(withDesk(shown, windows, "doctor")),
    "  4. No agent yet? Start the stand-in in a second terminal and leave it running. It answers every waiting note with a fixed line:",
    ...block(withDesk(shown, windows, "stand-in")),
    "  5. Start a new Claude Code session and say: Hand this to my agent as a question: reply with pong.",
    "  6. After a try-out, clean up: stop the stand-in (Ctrl+C), delete the desk folder if you don't need it, and remove the server:",
    "       claude mcp remove handoff",
    `Tip: run \`npx -y ${PACKAGE} --version\` once before step 2, so the first start is quick (a cold download takes about 15 seconds and clients give up sooner).`,
    ...(windows ? [NPX_CMD_TIP] : []),
  ].join("\n");
}
