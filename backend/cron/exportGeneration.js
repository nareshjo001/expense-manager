"use strict";

const cron = require("node-cron");
const fs = require("fs/promises");
const { EXPORTS_DIR, exportPath, removeExportFile } = require("../Services/ExportServices/exportFile");
const { finishExportDeletion, generateDownloadToken } = require("../Services/ExportServices/exportRequestService");
const ExportRequest = require("../models/ExportRequest");
const { generateExportPayload } = require("../Services/ExportServices/exportGenerationService");
const { EXPORT_STATUSES, EXPORT_EXPIRY_HOURS, buildExportFileName } = require("../utils/exportTypes");
const { runWithLease } = require("../utils/jobLease");
const { logEvent } = require("../utils/logger");

const JOB_NAME = "exportGeneration";
const LEASE_TTL_MS = 5 * 60 * 1000;

// The job lease and each export claim can expire independently.
cron.schedule("*/2 * * * *", async () => {
  await runWithLease(JOB_NAME, LEASE_TTL_MS, runExportGenerationJob, { failOpen: false });
});

function claimFilter(request) {
  return {
    _id: request._id,
    status: EXPORT_STATUSES.PROCESSING,
    downloadToken: request.downloadToken,
    updatedAt: request.updatedAt,
  };
}

async function claimExportRequest(request) {
  if (request.status === EXPORT_STATUSES.QUEUED) {
    return ExportRequest.findOneAndUpdate(
      { _id: request._id, status: EXPORT_STATUSES.QUEUED },
      { $set: { status: EXPORT_STATUSES.PROCESSING } },
      { returnDocument: "after" }
    );
  }

  // Renew the exact claim before touching its file.
  const stale = await ExportRequest.findOneAndUpdate(
    claimFilter(request),
    { $set: { updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!stale) return null;
  await removeExportFile(stale);

  return ExportRequest.findOneAndUpdate(
    claimFilter(stale),
    { $set: { downloadToken: generateDownloadToken(), filePath: null } },
    { returnDocument: "after" }
  );
}

async function generate(claimed) {
  const filter = claimFilter(claimed);
  let output;
  let opened = false;
  try {
    const { content, rowCount } = await generateExportPayload({
      userId: claimed.userId,
      domain: claimed.domain,
      format: claimed.format,
      dateFrom: claimed.dateFrom,
      dateTo: claimed.dateTo,
      calendarTimeZone: claimed.calendarTimeZone,
    });

    const filePath = exportPath(claimed);
    await fs.mkdir(EXPORTS_DIR, { recursive: true });
    const file = await fs.open(filePath, "wx", 0o600);
    opened = true;
    let owned;
    try {
      // Check ownership after opening because deletion can unlink an open file.
      owned = await ExportRequest.exists(filter);
      if (owned) await file.writeFile(content, "utf8");
    } finally {
      await file.close();
    }
    if (!owned) {
      await removeExportFile(claimed);
      return;
    }

    const readyAt = new Date();
    output = {
      status: EXPORT_STATUSES.READY,
      filePath,
      fileName: buildExportFileName(claimed.domain, claimed.format, readyAt),
      rowCount,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      readyAt,
      expiresAt: new Date(readyAt.getTime() + EXPORT_EXPIRY_HOURS * 60 * 60 * 1000),
      errorMessage: null,
    };
  } catch (err) {
    if (opened) await removeExportFile(claimed);
    const result = await ExportRequest.updateOne(filter, {
      $set: { status: EXPORT_STATUSES.FAILED, errorMessage: "Export generation failed" },
    });
    if (result.matchedCount === 1) {
      logEvent({ level: "error", scope: "export-generation", event: "export_failed",
        requestId: String(claimed._id), errorCode: err?.code || null });
    }
    return;
  }

  // A lost response can hide a successful commit.
  const result = await ExportRequest.updateOne(filter, { $set: output });
  if (result.matchedCount === 0) {
    await removeExportFile(claimed);
  } else if (result.matchedCount === 1) {
    logEvent({ level: "info", scope: "export-generation", event: "export_ready",
      requestId: String(claimed._id), rowCount: output.rowCount });
  }
}

async function runExportGenerationJob(lease) {
  try {
    const cutoff = new Date(Date.now() - LEASE_TTL_MS);
    const pending = await ExportRequest.find({ deletePending: true });
    const stale = await ExportRequest.find({ status: EXPORT_STATUSES.PROCESSING, updatedAt: { $lte: cutoff } });
    const queued = await ExportRequest.find({ status: EXPORT_STATUSES.QUEUED });
    for (const request of [...pending, ...stale, ...queued]) {
      if (lease && typeof lease.isHeld === "function" && !lease.isHeld()) break;
      try {
        if (request.deletePending) {
          await finishExportDeletion(request);
          continue;
        }
        const claimed = await claimExportRequest(request);
        if (claimed) await generate(claimed);
      } catch {
        logEvent({ level: "error", scope: "export-generation", event: "export_deferred",
          requestId: String(request._id) });
      }
    }
  } catch {
    console.error("Export generation cron failed.");
  }
}

module.exports = { runExportGenerationJob };
