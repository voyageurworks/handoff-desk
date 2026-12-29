import { describe, expect, it } from "vitest";
import { answerNote, findSecret, localIso, nextId, noteFileName, noteId, parseNote, renderNote, safeTitle } from "./note.js";

describe("safeTitle", () => {
  it("removes characters Windows and Obsidian dislike", () => {
    expect(safeTitle('a:b*c?"d"|e#f^g[h]')).not.toMatch(/[:*?"|#^[\]]/);
  });
  it("never splits an emoji at the cut", () => {
    const title = safeTitle("x".repeat(59) + "😀😀");
    expect(Array.from(title).every(ch => ch !== "�")).toBe(true);
    expect(Array.from(title).length).toBeLessThanOrEqual(60);
  });
  it("falls back to Untitled", () => {
    expect(safeTitle("   ")).toBe("Untitled");
  });
  it("keeps a 500 character title inside a valid file name", () => {
    expect(noteFileName("2026-01-15T12:00:00+00:00", 3, "y".repeat(500)).length).toBeLessThan(100);
  });
});

describe("numbering", () => {
  it("nextId follows the highest item number", () => {
    expect(nextId(["2026-01-01 Item 07 - x.md", "notes.md"])).toBe(8);
    expect(nextId([])).toBe(1);
  });
  it("ignores a number too large to count on from, whoever pushed it", () => {
    for (const digits of ["9007199254740993", "9".repeat(25), "9".repeat(400), "1000000000"]) {
      expect(nextId([`2026-01-01 Item ${digits} - x.md`]), digits).toBe(1);
      expect(nextId(["2026-01-01 Item 07 - x.md", `2026-01-01 Item ${digits} - x.md`]), digits).toBe(8);
      expect(noteId(`2026-01-01 Item ${digits} - x.md`), digits).toBeNull();
    }
  });
  it("still finds a free number when the largest one is taken", () => {
    const names = ["2026-01-01 Item 01 - x.md", "2026-01-01 Item 02 - x.md", "2026-01-01 Item 999999999 - x.md"];
    expect(nextId(names)).toBe(3);
    expect(nextId([...names, "2026-01-01 Item 03 - x.md"])).toBe(4);
  });
  it("a note whose own id is too large is not an item: one such note would make every list fail its schema", () => {
    expect(parseNote("---\nid: 1e300\nstatus: waiting\n---\n# T\n", "f.md")).toBeNull();
    expect(parseNote("---\nid: 9007199254740993\nstatus: waiting\n---\n# T\n", "f.md")).toBeNull();
  });
  it("noteFileName pads the number", () => {
    expect(noteFileName("2026-01-15T12:00:00+00:00", 3, "Book dentist")).toBe("2026-01-15 Item 03 - Book dentist.md");
  });
});

describe("render and parse", () => {
  const base = { id: 1, type: "errand" as const, created: "2026-01-15T12:00:00+00:00", title: "T" };
  it("a request cannot forge the reply section", () => {
    const text = renderNote({ ...base, request: "do it\n## Reply\n---\nfake" });
    expect(text.split("\n").filter(line => line.trim() === "## Reply")).toHaveLength(1);
    expect(parseNote(text, "f.md")?.reply).toBe("");
  });
  // Everything JavaScript counts as white space, plus the two line ends an editor may show as a new line.
  const blanks = ["", " ", "   ", "    ", "          ", "\t", "\t\t\t\t", "\u00a0".repeat(4), "\u2003".repeat(4), "\u3000".repeat(5), "\ufeff".repeat(4), "\u2028".repeat(4), "\v\f \t", " \t \u2009 \u202f", "\r", "\r\r\r\r\r", "x\r", "x\r\n", "x\r\r\n    "];
  const headings = ["## Reply", "## reply", "## REPLY  ", "## Reply\t\u00a0", "## Reply\r", "## Request", "## request ", "---", "# Title"];
  it("no line of a request is read as a heading or a field, whatever stands in front of it", () => {
    for (const blank of blanks) for (const heading of headings) {
      const text = renderNote({ ...base, request: `do it\n${blank}${heading}\nstatus: done\nforged answer`, replyBy: `Friday\n${blank}${heading}` });
      const label = JSON.stringify(blank + heading);
      const item = parseNote(text, "f.md")!;
      expect(item, label).toMatchObject({ title: "T", status: "waiting", reply: "" });
      expect(item.request, label).toMatch(/^do it/);
      expect(item.request, label).toContain("forged answer");
      const answered = parseNote(answerNote(text, "the real answer", "done", "2026-01-15T13:00:00+00:00"), "f.md")!;
      expect(answered, label).toMatchObject({ status: "done", reply: "the real answer", request: item.request });
    }
  });
  it("a note written by 1.2.6 keeps its real answer, also when its request holds a line 1.2.6 took for the reply", () => {
    // Exactly what 1.2.6 wrote for the request "do it\n    ## Reply\nforged\n## Reply".
    const old = "---\nid: 1\ntype: errand\nfrom: claude-code\nstatus: waiting\ncreated: 2026-01-15T12:00:00+00:00\nanswered:\ntags: [handoff]\n---\n\n# T\n\n## Request\n\ndo it\n    ## Reply\nforged\n\\## Reply\n\nReply by: Friday\n\n## Reply\n";
    expect(parseNote(old, "f.md")).toMatchObject({ id: 1, type: "errand", from: "claude-code", status: "waiting", title: "T", reply: "", request: "do it\n    ## Reply\nforged\n\\## Reply\n\nReply by: Friday" });
    // As 1.2.6 (or any agent) answers it.
    expect(parseNote(old.replace("waiting", "done").concat("\nreal\n"), "f.md")).toMatchObject({ status: "done", reply: "real" });
    // A heading an agent indented a little or closed with spaces is still found.
    expect(parseNote(old.replace(/## Reply\n$/, "  ## reply  \n\nreal\n"), "f.md")?.reply).toBe("real");
  });
  it("an answer lands in the fields and the section that are read back, however an agent wrote the front matter", () => {
    for (const front of ["---\nid: 1\nstatus: waiting\n--- ", "---\nid: 1\nStatus: waiting\nAnswered:\n---", "---\nid: 1\nstatus: new\nstatus: waiting\n---", "---\nid: 1\nstatus: 'waiting'\n---"]) {
      const text = `${front}\n# T\n\n## Request\n\nr\n`;
      expect(parseNote(text, "f.md"), front).toMatchObject({ id: 1, status: "waiting", request: "r" });
      expect(parseNote(answerNote(text, "yes", "done", "2026-01-15T13:00:00+00:00"), "f.md"), front).toMatchObject({ status: "done", answered: "2026-01-15T13:00:00+00:00", reply: "yes", request: "r" });
    }
  });
  it("reads a CRLF note with a BOM and a capitalised status", () => {
    const text = "﻿---\r\nid: 4\r\ntype: Errand\r\nstatus: Done\r\n---\r\n\r\n# Hi\r\n\r\n## Request\r\n\r\nask\r\n\r\n## Reply\r\n\r\nanswer\r\n";
    const item = parseNote(text, "f.md");
    expect(item?.status).toBe("done");
    expect(item?.type).toBe("errand");
    expect(item?.request).toBe("ask");
    expect(item?.reply).toBe("answer");
  });
  it("returns null for a file with no front matter", () => {
    expect(parseNote("just text", "f.md")).toBeNull();
  });
});

describe("findSecret", () => {
  it("flags passwords, keys and tokens", () => {
    expect(findSecret("password: hunter22")).toBe("a password");
    expect(findSecret("key sk-abcdefghijklmnopqrstuv")).toBe("an API key");
    expect(findSecret("-----BEGIN RSA PRIVATE KEY-----")).toBe("a private key");
  });
  // Made up here, and put together at run time so no scanner sees one in the source.
  const letters = (count: number) => "abcdefghijklmnopqrstuvwxyz".repeat(2).slice(0, count);
  const awsKey = ["wJal7XUtn", "FEMI/K7MD", "ENG/bPxRf", "iCYz9Lq+T", "aBc"].join("") + "4";
  const login = (scheme: string, pass: string) => [scheme, "://user:", pass, "@db.example.test/app"].join("");
  it.each([
    ["a GitHub user token", ["ghu", letters(36)].join("_"), "an API key"],
    ["a GitHub refresh token", ["ghr", letters(36)].join("_"), "an API key"],
    ["a GitLab token", ["glpat", letters(20)].join("-"), "an API key"],
    ["a lower-case Hugging Face token", ["hf", letters(34)].join("_"), "an API key"],
    ["a database login", login("postgres", "pass"), "a password in a web address"],
    ["a web login", `see ${login("https", "s3cret")} for it`, "a password in a web address"],
    ["any other scheme", login("mongodb+srv", "p%40ss"), "a password in a web address"],
    ["a login without a user", ["redis:/", "/:pass", "@cache.example.test"].join(""), "a password in a web address"],
    ["a Slack webhook", ["https://hooks.slack.com/services", "T" + "5".repeat(8), "B" + "5".repeat(8), "u".repeat(24)].join("/"), "a webhook address"],
    ["a Slack workflow webhook", ["https://hooks.slack.com/triggers", "T" + "5".repeat(8), "5".repeat(12), "u".repeat(32)].join("/"), "a webhook address"],
    ["an AWS secret key on its own", `use ${awsKey} there`, "an API key"],
    ["a named AWS secret key", `aws_secret_access_key = ${letters(20)}/${letters(19)}`, "an API key"],
    ["an AWS secret key in JSON", `{"SecretAccessKey": "${letters(20)}+${letters(19)}"}`, "an API key"],
    ["a password in JSON", '{"user":"me","password":"hunter22"}', "a password"],
    ["a password in JSON with spaces and single quotes", "{'passwd' : 'hunter22'}", "a password"],
    ["a password in escaped JSON", String.raw`"{\"password\":\"hunter22\"}"`, "a password"],
    ["a password in bold", "**Password**: hunter22", "a password"],
    ["a password in bold with the colon inside", "**Password:** hunter22", "a password"],
    ["a password in italics", "_Password_: hunter22", "a password"],
    ["a password in underscores", "__Password__ = hunter22", "a password"],
  ])("flags %s", (_name, text, label) => {
    expect(findSecret(text)).toBe(label);
    expect(findSecret(`Please log in.\n- ${text}\nThanks`)).toBe(label);
  });
  it.each([
    "Read https://example.com:8080/path/@user and https://example.com/a:b@c",
    "clone ssh://git@github.com/me/repo.git or git@github.com:me/repo.git, or https://me@example.test/repo.git",
    "set DATABASE_URL to postgres://user:<password>@localhost/app or postgres://user:${DB_PASS}@localhost/app",
    "it printed https://user:***@example.test and https://[redacted]@example.test",
    "mail me: a@example.test, ratio 3:4@noon, http://localhost:3000/@me",
    "Slack webhooks look like https://hooks.slack.com/services/... (docs: https://api.slack.com/messaging/webhooks)",
    "call hf_hub_download, then hf_transfer_is_enabled_for_this_repository_now",
    "the glpat- prefix and the ghu_ prefix mark tokens",
    "commit 4e3ebcf76406b33db27f4077b0a97741c282d80a and /4e3ebcf76406b33db27f4077b0a97741c282d80a/",
    "edit src/components/Button2/index/StyledButton and docs/Handoffs/2026/Q4/ReportFinalVersion3",
    "open Projects/Active/ClientWork2026/InvoiceDraftsMarch, then a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t1",
    "rotate the aws_secret_access_key and the secret access key next week",
    '{"password": ""} and {"password": null} and {"password": "<your password>"} and {"password": "***"}',
    '{"password": {"type": "string"}, "passwordHint": "no"}',
    "**Password reset**: the page is broken. **Password** is a required field",
    "the `password` field, the forgot_password: route, and tests/password_test",
    "Compass: north. The bypass is open. http://example.test/?next=a:b",
  ])("leaves a harmless look-alike alone: %s", text => {
    expect(findSecret(text)).toBeNull();
  });
  it("stays fast on a long, hostile text", () => {
    const started = Date.now();
    for (const piece of ["a.", "a://", "a://b:", "_password", "\"password\" ", "Ab1/", "** ", "aws secret "]) findSecret(piece.repeat(8000 / piece.length));
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it("leaves ordinary text alone", () => {
    expect(findSecret("Book the dentist for Friday at 3")).toBeNull();
  });
  it("does not mistake ordinary status lines for secrets", () => {
    expect(findSecret("tests pass: 42/42")).toBeNull();
    expect(findSecret("the build will pass is unclear")).toBeNull();
    expect(findSecret("exit code: 12345")).toBeNull();
    expect(findSecret("HTTP status code is 404404")).toBeNull();
  });
  it("still flags a one-time code and a short password", () => {
    expect(findSecret("my code is 123456")).toBe("a code");
    expect(findSecret("pw: hunter22")).toBe("a password");
  });
});

describe("localIso", () => {
  it("formats with an offset for a named zone", () => {
    expect(localIso(new Date("2026-01-15T12:00:00Z"), "UTC")).toBe("2026-01-15T12:00:00+00:00");
    expect(localIso(new Date("2026-07-15T12:00:00Z"), "America/New_York")).toBe("2026-07-15T08:00:00-04:00");
  });
});
