"use strict";

const { RecurringExpenseModel } = require("../../models/RecurringExpense");
const { normalizeCategory } = require("../../utils/categoryNormalization");
const { normalizeExpenseAmount } = require("../../utils/money");
const { withMinorFields } = require("../../utils/moneyView");
const { calendarDateInZone, resolveTimeZone, advanceOneMonth, nextPayment } = require("./upcomingProjection");

const MONEY_FIELDS = ["expenseAmount"];

function toPublicShape(doc) {
  if (!doc) return null;
  const plain = typeof doc.toObject === "function" ? doc.toObject() : doc;
  const shaped = {
    id: String(plain._id),
    expenseId: plain.expenseId ? String(plain.expenseId) : null,
    expenseName: plain.expenseName,
    expenseCategory: plain.expenseCategory,
    expenseAmount: plain.expenseAmount,
    expenseAmountMinor: plain.expenseAmountMinor,
    status: plain.status,
    recurrenceFrequency: plain.recurrenceFrequency,
    lastLoggedDate: plain.lastLoggedDate,
    nextDueDate: plain.nextDueDate,
    nextPaymentDay: nextPayment(plain, resolveTimeZone(process.env.APP_TIME_ZONE))?.day ?? null,
    pausedAt: plain.pausedAt ?? null,
    resumedAt: plain.resumedAt ?? null,
    endedAt: plain.endedAt ?? null,
    endDate: plain.endDate ?? null,
    skippedDates: Array.isArray(plain.skippedDates) ? plain.skippedDates : [],
    scheduleVersion: plain.scheduleVersion,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  };
  return withMinorFields(shaped, MONEY_FIELDS);
}

async function listDefinitions(userId) {
  const docs = await RecurringExpenseModel.find({ userId }).sort({ nextDueDate: 1 }).lean();
  return docs.map(toPublicShape);
}

async function getDefinition(userId, id) {
  const doc = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  return toPublicShape(doc);
}

// Recheck ownership and version only after a conditional update misses.
async function resolveMutationFailure(userId, id) {
  const current = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  if (!current) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: false, reason: "version_conflict", current: toPublicShape(current) };
}

async function pauseDefinition(userId, id, scheduleVersion) {
  const existing = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.status === "ended") return { ok: false, reason: "already_ended" };
  if (existing.status === "paused") return { ok: false, reason: "already_paused" };

  const updated = await RecurringExpenseModel.findOneAndUpdate(
    { _id: id, userId, status: "active", scheduleVersion, posting: { $ne: true } },
    { $set: { status: "paused", pausedAt: new Date() }, $inc: { scheduleVersion: 1 } },
    { new: true }
  ).lean();

  if (!updated) return resolveMutationFailure(userId, id);
  return { ok: true, definition: toPublicShape(updated) };
}

async function resumeDefinition(userId, id, scheduleVersion) {
  const existing = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.status === "ended") return { ok: false, reason: "already_ended" };
  if (existing.status === "active") return { ok: false, reason: "already_active" };

  const updated = await RecurringExpenseModel.findOneAndUpdate(
    { _id: id, userId, status: "paused", scheduleVersion, posting: { $ne: true } },
    { $set: { status: "active", resumedAt: new Date() }, $inc: { scheduleVersion: 1 } },
    { new: true }
  ).lean();

  if (!updated) return resolveMutationFailure(userId, id);
  return { ok: true, definition: toPublicShape(updated) };
}

async function endDefinition(userId, id, scheduleVersion) {
  const existing = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.status === "ended") return { ok: false, reason: "already_ended" };

  const updated = await RecurringExpenseModel.findOneAndUpdate(
    { _id: id, userId, status: { $in: ["active", "paused"] }, scheduleVersion, posting: { $ne: true } },
    { $set: { status: "ended", endedAt: new Date() }, $inc: { scheduleVersion: 1 } },
    { new: true }
  ).lean();

  if (!updated) return resolveMutationFailure(userId, id);
  return { ok: true, definition: toPublicShape(updated) };
}

const EDITABLE_FIELDS = ["expenseName", "expenseCategory", "expenseAmount", "nextDueDate", "endDate"];

function normalizeDate(rawValue) {
  const parsed = new Date(rawValue);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed;
}

