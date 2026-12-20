"use strict";

const REMOVAL_ID = "20260910-remove-legacy-money-fields";

function minorOnlyEnabled(env = process.env) {
  return env.MONEY_MINOR_ONLY_ENABLED === "true";
}

async function removalRecorded(db, options = {}) {
  const marker = await db.collection("migrationledgers").findOne(
    { migrationId: REMOVAL_ID }, { ...options, projection: { _id: 1 } }
  );
  return Boolean(marker);
}

module.exports = { REMOVAL_ID, minorOnlyEnabled, removalRecorded };
