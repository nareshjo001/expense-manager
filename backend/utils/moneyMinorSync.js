"use strict";
const { toMinorUnits, toRupees } = require("./money");
const { minorOnlyEnabled } = require("./moneyStorage");

function dualWriteEnabled() {
  return process.env.MONEY_MINOR_DUAL_WRITE_ENABLED === "true";
}

// Reject conflicting pairs and values that cannot round-trip through the rupee API.
function amountInPaise(rupees, minor, legacyField) {
  if (typeof rupees === "string" && rupees.trim()) rupees = Number(rupees);
  const value = rupees === undefined ? minor : toMinorUnits(rupees);
  if (!Number.isSafeInteger(value) || toMinorUnits(toRupees(value)) !== value ||
      (minor !== undefined && minor !== value) ||
      (legacyField === "incomeAmount" && value <= 0) ||
      (legacyField === "budget" && value < 0)) {
    throw new RangeError("Invalid or inconsistent amount for " + legacyField);
  }
  return value;
}

function convertDocument(doc, pairs) {
  for (const { legacyField, minorField } of pairs) {
    const changed = doc.isNew || doc.isModified(legacyField);
    if (!changed && !doc.isModified(minorField)) continue;
    const minor = doc.isNew || doc.isModified(minorField) ? doc[minorField] : undefined;
    doc[minorField] = amountInPaise(changed ? doc[legacyField] : undefined, minor, legacyField);
    if (doc[legacyField] !== undefined) doc[legacyField] = undefined;
  }
}

function convertUpdate(update, pairs, insertFilter) {
  if (Array.isArray(update)) throw new Error("Unsupported money update pipeline");
  // Keep insert-only fields in $setOnInsert so retries never change a schedule.
  for (const { legacyField, minorField } of pairs) {
    // MongoDB copies equality filters into upserts even if $set is clean.
    if (insertFilter && (Object.hasOwn(insertFilter, legacyField) || Object.hasOwn(insertFilter, minorField) ||
        Object.keys(insertFilter).some(key => key.startsWith("$")))) {
      throw new Error("Use identity fields for money upserts");
    }
    for (const [op, values] of Object.entries(update)) {
      if (!op.startsWith("$") || op === "$set" || op === "$setOnInsert") continue;
      if (Object.hasOwn(values, legacyField) || Object.hasOwn(values, minorField) ||
          (op === "$rename" && Object.values(values).some(v => v === legacyField || v === minorField))) {
        throw new Error("Unsupported money update operator");
      }
    }
    for (const values of [update, update.$set, update.$setOnInsert]) {
      if (!values || (!Object.hasOwn(values, legacyField) && !Object.hasOwn(values, minorField))) continue;
      values[minorField] = amountInPaise(values[legacyField], values[minorField], legacyField);
      delete values[legacyField];
    }
    if (insertFilter && ![update, update.$set, update.$setOnInsert].some(v => v && Object.hasOwn(v, minorField))) {
      // Budget creation and the spending recalculation are separate writes.
      if (minorField !== "spentMinor") throw new Error("Missing amount on money upsert");
      update.$setOnInsert ??= {};
      update.$setOnInsert.spentMinor = 0;
    }
  }
}

function attachMoneyMinorSync(schema, fieldPairs) {
  schema.pre("validate", function validateMinor() {
    if (minorOnlyEnabled()) convertDocument(this, fieldPairs);
  });

  // These alternate paths bypass document or query middleware. The app uses
  // save/create and atomic updates, including for CSV rows and Atlas posts.
  for (const op of ["bulkWrite", "insertMany", "replaceOne", "findOneAndReplace"]) {
    schema.pre(op, function requireMoneyHooks() {
      if (minorOnlyEnabled()) throw new Error("Use save or an atomic money update");
    });
  }
  schema.pre("save", function preSaveMoneyMinorSync() {
    if (minorOnlyEnabled()) return convertDocument(this, fieldPairs);
    for (const { legacyField, minorField } of fieldPairs) {
      const isNew = this.isNew;
      if (!dualWriteEnabled() && (isNew || this[minorField] == null)) continue;
      const legacyChanged = this.isModified(legacyField);
      if (!isNew && !legacyChanged) {
        continue;
      }
      const legacyValue = this[legacyField];
      if (typeof legacyValue === "number" && Number.isFinite(legacyValue)) {
        this[minorField] = toMinorUnits(legacyValue);
      }
    }
  });

  const queryHooks = ["findOneAndUpdate", "updateOne", "updateMany"];
  for (const hookName of queryHooks) {
    schema.pre(hookName, async function preUpdateMoneyMinorSync() {
      const update = this.getUpdate();
      if (!update || typeof update !== "object") return;
      if (minorOnlyEnabled()) {
        const insertFilter = this.getOptions().upsert ? this.getFilter() : null;
        convertUpdate(update, fieldPairs, insertFilter);
        this.setUpdate(update);
        return;
      }
      const setTarget = update.$set && typeof update.$set === "object" ? update.$set : update;
      for (const { legacyField, minorField } of fieldPairs) {
        if (!Object.prototype.hasOwnProperty.call(setTarget, legacyField)) {
          continue;
        }
        const legacyValue = setTarget[legacyField];
        if (typeof legacyValue === "number" && Number.isFinite(legacyValue)) {
          if (!dualWriteEnabled() && !Object.hasOwn(setTarget, minorField)) {
            // Preserve already backfilled pairs during a rollout rollback.
            if (!this.model) continue;
            const filter = { $and: [this.getFilter(), { [minorField]: { $exists: true } }] };
            const exists = this.model.exists(filter);
            const session = this.getOptions().session;
            if (session) exists.session(session);
            if (!(await exists)) continue;
          }
          setTarget[minorField] = toMinorUnits(legacyValue);
        }
      }
      this.setUpdate(update);
    });
  }
}

module.exports = { attachMoneyMinorSync, dualWriteEnabled };
