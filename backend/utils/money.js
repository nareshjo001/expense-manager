"use strict";

const MINOR_UNITS_PER_RUPEE = 100;

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function assertFiniteNumber(value, fnName) {
  if (!isFiniteNumber(value)) {
    throw new TypeError(`${fnName}: expected a finite number, got ${JSON.stringify(value)}`);
  }
}

function toMinorUnits(rupees) {
  assertFiniteNumber(rupees, "toMinorUnits");
  // Shift decimal digits before rounding to avoid floating-point drift.
  const [digits, exponent = "0"] = Math.abs(rupees).toString().split("e");
  const magnitude = Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  return rupees < 0 ? -magnitude : magnitude;
}

function normalizeExpenseAmount(raw, { signed = false } = {}) {
  if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  const minor = toMinorUnits(value);
  if (!Number.isSafeInteger(minor) || (!signed && minor <= 0)) return null;
  const amount = toRupees(minor);
  return toMinorUnits(amount) === minor ? amount : null;
}

function toRupees(minorUnits) {
  assertFiniteNumber(minorUnits, "toRupees");
  return minorUnits / MINOR_UNITS_PER_RUPEE;
}

// Keep existing rupee values authoritative until the migration is verified.
function readMinor(record, field) {
  const rupees = record?.[field];
  const minor = isFiniteNumber(rupees) ? toMinorUnits(rupees) : record?.[field + "Minor"];
  return Number.isSafeInteger(minor) ? minor : null;
}

function readRupees(record, field) {
  const minor = readMinor(record, field);
  return minor === null ? null : toRupees(minor);
}

function roundMoney(rupees) {
  return toRupees(toMinorUnits(rupees));
}

function sumMinor(minorUnitsList) {
  if (!Array.isArray(minorUnitsList)) {
    throw new TypeError(`sumMinor: expected an array, got ${JSON.stringify(minorUnitsList)}`);
  }
  return minorUnitsList.reduce((total, value) => {
    assertFiniteNumber(value, "sumMinor");
    return total + value;
  }, 0);
}

function formatMoneyMinor(minorUnits, { locale = "en-IN", currency = "INR" } = {}) {
  assertFiniteNumber(minorUnits, "formatMoneyMinor");
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(toRupees(minorUnits));
}

function parseAmountInput(raw) {
  if (typeof raw === "number") {
    return isFiniteNumber(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(/,/g, "").trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return null;
  }
  const value = Number(cleaned);
  return isFiniteNumber(value) ? value : null;
}

module.exports = {
  MINOR_UNITS_PER_RUPEE,
  readMinor,
  readRupees,
  normalizeExpenseAmount,
  toMinorUnits,
  toRupees,
  roundMoney,
  sumMinor,
  formatMoneyMinor,
  parseAmountInput,
};