function buildEditUpdates(body) {
  const updates = {};

  if (Object.prototype.hasOwnProperty.call(body, "expenseName")) {
    const name = typeof body.expenseName === "string" ? body.expenseName.trim() : "";
    if (!name) return { ok: false, reason: "invalid_name" };
    updates.expenseName = name;
  }

  if (Object.prototype.hasOwnProperty.call(body, "expenseCategory")) {
    const normalizedCategory = normalizeCategory(body.expenseCategory);
    if (normalizedCategory === null) return { ok: false, reason: "invalid_category" };
    updates.expenseCategory = normalizedCategory;
  }

  if (Object.prototype.hasOwnProperty.call(body, "expenseAmount")) {
    const normalizedAmount = normalizeExpenseAmount(body.expenseAmount);
    if (normalizedAmount === null) return { ok: false, reason: "invalid_amount" };
    updates.expenseAmount = normalizedAmount;
  }

  if (Object.prototype.hasOwnProperty.call(body, "nextDueDate")) {
    const normalizedDate = normalizeDate(body.nextDueDate);
    if (normalizedDate === undefined) return { ok: false, reason: "invalid_next_due_date" };
    if (normalizedDate.getTime() < Date.now()) {
      // The worker cannot honor a schedule that moves backwards.
      return { ok: false, reason: "next_due_date_in_past" };
    }
    updates.nextDueDate = normalizedDate;
  }

  if (Object.prototype.hasOwnProperty.call(body, "endDate")) {
    if (body.endDate === null) {
      updates.endDate = null;
    } else {
      const normalizedDate = normalizeDate(body.endDate);
      if (normalizedDate === undefined) return { ok: false, reason: "invalid_end_date" };
      updates.endDate = normalizedDate;
    }
  }

  return { ok: true, updates };
}

async function editDefinition(userId, id, body, scheduleVersion) {
  const existing = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.status === "ended") return { ok: false, reason: "already_ended" };

  const providedFields = EDITABLE_FIELDS.filter((f) =>
    Object.prototype.hasOwnProperty.call(body, f)
  );
  if (providedFields.length === 0) {
    return { ok: false, reason: "no_fields_provided" };
  }

  const validation = buildEditUpdates(body);
  if (!validation.ok) return validation;

  const updated = await RecurringExpenseModel.findOneAndUpdate(
    { _id: id, userId, status: { $ne: "ended" }, scheduleVersion, posting: { $ne: true } },
    { $set: validation.updates, $inc: { scheduleVersion: 1 } },
    { new: true }
  ).lean();

  if (!updated) return resolveMutationFailure(userId, id);
  return { ok: true, definition: toPublicShape(updated) };
}

async function skipOccurrence(userId, id, date, scheduleVersion) {
  const existing = await RecurringExpenseModel.findOne({ _id: id, userId }).lean();
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.status === "ended") return { ok: false, reason: "already_ended" };
  if (existing.status === "paused") return { ok: false, reason: "already_paused" };

  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, reason: "invalid_date" };
  }

  const skipped = Array.isArray(existing.skippedDates) ? existing.skippedDates : [];
  if (skipped.includes(date)) {
    return { ok: false, reason: "already_skipped" };
  }

  const timeZone = resolveTimeZone(process.env.APP_TIME_ZONE);
  const currentNextDueCalendar = calendarDateInZone(new Date(existing.nextDueDate), timeZone);

  if (date < currentNextDueCalendar) {
    return { ok: false, reason: "invalid_date_in_past" };
  }

  const updateOps = {
    $addToSet: { skippedDates: date },
    $inc: { scheduleVersion: 1 },
  };

  if (date === currentNextDueCalendar) {
    let nextDue = advanceOneMonth(new Date(existing.nextDueDate));
    const allSkipped = new Set([...skipped, date]);
    while (allSkipped.has(calendarDateInZone(nextDue, timeZone))) {
      nextDue = advanceOneMonth(nextDue);
    }
    if (existing.endDate && nextDue > new Date(existing.endDate)) {
      updateOps.$set = { nextDueDate: nextDue, status: "ended", endedAt: new Date() };
    } else {
      updateOps.$set = { nextDueDate: nextDue };
    }
  }

  const updated = await RecurringExpenseModel.findOneAndUpdate(
    // Check the due date too because the worker advances without bumping the version.
    { _id: id, userId, status: "active", scheduleVersion, nextDueDate: existing.nextDueDate, posting: { $ne: true } },
    updateOps,
    { new: true }
  ).lean();

  if (!updated) return resolveMutationFailure(userId, id);
  return { ok: true, definition: toPublicShape(updated) };
}

module.exports = {
  listDefinitions,
  getDefinition,
  pauseDefinition,
  resumeDefinition,
  endDefinition,
  editDefinition,
  skipOccurrence,
  toPublicShape,
  buildEditUpdates,
};
