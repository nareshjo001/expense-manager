"use strict";

const { createRequire } = require("node:module");
const backend = createRequire(require.resolve("../../backend/package.json"));
const { MongoClient } = backend("mongodb");
const { nextPayment } = backend("./Services/RecurringServices/upcomingProjection");
process.env.DOTENV_CONFIG_QUIET = "true";
const { removalRecorded } = backend("./utils/moneyStorage");
const { verifyAll, summarize } = backend("./scripts/verifyMoneyMinorFields");

const DAY = 24 * 60 * 60 * 1000;
const validDate = value => value instanceof Date && Number.isFinite(value.getTime());

async function observe(db, session, now = new Date()) {
  const options = { session, maxTimeMS: 15000 };
  const reader = {
    collection: name => ({
      find: (query, opts) => db.collection(name).find(query, { ...opts, ...options })
    })
  };
  const minorOnly = await removalRecorded(db, options);
  const results = await verifyAll(reader, { minorOnly });
  const totals = summarize(results);
  if (!totals.clean || totals.totalChecked === 0) return false;

  // Before the recorded cutover both fields are required. Afterwards any
  // returning rupee key fails the same snapshot check.
  for (const result of results) {
    const count = await db.collection(result.collection).countDocuments({}, options);
    if (count !== result.checked) return false;
  }

  const projection = { _id: 0, userId: 1, nextDueDate: 1, endDate: 1, skippedDates: 1 };
  const active = db.collection("recurringexpenses").find({ status: "active" }, { ...options, projection });
  for await (const schedule of active) {
    if (!validDate(schedule.nextDueDate) || (schedule.endDate != null && !validDate(schedule.endDate))) return false;
    const payment = nextPayment(schedule, "Asia/Kolkata");
    // Give the daily worker a full cycle before reporting an overdue occurrence.
    if (!payment || now - payment.due < DAY) continue;
    if (!schedule.userId) return false;
    const owner = await db.collection("users").findOne(
      { _id: schedule.userId }, { ...options, projection: { _id: 0, deletionRequestedAt: 1 } }
    );
    if (!owner?.deletionRequestedAt) return false;
  }
  return true;
}

async function run(uri) {
  if (!uri || !uri.startsWith("mongodb+srv://")) return false;
  const client = new MongoClient(uri, {
    appName: "DAT001Observation", retryWrites: false, maxPoolSize: 2,
    serverSelectionTimeoutMS: 15000, socketTimeoutMS: 30000
  });
  try {
    const db = client.db();
    if (db.databaseName !== "auth-db") return false;
    await client.connect();
    return await client.withSession({ snapshot: true }, session => observe(db, session));
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  run(process.env.DAT001_URI).catch(() => false).then(ok => {
    console.log(ok ? "DAT-001 observation passed." : "DAT-001 observation failed.");
    process.exitCode = ok ? 0 : 1;
  });
}

module.exports = { observe, run };
