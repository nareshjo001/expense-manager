"use strict";

// Older occurrences lack a source schedule and descriptions are editable.
const legacyKey = /^[a-f0-9]{64}$/;

function isRecurringOccurrence(expense, ownsSchedule = false) {
  // An explicit source takes precedence over a legacy ID pattern.
  return expense.recurringDefinitionId != null ||
    (!ownsSchedule && expense.isRecurring === true && legacyKey.test(expense.id));
}

function recurringFilter(recurring, ownerIds) {
  return {
    [recurring ? "$or" : "$nor"]: [
      { _id: { $in: ownerIds } },
      { recurringDefinitionId: { $ne: null } },
      { isRecurring: true, id: legacyKey },
    ],
  };
}

module.exports = { isRecurringOccurrence, recurringFilter };
