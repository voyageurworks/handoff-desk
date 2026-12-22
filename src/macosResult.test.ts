import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain ES module in scripts/, used by the workflow; tests are not type-checked in the build.
import { lookupSha, pickJobsRun } from "../scripts/macos-result.mjs";

describe("macOS result: pickJobsRun", () => {
  it("picks the newest matching run for this commit and event", () => {
    const runs = [
      { id: 1, head_sha: "aaa", event: "pull_request" },
      { id: 3, head_sha: "aaa", event: "schedule" },
      { id: 2, head_sha: "aaa", event: "pull_request" },
      { id: 4, head_sha: "bbb", event: "pull_request" },
    ];
    expect(pickJobsRun(runs, { sha: "aaa", event: "pull_request" })?.id).toBe(2);
  });

  it("returns null when no run matches", () => {
    expect(pickJobsRun([{ id: 1, head_sha: "aaa", event: "push" }], { sha: "aaa", event: "pull_request" })).toBeNull();
  });
});

describe("macOS result: lookupSha", () => {
  it("uses the pull request head commit, because a workflow run is recorded against that commit and not the merge commit", () => {
    expect(lookupSha({ event: "pull_request", sha: "merge", pullHeadSha: "head" })).toBe("head");
  });

  it("uses github.sha for a schedule or a manual run", () => {
    expect(lookupSha({ event: "schedule", sha: "mainsha", pullHeadSha: "" })).toBe("mainsha");
    expect(lookupSha({ event: "workflow_dispatch", sha: "branchsha" })).toBe("branchsha");
  });
});
