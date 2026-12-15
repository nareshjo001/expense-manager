"use strict";

const cron = require("node-cron");
const Receipt = require("../models/Receipt");
const { RECEIPT_UNLINKED_RETENTION_DAYS } = require("../utils/receiptLifecycle");
const { deleteReceiptObject } = require("../Services/ReceiptServices/receiptStorageAdapter");
const { runWithLease } = require("../utils/jobLease");
const { logEvent } = require("../utils/logger");

const JOB_NAME = "receiptRetention";
const LEASE_TTL_MS = 5 * 60 * 1000;
const RETENTION_MS = RECEIPT_UNLINKED_RETENTION_DAYS * 24 * 60 * 60 * 1000;

cron.schedule("0 6 * * *", async () => {
  await runWithLease(JOB_NAME, LEASE_TTL_MS, runReceiptRetentionJob, { failOpen: true });
});

async function runReceiptRetentionJob(lease) {
  try {
    console.log("Receipt retention cron running:", new Date());

    const now = new Date();
    const cutoff = new Date(now.getTime() - RETENTION_MS);

    // Keep the strict cutoff consistent with retention eligibility.
    const eligible = { linkedExpenseId: null, uploadedAt: { $lt: cutoff } };
    const candidates = await Receipt.find(eligible);

    let deletedCount = 0;
    let storageDeleteFailedCount = 0;
    let recheckSkippedCount = 0;

    for (const receipt of candidates) {
      if (lease && typeof lease.isHeld === "function" && !lease.isHeld()) {
        console.warn("Receipt retention cron: lease lost mid-run, stopping early.");
        break;
      }

      try {
        // Claim the receipt before deletion so linking cannot race cleanup.
        const target = { ...eligible, _id: receipt._id, storageKey: receipt.storageKey };
        const startedAt = receipt.retentionStartedAt ?? now;
        const claimed = await Receipt.findOneAndUpdate(
          { ...target, retentionStartedAt: receipt.retentionStartedAt ?? null },
          { $set: { retentionStartedAt: startedAt } },
          { returnDocument: "after", projection: { storageKey: 1 } }
        );
        if (!claimed) {
          recheckSkippedCount += 1;
          continue;
        }

        try {
          await deleteReceiptObject(claimed.storageKey);
        } catch (storageErr) {
          storageDeleteFailedCount += 1;
          logEvent({
            level: "error",
            scope: "receipt-retention",
            event: "storage_delete_failed",
            receiptId: String(receipt._id),
            errorCode: (storageErr && storageErr.code) || null,
          });
          continue;
        }

        const removed = await Receipt.findOneAndDelete({ ...target, retentionStartedAt: startedAt });

        if (!removed) {
          recheckSkippedCount += 1;
          continue;
        }

        deletedCount += 1;
      } catch (itemErr) {
        storageDeleteFailedCount += 1;
        logEvent({
          level: "error",
          scope: "receipt-retention",
          event: "item_failed",
          receiptId: String(receipt._id),
          errorCode: (itemErr && itemErr.code) || null,
        });
      }
    }

    logEvent({
      level: "info",
      scope: "receipt-retention",
      event: "swept",
      candidateCount: candidates.length,
      deletedCount,
      storageDeleteFailedCount,
      recheckSkippedCount,
    });
  } catch {
    console.error("Receipt retention cron failed.");
  }
}

module.exports = { runReceiptRetentionJob };
