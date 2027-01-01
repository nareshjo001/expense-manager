"use strict";

const { setTimeout: delay } = require("node:timers/promises");

async function checkBackupAge({
  env = process.env, request = fetch, now = Date.now, sleep = delay, log = console.log,
} = {}) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN, DEFAULT_BRANCH } = env;
  const base = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/`;
  const query = new URLSearchParams({ branch: DEFAULT_BRANCH, status: "success", per_page: "10" });

  async function metadata(path, field) {
    const response = await request(base + path, {
      headers: {
        Authorization: "Bearer " + GH_TOKEN,
        Accept: "application/vnd.github+json",
        "Cache-Control": "no-cache",
      },
      signal: AbortSignal.timeout(10000),
    }).catch(() => { throw new Error("Actions metadata request failed or timed out"); });
    if (!response.ok) throw new Error("Actions metadata unavailable (HTTP " + response.status + ")");
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.[field])) throw new Error("Invalid Actions metadata");
    return body[field];
  }

  async function checkOnce() {
    const runs = await metadata("workflows/backup-production.yml/runs?" + query, "workflow_runs");
    // A rerun can upload a newer archive for an older workflow run.
    let newest, unavailable;
    for (const run of runs) {
      if (run?.head_branch !== DEFAULT_BRANCH || run.conclusion !== "success" ||
          !Number.isSafeInteger(run.id) || run.id <= 0) continue;
      let artifacts;
      try {
        artifacts = await metadata("runs/" + run.id + "/artifacts?per_page=100", "artifacts");
      } catch (error) {
        // An unavailable older run cannot invalidate a proven fresh upload.
        unavailable = error;
        continue;
      }
      for (const artifact of artifacts) {
        if (artifact?.name !== "prod-mongo-backup-" + run.id || artifact.expired !== false ||
            !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes <= 0 ||
            typeof artifact.created_at !== "string") continue;
        const uploaded = Date.parse(artifact.created_at);
        if (!Number.isFinite(uploaded) || uploaded > now()) continue;
        if (!newest || uploaded > newest.uploaded) newest = { uploaded, runId: run.id };
      }
    }

    if (unavailable) {
      if (!newest) throw unavailable;
      log("Partial artifact listing: " + unavailable.message);
    }
    if (!newest) throw new Error("No usable production backup artifact found in recent successful runs.");
    const hours = (now() - newest.uploaded) / 3600000;
    log("Newest visible production backup run " + newest.runId + " uploaded at " + new Date(newest.uploaded).toISOString());
    log("Last production upload was " + hours.toFixed(2) + " hours ago.");
    if (hours >= 24) throw new Error("24-hour recovery target reached. Check production backups immediately.");
    if (hours >= 18) throw new Error("Backup overdue. Check the production workflow before the 24-hour limit.");
  }

  try {
    await checkOnce();
  } catch (error) {
    log("First check: " + error.message + " Rechecking in 30 seconds.");
    await sleep(30000);
    await checkOnce();
  }
}

if (require.main === module) {
  checkBackupAge().catch(error => {
    console.error("::error::" + error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkBackupAge };
