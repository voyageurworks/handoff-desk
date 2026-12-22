// Waits for the matching "macOS jobs" run, then applies the macOS gate to that run's jobs.
// The gate itself stays in macos-gate.mjs. This file only finds the jobs and hands them over.
import { writeFileSync } from "node:fs";
import { decide, parseJobs, report } from "./macos-gate.mjs";

const WORKFLOW = "macos-jobs.yml";
const PAUSE_MS = 15_000;
const MAX_WAIT_MS = 40 * 60_000;

/** A pull_request run is stored under the head commit. github.sha is the merge commit, which matches no jobs run. */
export function lookupSha({ event, sha, pullHeadSha }) {
  return event === "pull_request" && pullHeadSha ? pullHeadSha : sha;
}

export function pickJobsRun(runs, { sha, event }) {
  return (
    runs
      .filter((r) => r.head_sha === sha && r.event === event)
      .sort((a, b) => b.id - a.id)[0] ?? null
  );
}

async function api(path, token) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) throw new Error(`GitHub API GET ${path.split("?")[0]} failed: ${res.status}`);
  return res.json();
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = lookupSha({ event: process.env.EVENT_NAME, sha: process.env.HEAD_SHA, pullHeadSha: process.env.PULL_HEAD_SHA });
  const event = process.env.EVENT_NAME;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!repo || !sha || !event || !token) throw new Error("GITHUB_REPOSITORY, HEAD_SHA, EVENT_NAME and GH_TOKEN are required");

  const started = Date.now();
  let run = null;
  while (Date.now() - started < MAX_WAIT_MS) {
    const listed = await api(`/repos/${repo}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=20`, token);
    run = pickJobsRun(listed.workflow_runs ?? [], { sha, event });
    if (run && run.status === "completed") break;
    // A lone "macOS" dispatch does not start the Mac jobs. Do not sit for the full wait in that case.
    if (!run && Date.now() - started > 5 * 60_000) break;
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }

  if (!run || run.status !== "completed") {
    // Passing here would hide a real macOS failure, because the jobs were never read.
    console.error("The macOS jobs workflow did not finish, so this check cannot decide.");
    process.exit(1);
  }

  const jobs = [];
  for (let page = 1; ; page++) {
    const body = await api(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100&page=${page}&filter=latest`, token);
    jobs.push(...(body.jobs ?? []));
    if (!body.jobs || body.jobs.length < 100) break;
  }
  const text = jobs.map((j) => JSON.stringify({ name: j.name, conclusion: j.conclusion, runner_id: j.runner_id, runner_name: j.runner_name, steps: j.steps })).join("\n");
  writeFileSync("jobs.ndjson", text);
  process.exit(report(decide(parseJobs(text))));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  main().catch((err) => {
    console.error(String(err?.message ?? err));
    process.exit(1);
  });
}
