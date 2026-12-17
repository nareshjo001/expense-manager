"use strict";

const { readMinor, toMinorUnits, toRupees } = require("./money");

// Convert legacy rows once and keep paise-only rows in integer units.
function moneyMinorExpression(field) {
  const value = "$" + field;
  const converted = {
    $trunc: {
      $add: [
        { $multiply: [{ $toDecimal: { $toString: value } }, 100] },
        { $cond: [{ $lt: [value, 0] }, -0.5, 0.5] },
      ],
    },
  };
  return { $ifNull: [converted, { $toDecimal: value + "Minor" }] };
}

function expenseTotalStages(groupBy, options) {
  return moneyTotalStages("expenseAmount", groupBy, options);
}

function incomeTotalStages(groupBy, options) {
  return moneyTotalStages("incomeAmount", groupBy, options);
}

function moneyTotalStages(field, groupBy, { count = false } = {}) {
  const paise = moneyMinorExpression(field);
  return [
    { $group: { _id: groupBy, total: { $sum: paise }, ...(count && { count: { $sum: 1 } }) } },
    { $addFields: { total: { $toDouble: { $divide: ["$total", 100] } } } },
  ];
}

function sumByField(records, fieldName) {
  if (fieldName === "expenseAmount" || fieldName === "incomeAmount") {
    let totalMinor = 0;
    for (const row of records || []) {
      if (row === null) continue;
      const value = row?.[fieldName];
      const minor = typeof value === "string" && Number.isFinite(Number(value))
        ? toMinorUnits(Number(value)) : readMinor(row, fieldName);
      if (minor === null) return NaN;
      totalMinor += minor;
    }
    return toRupees(totalMinor);
  }
  return (records || []).reduce(
    (sum, record) => sum + Number(record && record[fieldName]),
    0
  );
}

module.exports = { sumByField, expenseTotalStages, incomeTotalStages };
