"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { checkBackupAge } = require("./backup-freshness.cjs");

const start = Date.parse("2026-12-31T01:20:07Z");
const hour = 3600000;
const env = {
  GITHUB_API_URL: "https://mock.invalid", GITHUB_REPOSITORY: "example/repo",
  DEFAULT_BRANCH: "release/test", GH_TOKEN: "mock",
};
const run = id => ({ id, head_branch: env.DEFAULT_BRANCH, conclusion: "success" });
const archive = (id, age) => ({
  name: "prod-mongo-backup-" + id, size_in_bytes: 12, expired: false,
  created_at: new Date(start - age * hour).toISOString(),
});

// Each pass reads a complete mock API snapshot. No network calls or real timers.
function monitor(...snapshots) {
  let clock = start;
  const calls = [], waits = [], logs = [];
  async function request(url, options) {
    const { pathname, searchParams } = new URL(url);
    calls.push({ pathname, searchParams, options });
    const snapshot = snapshots[waits.length] ?? snapshots[0];
    const match = pathname.match(/\/runs\/(\d+)\/artifacts$/);
    const body = match ? snapshot[match[1]] : snapshot.runs;
    if (body instanceof Error) throw body;
    if (typeof body === "number") return { ok: false, status: body };
    if (body === "invalid") return { ok: true, json: async () => JSON.parse("{") };
    return { ok: true, json: async () => ({ [match ? "artifacts" : "workflow_runs"]: body }) };
  }
  return {
    calls, waits, logs,
    check: () => checkBackupAge({
      env, request, now: () => clock, log: line => logs.push(line),
      sleep: async ms => { waits.push(ms); clock += ms; },
    }),
  };
}

test("an older result listed first cannot mask the newest upload", async () => {
  const m = monitor({
    runs: [run(1), run(2), run(3)],
    1: [archive(1, 61.77)],
    2: [archive(2, 14), archive(2, 50 / 60)],
    3: [archive(3, 2)],
  });
  await m.check();
  assert.deepEqual(m.waits, []);
  assert.equal(m.calls.length, 4);
  assert.equal(m.calls[0].pathname, "/repos/example/repo/actions/workflows/backup-production.yml/runs");
  assert.deepEqual(Object.fromEntries(m.calls[0].searchParams), {
    branch: "release/test", status: "success", per_page: "10",
  });
  assert(m.calls.every(({ options }) => (options.method ?? "GET") === "GET" && options.signal));
  assert.match(m.logs[0], /run 2 uploaded at 2026-12-31T00:30:07.000Z/);
  assert.match(m.logs[1], /0\.83 hours/);
});

test("a missing run cannot hide a healthy backup or turn a stale one green", async () => {
  const snapshot = { runs: [run(1), run(2)], 1: 404, 2: [archive(2, 3)] };
  const fresh = monitor(snapshot);
  await fresh.check();
  assert.deepEqual(fresh.waits, []);
  assert.match(fresh.logs[0], /Partial artifact listing/);
  const stale = monitor({ ...snapshot, 2: [archive(2, 25)] });
  await assert.rejects(stale.check(), /24-hour/);
  assert.deepEqual(stale.waits, [30000]);
});

test("a stale listing refreshes both runs and artifacts before alerting", async () => {
  const m = monitor(
    { runs: [run(1)], 1: [archive(1, 61.77)] },
    { runs: [run(1), run(2)], 1: [archive(1, 61.77)], 2: [archive(2, 1)] },
  );
  await m.check();
  assert.deepEqual(m.waits, [30000]);
  assert.equal(m.calls.length, 5);
  assert.match(m.logs.at(-1), /1\.01 hours/);
  assert(!m.logs.some(line => line.startsWith("::error::")));
});

test("ignore failed or off-branch runs and unusable artifacts, even when newer", async () => {
  const good = archive(1, 1);
  const m = monitor({
    runs: [{ ...run(2), conclusion: "failure" }, { ...run(3), head_branch: "other" }, run(1)],
    1: [
      archive(2, 1), { ...good, expired: true }, { ...good, size_in_bytes: 0 },
      { ...good, created_at: "unknown" }, archive(1, -1), archive(1, 24),
    ],
  });
  await assert.rejects(m.check(), /24-hour recovery target/);
  assert.deepEqual(m.waits, [30000]);
  assert.equal(m.calls.length, 4);
});

test("missing, unreadable and transient responses can recover on the second pass", async () => {
  for (const first of [
    { runs: [] }, { runs: [run(1)], 1: [] }, { runs: 503 }, { runs: "invalid" },
    { runs: [run(1)], 1: new Error("private transport details") },
  ]) {
    const m = monitor(first, { runs: [run(1)], 1: [archive(1, 3)] });
    await m.check();
    assert.deepEqual(m.waits, [30000]);
    assert(!m.logs.join("").includes("private transport details"));
  }
});

test("persistent gaps fail closed after one retry", async () => {
  for (const [snapshot, message] of [
    [{ runs: [] }, /No usable/],
    [{ runs: [run(1)], 1: [archive(1, -1)] }, /No usable/],
    [{ runs: [run(1)], 1: 403 }, /HTTP 403/],
    [{ runs: "invalid" }, /Invalid Actions metadata/],
    [{ runs: new Error("network failure") }, /request failed/],
  ]) {
    const m = monitor(snapshot);
    await assert.rejects(m.check(), message);
    assert.deepEqual(m.waits, [30000]);
  }
});

test("preserve both thresholds and measure again after waiting", async () => {
  const fresh = monitor({ runs: [run(1)], 1: [archive(1, 18 - 1 / hour)] });
  await fresh.check();
  assert.deepEqual(fresh.waits, []);
  for (const [age, error] of [[18, /Backup overdue/], [24, /24-hour/], [24 - 20 / 3600, /24-hour/]]) {
    const m = monitor({ runs: [run(1)], 1: [archive(1, age)] });
    await assert.rejects(m.check(), error);
    assert.deepEqual(m.waits, [30000]);
  }
});
