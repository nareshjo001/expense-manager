"use strict";

const IMPORT_TEMPLATE_VERSION = 1;

const IMPORT_TARGET_FIELDS = Object.freeze({
  DATE: "date",
  AMOUNT: "amount",
  MERCHANT: "merchant",
  CATEGORY: "category",
});
const IMPORT_TARGET_FIELD_VALUES = Object.freeze(Object.values(IMPORT_TARGET_FIELDS));
const IMPORT_REQUIRED_TARGET_FIELDS = Object.freeze([
  IMPORT_TARGET_FIELDS.DATE,
  IMPORT_TARGET_FIELDS.AMOUNT,
  IMPORT_TARGET_FIELDS.MERCHANT,
]);

const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMPORT_ROWS = 5000;

const IMPORT_SESSION_STATUSES = Object.freeze({
  PREVIEWING: "previewing",
  COMMITTING: "committing",
  COMMITTED: "committed",
  EXPIRED: "expired",
});
const IMPORT_SESSION_STATUS_VALUES = Object.freeze(Object.values(IMPORT_SESSION_STATUSES));

const IMPORT_ROW_DECISIONS = Object.freeze({
  PENDING: "pending",
  ACCEPT: "accept",
  SKIP: "skip",
});
const IMPORT_ROW_DECISION_VALUES = Object.freeze(Object.values(IMPORT_ROW_DECISIONS));

const IMPORT_ROW_ERROR_CODES = Object.freeze({
  MISSING_DATE: "MISSING_DATE",
  INVALID_DATE: "INVALID_DATE",
  MISSING_AMOUNT: "MISSING_AMOUNT",
  INVALID_AMOUNT: "INVALID_AMOUNT",
  MISSING_MERCHANT: "MISSING_MERCHANT",
  MISSING_CATEGORY: "MISSING_CATEGORY",
});

const IMPORT_SESSION_RETENTION_HOURS = 24;

function isSessionEligibleForRetentionSweep(session, now) {
  if (!session) return false;
  if (session.status === IMPORT_SESSION_STATUSES.COMMITTED) return false;
  if (session.status === IMPORT_SESSION_STATUSES.EXPIRED) return false;
  if (!session.createdAt) return false;
  const ageMs = now.getTime() - new Date(session.createdAt).getTime();
  return ageMs > IMPORT_SESSION_RETENTION_HOURS * 60 * 60 * 1000;
}

module.exports = {
  IMPORT_TEMPLATE_VERSION,
  IMPORT_TARGET_FIELDS,
  IMPORT_TARGET_FIELD_VALUES,
  IMPORT_REQUIRED_TARGET_FIELDS,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  IMPORT_SESSION_STATUSES,
  IMPORT_SESSION_STATUS_VALUES,
  IMPORT_ROW_DECISIONS,
  IMPORT_ROW_DECISION_VALUES,
  IMPORT_ROW_ERROR_CODES,
  IMPORT_SESSION_RETENTION_HOURS,
  isSessionEligibleForRetentionSweep,
};
