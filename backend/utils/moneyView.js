"use strict";

// The API half of the minor-units switch.
const { minorOnlyEnabled } = require("./moneyStorage");
const { toMinorUnits, readMinor, toRupees } = require("./money");

// Returns the integer-paise equivalent of a rupee value, or null when the value is absent or not finite.
function toMinorOrNull(rupees) {
  if (typeof rupees !== "number" || !Number.isFinite(rupees)) return null;
  try {
    return toMinorUnits(rupees);
  } catch {
    return null;
  }
}

// Adds a `<field>Minor` sibling for each named money field on a plain object.
function withMinorFields(source, fieldNames) {
  if (!source || typeof source !== "object") return source;

  const out = { ...source };
  for (const field of fieldNames) {
    const minor = readMinor(source, field);
    out[`${field}Minor`] = minor;
    if (source[field] == null && minor !== null) out[field] = toRupees(minor);
  }
  return out;
}

// Convenience for a list of documents.
function withMinorFieldsAll(list, fieldNames) {
  if (!Array.isArray(list)) return list;
  return list.map((item) => withMinorFields(item, fieldNames));
}

// Restore the existing API shape without adding rupees to persisted documents.
function moneyResponse(source, fields) {
  if (!source || !minorOnlyEnabled()) return source;
  const plain = typeof source.toObject === "function" ? source.toObject() : source;
  return withMinorFields(plain, fields);
}

module.exports = {
  moneyResponse,
  toMinorOrNull,
  withMinorFields,
  withMinorFieldsAll,
};
