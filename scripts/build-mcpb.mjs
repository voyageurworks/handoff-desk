// Makes the one-click bundle for Claude Desktop from a published (or packed) version.
//   node scripts/build-mcpb.mjs <version | path to a .tgz> [output folder]
// The bundle holds the npm package and its production dependencies, nothing else. The packer is Anthropic's own, at a fixed version.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const NAME = "@voyageurworks/handoff-desk";
const PACKER = "@anthropic-ai/mcpb@2.1.2";
const [source, out = "."] = process.argv.slice(2);
if (!source) { console.error("Usage: node scripts/build-mcpb.mjs <version | file.tgz> [output folder]"); process.exit(2); }
const npm = (args, cwd) => execFileSync(process.execPath, [process.env.npm_execpath ?? path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args], { cwd, stdio: ["ignore", "ignore", "inherit"] });
const stage = mkdtempSync(path.join(tmpdir(), "handoff-mcpb-"));
writeFileSync(path.join(stage, "package.json"), JSON.stringify({ name: "handoff-desk-bundle", private: true, type: "module" }));
npm(["install", "--omit=dev", "--ignore-scripts", "--no-fund", "--no-audit", existsSync(source) ? path.resolve(source) : `${NAME}@${source}`], stage);
const pkg = JSON.parse(readFileSync(path.join(stage, "node_modules", NAME, "package.json"), "utf8"));
const tools = [
  ["handoff_send", "Hand an errand or a question to your agent"],
  ["handoff_status", "Post a one-line progress update"],
  ["handoff_list", "List what you handed over"],
  ["handoff_read", "Read one item and its answer"],
  ["handoff_wait", "Wait for an answer"],
  ["handoff_capabilities", "Read what the agent may do"],
  ["handoff_inbox", "Read notes the agent wrote to you"],
  ["handoff_inbox_reply", "Reply to such a note"],
  ["handoff_pending", "For the answering agent: what is still waiting"],
  ["handoff_answer", "For the answering agent: answer one item"],
].map(([name, description]) => ({ name, description }));
const manifest = {
  manifest_version: "0.3",
  name: "handoff-desk",
  display_name: "handoff-desk",
  version: pkg.version,
  description: "Hand tasks from Claude to your own agent as notes in a folder, and read the answers back.",
  long_description: "Say \"hand this to my agent\". handoff-desk writes a markdown note into a folder you choose, and later reads the reply from the same note. No hosted service, no account, no telemetry. Any agent that can read that folder can answer.",
  author: { name: "Voyageur Works", url: "https://github.com/voyageurworks" },
  repository: { type: "git", url: "https://github.com/voyageurworks/handoff-desk.git" },
  homepage: "https://github.com/voyageurworks/handoff-desk",
  documentation: "https://github.com/voyageurworks/handoff-desk#readme",
  support: "https://github.com/voyageurworks/handoff-desk/issues",
  icon: "icon.png",
  license: pkg.license,
  keywords: ["handoff", "agent", "markdown", "notes"],
  server: {
    type: "node",
    entry_point: `node_modules/${NAME}/dist/main.js`,
    mcp_config: { command: "node", args: [`\${__dirname}/node_modules/${NAME}/dist/main.js`], env: { HANDOFF_DIR: "${user_config.desk}" } },
  },
  tools,
  compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: pkg.engines.node } },
  user_config: { desk: { type: "directory", title: "Desk folder", description: "Where the notes go. Your agent must be able to read and write this folder.", required: true, default: "${HOME}/handoff" } },
};
writeFileSync(path.join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
cpSync(path.join(import.meta.dirname, "..", ".github", "brand", "icon.png"), path.join(stage, "icon.png"));
mkdirSync(out, { recursive: true });
const file = path.resolve(out, `handoff-desk-${pkg.version}.mcpb`);
const packer = mkdtempSync(path.join(tmpdir(), "handoff-mcpb-tool-"));
writeFileSync(path.join(packer, "package.json"), "{}");
npm(["install", "--ignore-scripts", "--no-fund", "--no-audit", PACKER], packer);
const mcpb = path.join(packer, "node_modules", "@anthropic-ai", "mcpb", "dist", "cli", "cli.js");
execFileSync(process.execPath, [mcpb, "validate", path.join(stage, "manifest.json")], { stdio: "inherit" });
execFileSync(process.execPath, [mcpb, "pack", stage, file], { stdio: "inherit" });
console.log(file);
