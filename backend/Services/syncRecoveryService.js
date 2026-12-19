"use strict";

const crypto = require("crypto");
const PendingSync = require("../models/PendingSync");
const { BudgetModel } = require("../config/Schemas");
const { recalculateBudget, getMonthAnchor, getMonthAnchorFromKey } = require("./BudgetServices/budget.service");
const { refreshReport } = require("./reportService");

const MAX_ERROR_LENGTH = 500;

const RESERVATION_STALE_MS = 15000;

function newToken() {
  return crypto.randomBytes(16).toString("hex");
}

// Each repair needs a new revision to fence off older writes.
async function allocateRepairRevision(userId) {
  const record = await PendingSync.findOneAndUpdate(
    { user: userId },
    { $inc: { revision: 1 } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return record.revision;
}

function sanitizeError(err) {
  if (!err) return null;
  const message = typeof err.message === "string" && err.message ? err.message : String(err);
  return message.length > MAX_ERROR_LENGTH ? message.slice(0, MAX_ERROR_LENGTH) : message;
}

function dedupeMonthAnchors(dates) {
  const seen = new Map();
  for (const date of dates || []) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) continue;
    const anchor = getMonthAnchor(date);
    seen.set(anchor.getTime(), anchor);
  }
  return [...seen.values()];
}

function dedupeExactDates(dates) {
  const seen = new Map();
  for (const date of dates || []) {
    const parsed = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(parsed.getTime())) continue;
    seen.set(parsed.getTime(), parsed);
  }
  return [...seen.values()];
}

async function markPending({ userId, budgetDates = [], reportPending = false, error } = {}) {
  const monthAnchors = dedupeMonthAnchors(budgetDates);

  if (monthAnchors.length === 0 && !reportPending) {
    return null;
  }

  const update = {
    $inc: { revision: 1 },
    $set: {
      lastError: sanitizeError(error),
      lastAttemptAt: new Date(),
    },
  };

  if (monthAnchors.length > 0) {
    update.$addToSet = { pendingBudgetMonths: { $each: monthAnchors } };
  }

  if (reportPending) {
    update.$set.reportPending = true;
  }

  return PendingSync.findOneAndUpdate({ user: userId }, update, {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
  });
}

// Await the reservation before the primary write so recovery survives a crash.
async function reserve({ userId, budgetDates = [], reserveReport = false, reserveUserWide = false, session } = {}) {
  const monthAnchors = dedupeMonthAnchors(budgetDates);

  if (monthAnchors.length === 0 && !reserveReport && !reserveUserWide) {
    return { budgetReservations: [], reportReservation: null, userWideReservation: null };
  }

  const now = new Date();
  const budgetReservations = monthAnchors.map((month) => ({
    month,
    token: newToken(),
    reservedAt: now,
  }));
  const reportReservation = reserveReport ? { token: newToken(), reservedAt: now } : null;
  // Edits and deletes can affect a different month after a concurrent write.
  const userWideReservation = reserveUserWide ? { token: newToken(), reservedAt: now } : null;

  const push = {};
  if (budgetReservations.length > 0) {
    push.reservedBudgetMonths = { $each: budgetReservations };
  }
  if (reportReservation) {
    push.reservedReports = reportReservation;
  }
  if (userWideReservation) {
    push.reservedUserWideReservations = userWideReservation;
  }

  await PendingSync.findOneAndUpdate(
    { user: userId },
    { $push: push },
    { upsert: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) }
  );

  return { budgetReservations, reportReservation, userWideReservation };
}

async function confirm({
  userId,
  budgetDates = [],
  confirmReport = false,
  budgetTokens = [],
  reportToken = null,
  userWideToken = null,
} = {}) {
  const monthAnchors = dedupeMonthAnchors(budgetDates);

  const update = {
    $inc: { revision: 1 },
    $set: { lastAttemptAt: new Date() },
  };

  if (monthAnchors.length > 0) {
    update.$addToSet = { pendingBudgetMonths: { $each: monthAnchors } };
  }
  if (confirmReport) {
    update.$set.reportPending = true;
  }

  // Release only the reservation tokens owned by this request.
  const pull = {};
  if (budgetTokens.length > 0) {
    pull.reservedBudgetMonths = { token: { $in: budgetTokens } };
  }
  if (reportToken) {
    pull.reservedReports = { token: reportToken };
  }
  if (userWideToken) {
    pull.reservedUserWideReservations = { token: userWideToken };
  }
  if (Object.keys(pull).length > 0) {
    update.$pull = pull;
  }

  const record = await PendingSync.findOneAndUpdate({ user: userId }, update, {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
  });

  return record.revision;
}

