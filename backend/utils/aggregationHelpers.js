"use strict";

const { toMinorUnits, toRupees } = require("./money");

// Convert each row from rupees because stored minor units can be stale.
function expenseTotalStages(groupBy, { count = false } = {}) {
  const paise = {
    $trunc: {
      $add: [
        { $multiply: [{ $toDecimal: { $toString: "$expenseAmount" } }, 100] },
        { $cond: [{ $lt: ["$expenseAmount", 0] }, -0.5, 0.5] },
      ],
    },
  };
  return [
    { $group: { _id: groupBy, total: { $sum: paise }, ...(count && { count: { $sum: 1 } }) } },
    { $addFields: { total: { $toDouble: { $divide: ["$total", 100] } } } },
  ];
}

function sumByField(records, fieldName) {
  if (fieldName === "expenseAmount") {
    let totalMinor = 0;
    for (const row of records || []) {
      const amount = Number(row && row[fieldName]);
      if (!Number.isFinite(amount)) return NaN;
      totalMinor += toMinorUnits(amount);
    }
    return toRupees(totalMinor);
  }
  return (records || []).reduce(
    (sum, record) => sum + Number(record && record[fieldName]),
    0
  );
}

module.exports = { sumByField, expenseTotalStages };
