const { calendarParts, dayLabel } = require("../utils/appCalendar");
const reportCache = require('../cache/reportCache');
const { generateReport } = require("../analytics/reportGenerator");
const FinancialReport = require("../models/Report");
const { isCurrentReport } = require("../analytics/reportContractVersion");
const PendingSync = require("../models/PendingSync");

const persistAndCache = async (userId, generatedReport, options = {}) => {
  const { fenceRevision } = options;
  const isFenced = fenceRevision !== undefined && fenceRevision !== null;

  const filter = isFenced
    ? {
        user: userId,
        $or: [
          { syncRevision: { $exists: false } },
          { syncRevision: { $lte: fenceRevision } },
        ],
      }
    : { user: userId };

  const setFields = {
    user: userId,
    ...generatedReport,
  };
  if (isFenced) {
    setFields.syncRevision = fenceRevision;
  }
  const update = { $set: setFields };

  const savedReport = await FinancialReport.findOneAndUpdate(filter, update, {
    new: true,
    upsert: false,
    runValidators: true,
  }).lean();

  if (savedReport) {
    if (!options.skipCache) await reportCache.set(userId, savedReport, isFenced ? fenceRevision : null);
    return savedReport;
  }

  const existing = await FinancialReport.findOne({ user: userId }).lean();
  if (existing) {
    const skipped = { skipped: true, reason: 'superseded' };
    if (Number.isFinite(existing.syncRevision)) {
      skipped.currentRevision = existing.syncRevision;
    }
    return skipped;
  }

  return createFirstReport(userId, setFields, fenceRevision, isFenced, options);
};

async function createFirstReport(userId, setFields, fenceRevision, isFenced, options) {
  const filter = isFenced
    ? {
        user: userId,
        $or: [
          { syncRevision: { $exists: false } },
          { syncRevision: { $lte: fenceRevision } },
        ],
      }
    : { user: userId };

  try {
    const created = await FinancialReport.findOneAndUpdate(
      filter,
      { $set: setFields, $unset: { risk: "" } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    if (!options.skipCache) await reportCache.set(userId, created, isFenced ? fenceRevision : null);
    return created;
  } catch (err) {
    if (!err || err.code !== 11000) {
      throw err;
    }

    const retried = await FinancialReport.findOneAndUpdate(
      filter,
      { $set: setFields, $unset: { risk: "" } },
      { new: true, upsert: false, runValidators: true }
    ).lean();

    if (retried) {
      if (!options.skipCache) await reportCache.set(userId, retried, isFenced ? fenceRevision : null);
      return retried;
    }

    return { skipped: true, reason: 'superseded' };
  }
}

// Use the same calendar as the analytics context.
function isReportForToday(report, today) {
  if (!isCurrentReport(report)) return false;
  const { reportPeriod, generatedAt } = report.metadata;
  const { year, month } = calendarParts(today);
  if (reportPeriod?.year !== year || reportPeriod.month !== month) {
    return false;
  }
  if (typeof generatedAt !== "string") return false;
  const generated = new Date(generatedAt);
  return Number.isFinite(generated.getTime()) && generated.toISOString() === generatedAt &&
    dayLabel(generated) === dayLabel(today);
}

const getReport = async (userId) => {
  const today = new Date();
  const pendingSync = await PendingSync.findOne({ user: userId }).lean();
  const reportPending = Boolean(pendingSync && pendingSync.reportPending);
  const minAcceptableRevision = pendingSync ? pendingSync.revision : null;

  const isFreshEnough = (candidateRevision) => {
    if (reportPending) return false;
    if (minAcceptableRevision === null || minAcceptableRevision === undefined) return true;
    return (
      candidateRevision !== null &&
      candidateRevision !== undefined &&
      candidateRevision >= minAcceptableRevision
    );
  };

  const cachedEnvelope = await reportCache.getWithRevision(userId);

  if (cachedEnvelope) {
    if (isFreshEnough(cachedEnvelope.revision) && isReportForToday(cachedEnvelope.payload, today)) {
      console.log("Redis HIT");
      return cachedEnvelope.payload;
    }
    console.log(
      reportPending
        ? "Redis HIT (report recovery pending, bypassing cache)"
        : "Redis HIT (stale revision, contract or date, checking storage)"
    );
  } else {
    console.log("Redis MISS");
  }

  const report = await FinancialReport.findOne({ user: userId }).lean();

  if (report) {
    if (isFreshEnough(report.syncRevision) && isReportForToday(report, today)) {
      await reportCache.set(userId, report, report.syncRevision ?? null);
      return report;
    }
    console.log(
      reportPending
        ? "Stored report has a pending recovery marker, regenerating"
        : "Stored report has a stale contract, revision or date, regenerating"
    );
  }

  const generatedReport = await generateReport(userId);

  // Calendar and contract refreshes keep the current data revision.
  if (Number.isFinite(report?.syncRevision) && isFreshEnough(report.syncRevision)) {
    const saved = await persistAndCache(userId, generatedReport, { fenceRevision: report.syncRevision });
    if (!saved.skipped) return saved;
    const newer = await FinancialReport.findOne({ user: userId }).lean();
    if (newer?.syncRevision > report.syncRevision && isReportForToday(newer, today)) return newer;
    throw new Error("Report changed while refreshing analytics");
  }
  return persistAndCache(userId, generatedReport);
};

const refreshReport = async (userId, options = {}) => {
  const { fenceRevision } = options;

  const generatedReport = await generateReport(userId);

  return persistAndCache(userId, generatedReport, { fenceRevision, skipCache: options.skipCache });
};

module.exports = {
  getReport,
  refreshReport,
};