async function abandon({ userId, budgetTokens = [], reportToken = null, userWideToken = null } = {}) {
  if (budgetTokens.length === 0 && !reportToken && !userWideToken) return null;

  const pull = {};
  if (budgetTokens.length > 0) {
    pull.reservedBudgetMonths = { token: { $in: budgetTokens } };
  }
  if (reportToken) {
    pull.reservedReports = { token: reportToken };
  }
  if (userWideToken) {
    pull.reservedUserWideReservations = { token: userWideToken };
  }

  try {
    return await PendingSync.findOneAndUpdate({ user: userId }, { $pull: pull }, { new: true });
  } catch (err) {
    console.error("syncRecoveryService.abandon failed:", sanitizeError(err));
    return null;
  }
}

async function getPendingSync(userId) {
  return PendingSync.findOne({ user: userId }).lean();
}

// Clear repaired months only if the revision still matches.
async function clearIfRevisionMatches({
  userId,
  revision,
  repairedBudgetMonths = [],
  repairedStoredBudgetMonthAnchors = [],
  reportCleared = false,
} = {}) {
  const monthAnchors = dedupeExactDates([
    ...dedupeMonthAnchors(repairedBudgetMonths),
    ...dedupeExactDates(repairedStoredBudgetMonthAnchors),
  ]);

  const update = {};
  if (monthAnchors.length > 0) {
    update.$pull = { pendingBudgetMonths: { $in: monthAnchors } };
  }
  if (reportCleared) {
    update.$set = { reportPending: false };
  }

  if (!update.$pull && !update.$set) return { matched: false };

  const result = await PendingSync.findOneAndUpdate(
    { user: userId, revision },
    update,
    { new: true }
  );

  return { matched: Boolean(result), record: result };
}

