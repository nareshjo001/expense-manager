"use strict";

const mongoose = require("mongoose");
const { UserModel, ExpenseModel } = require("../../config/Schemas");
const { isRedisAvailable } = require("../../config/redis");
const { RecurringExpenseModel } = require("../../models/RecurringExpense");
const Notification = require("../../models/Notification");
const { clearUserExpenseCache } = require("../../utils/expenseCache");
const { readMinor, toMinorUnits, toRupees } = require("../../utils/money");
const { sendPush } = require("../push.service");
const { reserve, repairIfPending, synchronizeAfterMutation } = require("../syncRecoveryService");
const { advanceOneMonth, calendarDateInZone, resolveTimeZone } = require("./upcomingProjection");
const { buildOccurrence } = require("./occurrence");

const RUN_ID = "recurring";
const LEASE_MS = 10 * 60 * 1000;

function planOccurrence(row, now) {
  const due = row.nextDueDate;
  if (row.endDate && due > row.endDate) {
    return {
      update: { $set: { status: "ended", endedAt: now } },
      notice: {
        type: "recurring-expense-ended",
        title: "Recurring Expense Ended",
        message: row.expenseName + " has reached its end date and will no longer be logged.",
      },
    };
  }

  const advance = { lastLoggedDate: now, nextDueDate: advanceOneMonth(due) };
  const date = calendarDateInZone(due, resolveTimeZone(process.env.APP_TIME_ZONE));
  if (row.skippedDates?.includes(date)) {
    return { update: { $set: advance, $pull: { skippedDates: date } } };
  }

  const minor = readMinor(row, "expenseAmount");
  if (!minor || minor <= 0 || toMinorUnits(toRupees(minor)) !== minor ||
      (row.expenseAmount != null && !Number.isFinite(row.expenseAmount)) ||
      (row.expenseAmountMinor != null && row.expenseAmountMinor !== minor)) {
    throw new Error("Invalid recurring amount");
  }
  return {
    update: { $set: advance },
    expense: { ...buildOccurrence(row, minor, due), expenseAmountMinor: minor },
    notice: {
      type: "recurring-expense",
      title: "Recurring Expense Added \u{1F4B8}",
      message: row.expenseName + " has been logged \u2705",
    },
  };
}

async function postOne(row, now, runs, owner) {
  const { userId, nextDueDate } = row;
  const filter = {
    _id: row._id, userId, nextDueDate, status: "active",
    scheduleVersion: row.scheduleVersion ?? null, posting: { $ne: true },
  };
  return mongoose.connection.transaction(async (session) => {
    const current = await RecurringExpenseModel.findOne(filter).session(session).lean();
    if (!current || !await UserModel.exists({ _id: userId, deletionRequestedAt: null }).session(session)) return null;

    const plan = planOccurrence(current, now);
    const changed = await RecurringExpenseModel.updateOne(filter, plan.update, { session });
    if (!changed.matchedCount) return null;

    // Fence stale owners and remember committed schedules across retries.
    const marker = { processed: row._id };
    if (plan.expense) marker.pending = userId;
    const locked = await runs.updateOne(
      { ...owner, processed: { $ne: row._id } }, { $addToSet: marker }, { session }
    );
    if (!locked.matchedCount) throw new Error("Recurring lease lost");

    let sync;
    if (plan.expense) {
      const budgetDates = [nextDueDate];
      const reserved = await reserve({ userId, budgetDates, reserveReport: true, session });
      const expense = await new ExpenseModel(plan.expense).save({ session });
      plan.notice.relatedId = expense._id;
      sync = {
        userId, budgetDates,
        budgetTokens: reserved.budgetReservations.map((item) => item.token),
        reportToken: reserved.reportReservation.token,
      };
    }
    if (!plan.notice) return null;
    const notice = await new Notification({ userId, ...plan.notice }).save({ session });
    return { sync, notice };
  });
}

async function deliver(notice) {
  const { userId, title, message, type } = notice;
  const result = await sendPush(String(userId), title, message, { type }).catch(() => ({ success: false }));
  const status = result.success ? { pushStatus: "sent" } : result.suppressed
    ? { pushStatus: "suppressed" }
    : { pushStatus: "failed", retryCount: 1, nextRetryAt: new Date(Date.now() + 300000) };
  await Notification.updateOne({ _id: notice._id, pushStatus: "pending" }, { $set: status });
}

async function syncUser(runs, owner, userId, sync, deferred) {
  const skipReportCache = !isRedisAvailable();
  if (!skipReportCache) await clearUserExpenseCache(userId);
  const pending = sync
    ? (await synchronizeAfterMutation({ ...sync, skipReportCache })).recoveryPending
    : (await repairIfPending(userId, { skipReportCache })).stillPending;
  if (pending) deferred.add(String(userId));
  if (!deferred.has(String(userId))) await runs.updateOne(owner, { $pull: { pending: userId } });
  return !pending;
}

async function runAtlasRecurring(signedAt, now, start) {
  const runs = mongoose.connection.db.collection("atlasRecurringRuns");
  const day = now.toISOString().slice(0, 10);
  const owner = { _id: RUN_ID, signedAt };
  let state;
  try {
    state = await runs.findOneAndUpdate(
      { _id: RUN_ID, signedAt: { $lt: signedAt }, lockedUntil: { $lte: now } },
      { $set: { signedAt, lockedUntil: new Date(now.getTime() + LEASE_MS) } },
      { upsert: true, returnDocument: "after", includeResultMetadata: false }
    );
  } catch (err) {
    if (err.code === 11000) return 409;
    throw err;
  }

  let complete = false;
  try {
    if (state.completedDay === day) return 204;
    if (state.day !== day) {
      await runs.updateOne(owner, { $set: { day, processed: [] } });
    }
    const processed = state.day === day ? state.processed : [];
    let failed = false;
    const deferred = new Set();
    for (const userId of state.pending || []) {
      if (!await UserModel.exists({ _id: userId, deletionRequestedAt: null })) {
        await runs.updateOne(owner, { $pull: { pending: userId } });
      } else if (!await syncUser(runs, owner, userId, null, deferred)) failed = true;
    }

    const due = RecurringExpenseModel.find({
      status: "active", nextDueDate: { $lte: now }, _id: { $nin: processed },
    }).lean().cursor();
    for await (const row of due) {
      if (row.posting || row.nextDueDate < start) {
        failed = true;
        continue;
      }
      try {
        const result = await postOne(row, now, runs, owner);
        if (!result) continue;
        if (result.sync && !await syncUser(runs, owner, row.userId, result.sync, deferred)) failed = true;
        await deliver(result.notice);
      } catch {
        deferred.add(String(row.userId));
        failed = true;
      }
    }
    complete = !failed;
    return complete ? 204 : 503;
  } finally {
    const updates = { lockedUntil: new Date(0) };
    if (complete) updates.completedDay = day;
    await runs.updateOne(owner, { $set: updates });
  }
}

module.exports = { runAtlasRecurring, planOccurrence };
