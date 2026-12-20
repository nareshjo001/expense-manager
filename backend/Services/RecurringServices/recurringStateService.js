const { moneyResponse } = require('../../utils/moneyView');
const { RecurringExpenseModel } = require('../../models/RecurringExpense');

const { isRecurringOccurrence } = require('../../utils/recurringOccurrence');

const annotateRecurringState = async (userId, expenseOrExpenses, ownerIds) => {
    const isArrayInput = Array.isArray(expenseOrExpenses);
    const list = isArrayInput ? expenseOrExpenses : [expenseOrExpenses];

    // Deduplicate expense IDs before querying schedules.
    const idSet = new Set();
    for (const exp of list) {
        if (exp && exp._id !== undefined && exp._id !== null) {
            idSet.add(String(exp._id));
        }
    }

    let recurringIdSet = new Set(ownerIds?.map(String));
    if (!ownerIds && idSet.size > 0) {
        const definitions = await RecurringExpenseModel.find(
            { userId, expenseId: { $in: [...idSet] } },
            { expenseId: 1 }
        ).lean();
        recurringIdSet = new Set(definitions.map((d) => String(d.expenseId)));
    }

    const annotated = list.map((item) => {
        const exp = moneyResponse(item, ['expenseAmount']);
        if (!exp || exp._id === undefined || exp._id === null) return exp;
        const ownsSchedule = recurringIdSet.has(String(exp._id));
        if (isRecurringOccurrence(exp, ownsSchedule)) {
            return { ...exp, isRecurring: true, isRecurringOccurrence: true };
        }
        return { ...exp, isRecurring: ownsSchedule };
    });

    return isArrayInput ? annotated : annotated[0];
};

module.exports = { annotateRecurringState };