async function repairIfPending(userId, options = {}) {
  try {
    const nowMs =
      options.now instanceof Date
        ? options.now.getTime()
        : typeof options.now === "number"
        ? options.now
        : Date.now();
    const staleThreshold = nowMs - RESERVATION_STALE_MS;

    // Older writers used a single reservation instead of an array.
    let legacyReportPromoted = false;
    let legacyUserWidePromoted = false;

    try {
      const legacySnapshot = await getPendingSync(userId);
      const legacyReport = legacySnapshot && legacySnapshot.reservedReport;
      if (
        legacyReport &&
        legacyReport.token &&
        new Date(legacyReport.reservedAt).getTime() < staleThreshold
      ) {
        const promoted = await PendingSync.findOneAndUpdate(
          { user: userId, "reservedReport.token": legacyReport.token },
          {
            $set: { reportPending: true, lastAttemptAt: new Date() },
            $inc: { revision: 1 },
            $unset: { reservedReport: "" },
          },
          { new: true }
        );
        legacyReportPromoted = Boolean(promoted);
      }
    } catch (err) {
      try {
        await PendingSync.updateOne(
          { user: userId },
          { $set: { lastError: sanitizeError(err), lastAttemptAt: new Date() } }
        );
      } catch (_e) {
      }
    }

    try {
      const legacySnapshot = await getPendingSync(userId);
      const legacyUserWide = legacySnapshot && legacySnapshot.reservedUserWide;
      if (
        legacyUserWide &&
        legacyUserWide.token &&
        new Date(legacyUserWide.reservedAt).getTime() < staleThreshold
      ) {
        const existingBudgetMonths = await BudgetModel.find({ userId }).select("month").lean();
        const monthAnchors = [];
        for (const doc of existingBudgetMonths) {
          const anchor = getMonthAnchorFromKey(doc.month);
          if (anchor) monthAnchors.push(anchor);
        }

        const update = {
          $set: { lastAttemptAt: new Date() },
          $inc: { revision: 1 },
          $unset: { reservedUserWide: "" },
        };
        if (monthAnchors.length > 0) {
          update.$addToSet = { pendingBudgetMonths: { $each: monthAnchors } };
        }

        const promoted = await PendingSync.findOneAndUpdate(
          { user: userId, "reservedUserWide.token": legacyUserWide.token },
          update,
          { new: true }
        );
        legacyUserWidePromoted = Boolean(promoted);
      }
    } catch (err) {
      try {
        await PendingSync.updateOne(
          { user: userId },
          { $set: { lastError: sanitizeError(err), lastAttemptAt: new Date() } }
        );
      } catch (_e) {
      }
    }

    const before = await getPendingSync(userId);
    const hasTier1 = Boolean(before && (before.pendingBudgetMonths.length > 0 || before.reportPending));

    let revisionMatchedOnClear = false;
    let budgetRepairFailed = false;
    let reportRepairFailed = false;

    if (hasTier1) {
      const revision = await allocateRepairRevision(userId);
      const repairedMonths = [];
      let budgetError = null;
      let reportCleared = false;
      let reportError = null;
      let highestSupersedingRevision = null;

      for (const anchor of before.pendingBudgetMonths) {
        try {
          const result = await recalculateBudget(userId, anchor, { fenceRevision: revision });
          if (result && result.skipped) {
            // A newer write superseded this repair.
            budgetError = budgetError || new Error("Superseded by newer pending work");
            if (Number.isFinite(result.currentRevision)) {
              highestSupersedingRevision = Math.max(
                highestSupersedingRevision || 0,
                result.currentRevision
              );
            }
          } else {
            repairedMonths.push(anchor);
          }
        } catch (err) {
          budgetError = err;
        }
      }

      if (before.reportPending) {
        try {
          const result = await refreshReport(userId, { fenceRevision: revision, ...(options.skipReportCache && { skipCache: true }) });
          if (result && result.skipped) {
            reportError = reportError || new Error("Superseded by newer pending work");
            if (Number.isFinite(result.currentRevision)) {
              highestSupersedingRevision = Math.max(
                highestSupersedingRevision || 0,
                result.currentRevision
              );
            }
          } else {
            reportCleared = true;
          }
        } catch (err) {
          reportError = err;
        }
      }

      const clearResult = await clearIfRevisionMatches({
        userId,
        revision,
        repairedBudgetMonths: repairedMonths,
        repairedStoredBudgetMonthAnchors: repairedMonths,
        reportCleared,
      });
      revisionMatchedOnClear = clearResult.matched;
      budgetRepairFailed = Boolean(budgetError);
      reportRepairFailed = Boolean(reportError);

      const failure = budgetError || reportError;
      if (failure) {
        try {
          await PendingSync.updateOne(
            { user: userId },
            { $set: { lastError: sanitizeError(failure), lastAttemptAt: new Date() } }
          );
        } catch (_bookkeepingErr) {
        }
      }

      if (highestSupersedingRevision !== null && !options.revisionFloorRetry) {
        const markerAfterSkip = await getPendingSync(userId);
        const markerRevision = Number(markerAfterSkip && markerAfterSkip.revision);
        if (Number.isFinite(markerRevision) && highestSupersedingRevision > markerRevision) {
          await PendingSync.findOneAndUpdate(
            { user: userId },
            { $max: { revision: highestSupersedingRevision } },
            { upsert: true, new: true, setDefaultsOnInsert: true }
          );
          return repairIfPending(userId, { ...options, revisionFloorRetry: true });
        }
      }
    }

    // Recompute stale reservations without releasing another writer's claim.
    const current = await getPendingSync(userId);

    const staleBudgetReservations = ((current && current.reservedBudgetMonths) || []).filter(
      (r) => new Date(r.reservedAt).getTime() < staleThreshold
    );
    const staleReportReservations = ((current && current.reservedReports) || []).filter(
      (r) => new Date(r.reservedAt).getTime() < staleThreshold
    );
    const reportReservationStale = staleReportReservations.length > 0;
    const staleUserWideReservations = ((current && current.reservedUserWideReservations) || []).filter(
      (r) => new Date(r.reservedAt).getTime() < staleThreshold
    );
    const userWideReservationStale = staleUserWideReservations.length > 0;

    const hasTier2Work = staleBudgetReservations.length > 0 || reportReservationStale || userWideReservationStale;
    const tier2Revision = hasTier2Work
      ? await allocateRepairRevision(userId)
      : current
      ? current.revision
      : undefined;
    for (const r of staleBudgetReservations) {
      try {
        await recalculateBudget(userId, r.month, { fenceRevision: tier2Revision });
      } catch (err) {
        budgetRepairFailed = true;
        try {
          await PendingSync.updateOne(
            { user: userId },
            { $set: { lastError: sanitizeError(err), lastAttemptAt: new Date() } }
          );
        } catch (_e) {
        }
      }
    }

    if (reportReservationStale) {
      try {
        await refreshReport(userId, { fenceRevision: tier2Revision, ...(options.skipReportCache && { skipCache: true }) });
      } catch (err) {
        reportRepairFailed = true;
        try {
          await PendingSync.updateOne(
            { user: userId },
            { $set: { lastError: sanitizeError(err), lastAttemptAt: new Date() } }
          );
        } catch (_e) {
        }
      }
    }

    if (userWideReservationStale) {
      try {
        const existingBudgetMonths = await BudgetModel.find({ userId }).select("month").lean();
        for (const doc of existingBudgetMonths) {
          const monthAnchor = getMonthAnchorFromKey(doc.month);
          if (!monthAnchor) continue;
          try {
            await recalculateBudget(userId, monthAnchor, { fenceRevision: tier2Revision });
          } catch (err) {
            budgetRepairFailed = true;
            try {
              await PendingSync.updateOne(
                { user: userId },
                { $set: { lastError: sanitizeError(err), lastAttemptAt: new Date() } }
              );
            } catch (_e) {
            }
          }
        }
      } catch (err) {
        // A failed search leaves the affected months unknown.
        budgetRepairFailed = true;
        try {
          await PendingSync.updateOne(
            { user: userId },
            { $set: { lastError: sanitizeError(err), lastAttemptAt: new Date() } }
          );
        } catch (_e) {
        }
      }
    }

    const after = await getPendingSync(userId);
    const stillPending = Boolean(
      after &&
        (after.pendingBudgetMonths.length > 0 ||
          after.reportPending ||
          (after.reservedBudgetMonths && after.reservedBudgetMonths.length > 0) ||
          (after.reservedReports && after.reservedReports.length > 0) ||
          (after.reservedUserWideReservations && after.reservedUserWideReservations.length > 0) ||
          Boolean(after.reservedReport && after.reservedReport.token) ||
          Boolean(after.reservedUserWide && after.reservedUserWide.token))
    );

    return {
      attempted:
        hasTier1 ||
        staleBudgetReservations.length > 0 ||
        reportReservationStale ||
        userWideReservationStale ||
        legacyReportPromoted ||
        legacyUserWidePromoted,
      revisionMatchedOnClear,
      budgetRepairFailed,
      reportRepairFailed,
      stillPending,
    };
  } catch (err) {
    console.error("syncRecoveryService.repairIfPending failed:", sanitizeError(err));
    return { attempted: false, stillPending: true, repairLookupFailed: true };
  }
}

