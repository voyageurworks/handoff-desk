/** What kind of handoff a note is. */
export type NoteType = "errand" | "question" | "status";
export type Item = { id: number; type: string; from: string; status: string; created: string; answered: string; title: string; request: string; reply: string; file: string };

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Obsidian breaks [[links]] on # ^ [ ] |, and Windows forbids * " \ / < > : ? in file names. */
export function safeTitle(title: string): string {
  // Control characters go too, and the cut counts characters, not UTF-16 units, so an emoji is never split.
  const clean = oneLine(title.replace(/[\u0000-\u001F\u007F*"\\/<>:|?#^[\]]/g, " "));
  return Array.from(clean).slice(0, 60).join("").trim() || "Untitled";
}

export function noteFileName(created: string, id: number, title: string): string {
  return `${created.slice(0, 10)} Item ${String(id).padStart(2, "0")} - ${safeTitle(title)}.md`;
}

const NOTE_NAME = /^\d{4}-\d{2}-\d{2} Item (\d+) - .+\.md$/;

/** The largest item number that counts. Anyone who can write to the desk can name a file "Item 99999999999999999999", and numbers that size can't be counted on from. */
const MAX_ID = 999_999_999;

/** The item number in a note's file name, or null for any other file and for a number beyond MAX_ID. */
export function noteId(fileName: string): number | null {
  const id = Number(fileName.match(NOTE_NAME)?.[1]);
  return id <= MAX_ID ? id : null;
}

export function nextId(fileNames: string[]): number {
  const taken = new Set(fileNames.map(noteId).filter(id => id !== null));
  const next = [...taken].reduce((max, id) => Math.max(max, id), 0) + 1;
  if (next <= MAX_ID) return next;
  // The largest number is taken: the lowest free one.
  let free = 1;
  while (taken.has(free)) free++;
  return free;
}

/** ISO time with its offset in `tz` (HANDOFF_TZ, else the system zone), e.g. 2026-10-08T14:05:00-04:00. */
export function localIso(date: Date, tz: string = process.env.HANDOFF_TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(date).map(part => [part.type, part.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offset = Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
  const abs = Math.abs(offset);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/**
 * What the reader below takes for one of the note's two section headings: up to three blanks in front, as in Markdown. The writer must
 * escape every line this matches, or text in a request could pass for the agent's reply.
 */
const SECTIONS = { request: /^\s{0,3}## request\s*$/i, reply: /^\s{0,3}## reply\s*$/i };
const isSection = (line: string, name: keyof typeof SECTIONS) => SECTIONS[name].test(line);

/**
 * Request text stays text: a heading or rule line in it ("## Reply", "---") can't open a section of the note. Further in than three
 * blanks only the note's own headings are escaped: version 1.2.6 read those at any depth, while a comment in indented code stays as it is.
 */
const asPlainLines = (text: string) => text.replace(/\r\n?/g, "\n").split("\n")
  .map(line => line.replace(/^(\s{0,3})(#{1,6}(?:\s|$)|---\s*$)/, "$1\\$2").replace(/^(\s*)(## (?:request|reply)\s*)$/i, "$1\\$2")).join("\n");

/** The line that closes the front matter, or -1 when a text has none. One rule for everything that reads or changes a note. */
export const frontMatterEnd = (lines: string[]) => lines[0] === "---" ? lines.findIndex((line, index) => index > 0 && line.startsWith("---")) : -1;

/** A `key: value` line of the front matter; the key in lower case, because an agent may write "Status:". */
export function fieldOf(line: string): { key: string; value: string } | null {
  const pair = line.match(/^([A-Za-z_]+):\s*(.*)$/);
  return pair ? { key: pair[1].toLowerCase(), value: pair[2].trim().replace(/^(["'])(.*)\1$/, "$2") } : null;
}

/** Sets a field where it is read from: its last line, or a new one at the end of the front matter. */
export function setField(lines: string[], end: number, key: string, value: string): void {
  const at = lines.findLastIndex((line, index) => index > 0 && index < end && fieldOf(line)?.key === key);
  if (at >= 0) lines[at] = `${key}: ${value}`;
  else lines.splice(end, 0, `${key}: ${value}`);
}

/**
 * The `from:` value of a note: the MCP client's own name (claude-code, cursor, codex, or whatever else connected), cut down to a few
 * safe characters because it is written into the note's front matter. Unknown or empty names keep the old default, claude-code.
 */
export function senderFrom(clientName?: string): string {
  const name = (clientName ?? "").toLowerCase();
  if (name.includes("codex")) return "codex";
  if (name.includes("cursor")) return "cursor";
  if (name.includes("claude") && !name.includes("desktop")) return "claude-code";
  return name.replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 40) || "claude-code";
}

export function renderNote(item: { id: number; type: NoteType; created: string; title: string; request: string; replyBy?: string; from?: string }): string {
  return [
    "---", `id: ${item.id}`, `type: ${item.type}`, `from: ${senderFrom(item.from)}`, "status: waiting", `created: ${item.created}`, "answered:", "tags: [handoff]", "---",
    "", `# ${oneLine(item.title)}`, "", "## Request", "", asPlainLines(item.request.trim()),
    ...(item.replyBy ? ["", `Reply by: ${oneLine(item.replyBy)}`] : []),
    "", "## Reply", "",
  ].join("\n");
}

export function parseNote(text: string, file: string): Item | null {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const all = normalized.split("\n");
  const end = frontMatterEnd(all);
  if (end < 0) return null;
  const meta: Record<string, string> = {};
  for (const line of all.slice(1, end)) {
    const field = fieldOf(line);
    if (field) meta[field.key] = field.value;
  }
  const id = Number(meta.id);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const lines = all.slice(end + 1);
  const requestAt = lines.findIndex(line => isSection(line, "request"));
  const replyAt = lines.findIndex(line => isSection(line, "reply"));
  const titleLine = lines.find(line => line.startsWith("# "));
  return {
    // An agent may write "Done" or "Errand": compared lower case everywhere.
    id, type: (meta.type ?? "").toLowerCase(), from: meta.from ?? "", status: (meta.status ?? "").toLowerCase(), created: meta.created ?? "", answered: meta.answered ?? "",
    title: titleLine ? titleLine.slice(2).trim() : file.replace(/\.md$/, ""),
    request: requestAt >= 0 ? lines.slice(requestAt + 1, replyAt > requestAt ? replyAt : undefined).join("\n").trim() : "",
    reply: replyAt >= 0 ? lines.slice(replyAt + 1).join("\n").trim() : "",
    file,
  };
}

/** What people write where a secret would go: <password>, ***, ${PASS}, $PASS, [redacted], ... or xxx, up to the end of the value. */
const PLACEHOLDER = String.raw`(?:<[^<>\s]*(?: [^<>\s]+){0,5}>|\*+|\$\{?\w+\}?|\[[^\[\]\s]*\]|\.{3}|x{3,})`;

/**
 * An AWS secret key is 40 characters with no prefix to know it by. A run of letters and digits is found by the last pattern below; this
 * finds one broken up by / or +. In a random key the kind of character changes about 25 times, in a path of names about half as often.
 */
const looksLikeAwsKey = (text: string) => [...text.matchAll(/(?<![A-Za-z0-9/+=_.-])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=_.-])/g)].some(([run]) => {
  const kinds = Array.from(run, ch => /[A-Z]/.test(ch) ? "A" : /[a-z]/.test(ch) ? "a" : /\d/.test(ch) ? "0" : "/");
  return new Set(kinds).size === 4 && kinds.filter((kind, index) => index > 0 && kind !== kinds[index - 1]).length >= 17;
});

const SECRET_PATTERNS: Array<[string, RegExp | ((text: string) => boolean)]> = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["a webhook address", /\bhooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/[A-Z0-9]{6,}\/[A-Za-z0-9/]{12,}/],
  // scheme://user:password@host, whatever the scheme; the user may be empty.
  ["a password in a web address", new RegExp(String.raw`\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@?#]{0,200}:(?!${PLACEHOLDER}@)[^\s/@?#]+@`, "i")],
  ["an app password", /\bapp[- ]?password\b[^a-z]*(?:is\s+)?[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\b/i],
  // A bare "pass" is left out: "tests pass: 42/42" is a status line, not a password.
  ["a password", /\b(?:password|passwd|pwd|passcode|pw)\b\s*(?:is\b|[:=])\s*\S+/i],
  // {"password":"..."}, also escaped inside another string, and with a number for a value.
  ["a password", new RegExp(String.raw`["'](?:password|passwd|pwd|passcode)\\*["']\s*:\s*(?:\\*["'](?!${PLACEHOLDER}\\*["'])[^"'\\\s]|\d{4})`, "i")],
  // **Password**: ..., _Password_: ... and __Password:__ ...; not a name such as reset_password.
  ["a password", /(?<![A-Za-z0-9])(?<![A-Za-z0-9]_)(?:password|passwd|pwd|passcode|pw)(?:[*_]{1,3}\s*[:=]|\s*[:=][*_]{1,3})\s*\S/i],
  // "exit code: 12345" and "status code is 404404" are program output, not one-time codes.
  ["a code", /(?<!\b(?:exit|error|status|return|http|response)\s)\b(?:code|otp|2fa|totp|pin)\s*(?:is|:|=)\s*\d{4,8}\b/i],
  ["an API key", /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/],
  ["an API key", /\b(?:ghp|gho|ghs|ghu|ghr|github_pat|xox[abprs]|nvapi|AIza)[-_A-Za-z0-9]{12,}/],
  ["an API key", /\bAKIA[0-9A-Z]{16}\b/],
  ["an API key", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["an API key", /\bhf_[A-Za-z0-9]{30,}\b/],
  ["an API key", /secret[_ -]?access[_ -]?key[^A-Za-z0-9/+]{1,10}(?:is\s+)?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/i],
  ["an API key", looksLikeAwsKey],
  // Generated secrets mix upper case, lower case and digits; file names, commit ids and UUIDs don't.
  ["a token", /\b(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/],
];

/** What secret a text seems to contain, or null. Notes never hold passwords, codes or keys. */
export function findSecret(text: string): string | null {
  for (const [label, pattern] of SECRET_PATTERNS) if (typeof pattern === "function" ? pattern(text) : pattern.test(text)) return label;
  return null;
}

export type AnswerStatus = "done" | "declined" | "info";

/**
 * Writes an agent's answer into a waiting note the way docs/agent-contract.md asks: the text under `## Reply`, `status:` set to
 * done or declined, `answered:` set to the given ISO time. Line endings of the note are kept; nothing else in it changes.
 */
export function answerNote(text: string, reply: string, status: AnswerStatus, answeredIso: string): string {
  // The note's own line ending, taken from its first line, so a hand-edited note is not rewritten line by line.
  const eol = /^[^\n]*\r\n/.test(text.replace(/^﻿/, "")) ? "\r\n" : "\n";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const end = frontMatterEnd(lines);
  if (end < 0) throw new Error("This note has no front matter, so it cannot be answered.");
  setField(lines, end, "status", status);
  setField(lines, frontMatterEnd(lines), "answered", answeredIso);
  const body = reply.replace(/\r\n/g, "\n").trim();
  if (!body) throw new Error("A reply cannot be empty.");
  const heading = lines.findIndex((line, index) => index > end && isSection(line, "reply"));
  if (heading < 0) lines.push("", "## Reply", "", ...body.split("\n"));
  else {
    const existing = lines.slice(heading + 1).join("\n").trim();
    lines.splice(heading + 1, lines.length, "", ...(existing ? [...existing.split("\n"), ""] : []), ...body.split("\n"));
  }
  return bom + lines.join(eol).replace(/\s*$/, "") + eol;
}
