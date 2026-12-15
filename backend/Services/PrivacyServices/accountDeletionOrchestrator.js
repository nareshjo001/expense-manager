"use strict";

const { UserModel } = require("../../config/Schemas");

// Recheck eligibility before processing each candidate.
async function findUsersEligibleForPurge(now = new Date()) {
  return UserModel.find({
    deletionRequestedAt: { $ne: null },
    deletionScheduledPurgeAt: { $ne: null, $lte: now },
  })
    .select("_id deletionRequestedAt deletionScheduledPurgeAt deletionPurgeStartedAt")
    .lean();
}

async function purgeUser(userId, { steps, lease } = {}) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("purgeUser requires a non-empty ordered `steps` array.");
  }

  const completed = [];
  for (const step of steps) {
    if (lease && typeof lease.isHeld === "function" && !lease.isHeld()) {
      return { ok: false, completed, failedStep: null, error: "lease_lost" };
    }
    try {
      await step.run(userId);
      completed.push(step.name);
    } catch (err) {
      return { ok: false, completed, failedStep: step.name, error: (err && err.message) || String(err) };
    }
  }
  return { ok: true, completed, failedStep: null, error: null };
}

// Cancellation and deletion compete for the same claim.
async function claimDeletion(user, now) {
  const { _id, deletionRequestedAt, deletionScheduledPurgeAt, deletionPurgeStartedAt } = user;
  if (!deletionRequestedAt || !deletionScheduledPurgeAt || deletionScheduledPurgeAt > now) return null;
  return UserModel.findOneAndUpdate(
    { _id, deletionRequestedAt, deletionScheduledPurgeAt, deletionPurgeStartedAt: deletionPurgeStartedAt ?? null },
    { $set: { deletionPurgeStartedAt: deletionPurgeStartedAt ?? now } },
    { projection: { _id: 1 } }
  );
}

async function runAccountDeletionPurge({ steps, lease, now = new Date(), onUserResult } = {}) {
  const users = await findUsersEligibleForPurge(now);
  const results = [];

  for (const user of users) {
    if (lease && typeof lease.isHeld === "function" && !lease.isHeld()) {
      break;
    }
    let claimed;
    try {
      claimed = await claimDeletion(user, now);
    } catch (err) {
      const failure = { ok: false, completed: [], failedStep: "claim-deletion", error: err.message };
      results.push({ userId: user._id, ...failure });
      if (typeof onUserResult === "function") onUserResult(user._id, failure);
      continue;
    }
    if (!claimed) continue;
    const result = await purgeUser(user._id, { steps, lease });
    results.push({ userId: user._id, ...result });
    if (typeof onUserResult === "function") {
      onUserResult(user._id, result);
    }
  }

  return results;
}

module.exports = { findUsersEligibleForPurge, purgeUser, runAccountDeletionPurge };
