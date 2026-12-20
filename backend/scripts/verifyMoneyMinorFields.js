// DAT-001 reconciliation, before and after the recorded cutover.
"use strict";

const { removalRecorded } = require("../utils/moneyStorage");
const { toMinorUnits } = require("../utils/money");

// Real MongoDB collection names, not the Mongoose model names: the 'budget' and 'recurringExpenses' models resolve to "budgets" and "recurringexpenses" (Mongoose pluralizes/lowercases; no schema sets an explicit `collection`).
const FIELD_MAP = [
  { collection: "expenses", legacyField: "expenseAmount", minorField: "expenseAmountMinor" },
  { collection: "incomes", legacyField: "incomeAmount", minorField: "incomeAmountMinor" },
  { collection: "budgets", legacyField: "budget", minorField: "budgetMinor" },
  { collection: "budgets", legacyField: "spent", minorField: "spentMinor" },
  { collection: "recurringexpenses", legacyField: "expenseAmount", minorField: "expenseAmountMinor" },
];

const MISMATCH_SAMPLE_LIMIT = 20;

// Compares every document that has both fields set, recomputing the expected minor value from the legacy value rather than trusting whatever the shadow field says.
async function verifyCollectionField({ db, collection, legacyField, minorField, minorOnly = false }) {
  const coll = db.collection(collection);
  const cursor = coll.find(
    {},
    { projection: { [legacyField]: 1, [minorField]: 1 } }
  );

  let scanned = 0;
  let checked = 0;
  let missingMinor = 0;
  let mismatches = 0;
  const mismatchSamples = [];

  // eslint-disable-next-line no-restricted-syntax
  for await (const doc of cursor) {
    scanned += 1;
    if (!Number.isSafeInteger(doc[minorField])) {
      missingMinor += 1;
      continue;
    }
    if (minorOnly) {
      checked += 1;
      if (Object.hasOwn(doc, legacyField)) mismatches += 1;
      continue;
    }
    if (!Object.hasOwn(doc, legacyField)) continue;
    checked += 1;
    const expectedMinor = Number.isFinite(doc[legacyField]) ? toMinorUnits(doc[legacyField]) : null;
    if (expectedMinor !== doc[minorField]) {
      mismatches += 1;
      if (mismatchSamples.length < MISMATCH_SAMPLE_LIMIT) {
        mismatchSamples.push({
          docId: String(doc._id),
          legacyValue: doc[legacyField],
          storedMinor: doc[minorField],
          expectedMinor,
        });
      }
    }
  }

  return { collection, legacyField, minorField, scanned, checked, mismatches, missingMinor, mismatchSamples };
}

async function verifyAll(db, { minorOnly = false } = {}) {
  const results = [];
  // eslint-disable-next-line no-restricted-syntax
  for (const spec of FIELD_MAP) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await verifyCollectionField({ db, ...spec, minorOnly }));
  }
  return results;
}

function summarize(results) {
  const totalChecked = results.reduce((sum, r) => sum + r.checked, 0);
  const totalMismatches = results.reduce((sum, r) => sum + r.mismatches, 0);
  const totalMissing = results.reduce((sum, r) => sum + r.missingMinor, 0);
  return { totalChecked, totalMismatches, totalMissing, clean: totalMismatches === 0 && totalMissing === 0 };
}

// Every original row must survive, with safe integer paise and no legacy key.
async function verifyRemoval(db, before) {
  const after = await verifyAll(db, { minorOnly: true });
  const summary = summarize(after);
  if (!summary.clean || !summary.totalChecked ||
      after.some((row, i) => row.checked !== row.scanned || (before && row.scanned !== before[i].scanned))) {
    throw new Error("Paise-only verification failed. Keep writes paused and review the database.");
  }
  return summary;
}

async function main() {
  require("dotenv").config();
  const mongoose = require("mongoose");
  const connectDB = require("../config/db");
  await connectDB();
  const db = mongoose.connection.db;
  const minorOnly = await removalRecorded(db);
  const results = await verifyAll(db, { minorOnly });
  const summary = summarize(results);

  if (!summary.totalChecked || results.some(row => row.scanned !== row.checked)) summary.clean = false;
  console.log(JSON.stringify({ minorOnly, summary, results }, null, 2));

  if (!summary.clean) {
    console.error(
      `verifyMoneyMinorFields: NOT clean -- ${summary.totalMismatches} mismatch(es), ` +
        `${summary.totalMissing} missing or invalid paise values. ` +
        "Require nonempty, complete coverage in the recorded storage mode."
    );
  }

  await mongoose.disconnect();
  process.exitCode = summary.clean ? 0 : 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error("verifyMoneyMinorFields crashed:", err);
    process.exit(1);
  });
}

module.exports = { FIELD_MAP, verifyCollectionField, verifyAll, verifyRemoval, summarize };
