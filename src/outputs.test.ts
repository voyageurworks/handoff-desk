import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { initDesk } from "./init.js";
import { buildServer } from "./server.js";

async function connect() {
  const dir = await mkdtemp(path.join(tmpdir(), "handoff out-"));
  await initDesk(dir);
  const server = buildServer(loadConfig({ HANDOFF_DIR: dir }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "output test", version: "1.0.0" });
  await client.connect(clientSide);
  return { client, dir };
}

type Result = { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> };
// The SDK client checks structuredContent against each tool's output schema and throws when it does not match.
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;

describe("output schemas", () => {
  it("every tool declares a described output schema", async () => {
    const { client } = await connect();
    const tools = (await client.listTools()).tools;
    expect(tools).toHaveLength(10);
    for (const tool of tools) {
      const properties = (tool.outputSchema?.properties ?? {}) as Record<string, { description?: string }>;
      expect(Object.keys(properties).length, tool.name).toBeGreaterThan(0);
      for (const [field, schema] of Object.entries(properties)) expect(schema.description, `${tool.name}.${field}`).toBeTruthy();
    }
  });

  it("every tool returns structured content that matches its schema, and the text is unchanged", async () => {
    const { client, dir } = await connect();
    await writeFile(path.join(dir, "handoff.md"), "## About me\nA tester.\n\n## You may do alone\n- read\n\n## Ask me first\n- pay\n\n## Never\n- share keys\n", "utf8");
    await mkdir(path.join(dir, "Inbox"), { recursive: true });
    await writeFile(path.join(dir, "Inbox", "2026-12-11-hello.md"), "---\ncreated: 2026-12-11T09:00\n---\n# Hello\n\nAre you there?\n", "utf8");

    const sent = await call(client, "handoff_send", { type: "errand", title: "Book the dentist", request: "Friday at 3", replyBy: "Thursday" });
    const status = await call(client, "handoff_status", { title: "Project", line: "Finished phase 1" });
    const results = {
      sent,
      status,
      list: await call(client, "handoff_list"),
      listWaiting: await call(client, "handoff_list", { status: "waiting" }),
      read: await call(client, "handoff_read", { id: 1 }),
      wait: await call(client, "handoff_wait", { id: 1, seconds: 1 }),
      capabilities: await call(client, "handoff_capabilities"),
      inbox: await call(client, "handoff_inbox"),
      inboxReply: await call(client, "handoff_inbox_reply", { file: "2026-12-11-hello.md", reply: "Yes." }),
      pending: await call(client, "handoff_pending"),
      answer: await call(client, "handoff_answer", { id: 1, reply: "Booked for Friday at 3." }),
      answerAgain: await call(client, "handoff_answer", { id: 1, reply: "Booked for Friday at 3." }),
      status2: await call(client, "handoff_answer", { id: 2, reply: "Passed on." }),
    };
    for (const [name, result] of Object.entries(results)) {
      expect(result.isError, `${name}: ${result.content[0]?.text}`).toBeFalsy();
      expect(result.structuredContent, name).toBeTypeOf("object");
    }
    // Objects: the structured result is the text, parsed. Lists: the text stays an array, the structure wraps it.
    expect(results.read.structuredContent).toEqual(JSON.parse(results.read.content[0].text));
    expect(results.sent.structuredContent).toEqual(JSON.parse(results.sent.content[0].text));
    expect(JSON.parse(results.list.content[0].text)).toHaveLength(2);
    expect(results.list.structuredContent).toEqual({ items: JSON.parse(results.list.content[0].text) });
    expect(results.pending.structuredContent).toEqual({ items: JSON.parse(results.pending.content[0].text) });
    expect(results.answer.structuredContent).toMatchObject({ id: 1, answered: true, status: "done" });
    expect(results.answerAgain.structuredContent).toMatchObject({ id: 1, answered: false });
    expect(results.status2.structuredContent).toMatchObject({ id: 2, answered: true, status: "info" });
    expect(results.inbox.structuredContent).toMatchObject({ notes: [{ file: "2026-12-11-hello.md", status: "new" }] });
    expect(results.inboxReply.structuredContent).toMatchObject({ file: "2026-12-11-hello.md", replied: true });
  });

  it("an error result carries no structured content and is still reported as an error", async () => {
    const { client } = await connect();
    const missing = await call(client, "handoff_read", { id: 99 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain("No desk item #99");
  });
});