// A sync failure must not turn a committed write into an error.
async function synchronizeDerivedData({
  userId,
  budgetDates = [],
  budgetTokens = [],
  reportToken = null,
  userWideToken = null,
  skipReportCache = false,
} = {}) {
  const revision = await confirm({
    userId,
    budgetDates,
    confirmReport: true,
    budgetTokens,
    reportToken,
    userWideToken,
  });

  const failedBudgetDates = [];
  const repairedBudgetDates = [];
  let budgetStatus = "synchronized";
  let reportStatus = "synchronized";
  let firstError = null;

  for (const date of budgetDates) {
    try {
      const result = await recalculateBudget(userId, date, { fenceRevision: revision });
      if (result && result.skipped) {
        failedBudgetDates.push(date);
        budgetStatus = "pending";
      } else {
        repairedBudgetDates.push(date);
      }
    } catch (err) {
      failedBudgetDates.push(date);
      budgetStatus = "pending";
      firstError = firstError || err;
    }
  }

  let reportCleared = false;
  try {
    const result = await refreshReport(userId, { fenceRevision: revision, ...(skipReportCache && { skipCache: true }) });
    if (result && result.skipped) {
      reportStatus = "pending";
    } else {
      reportCleared = true;
    }
  } catch (err) {
    reportStatus = "pending";
    firstError = firstError || err;
  }

  await clearIfRevisionMatches({
    userId,
    revision,
    repairedBudgetMonths: repairedBudgetDates,
    reportCleared,
  });

  if (budgetStatus === "pending" || reportStatus === "pending") {
    try {
      await PendingSync.updateOne(
        { user: userId },
        { $set: { lastError: sanitizeError(firstError), lastAttemptAt: new Date() } }
      );
    } catch (_bookkeepingErr) {
    }
  }

  const recoveryPending = budgetStatus === "pending" || reportStatus === "pending";

  return {
    status: recoveryPending ? "pending" : "synchronized",
    budget: budgetStatus,
    report: reportStatus,
    recoveryPending,
  };
}

async function evaluateCategoryBudgetAlertsSafely(options) {
  try {
    const dates = options?.categoryAlertDates ?? options?.budgetDates;
    if (!Array.isArray(dates) || dates.length === 0) return;
    const { evaluateCategoryBudgetAlerts } = require("./BudgetServices/categoryBudgetAlert.service");
    await evaluateCategoryBudgetAlerts({ userId: options.userId, dates });
  } catch (err) {
    console.error("syncRecoveryService: category budget alert evaluation failed:", sanitizeError(err));
  }
}

async function synchronizeAfterMutation(options = {}) {
  let result;
  try {
    result = await synchronizeDerivedData(options);
  } catch (err) {
    console.error("syncRecoveryService.synchronizeAfterMutation deferred:", sanitizeError(err));
    result = {
      status: "pending",
      budget: "pending",
      report: "pending",
      recoveryPending: true,
    };
  }
  await evaluateCategoryBudgetAlertsSafely(options);
  return result;
}

module.exports = {
  RESERVATION_STALE_MS,
  markPending,
  reserve,
  confirm,
  abandon,
  getPendingSync,
  clearIfRevisionMatches,
  allocateRepairRevision,
  repairIfPending,
  synchronizeAfterMutation,
};
