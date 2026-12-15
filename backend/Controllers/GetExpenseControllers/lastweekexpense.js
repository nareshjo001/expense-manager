const { UserModel, ExpenseModel } = require('../../config/Schemas');
const { fetchExpense } = require('./fetchExpenses');
const { getLastWeekQueryDates } = require('../../Services/HelperServices/datecal.service');
const { sortDescending, sortAscending, bucketByWeek } = require('../../Services/HelperServices/getexpense.service');
const { getCache, setCache } = require('../../utils/expenseCache');
const { logEvent } = require('../../utils/logger');

// An inclusive lower bound expires one millisecond after the cutoff.
function leavesWindow(expense, days) {
    if (!expense) return Infinity;
    const date = new Date(expense.expenseDate);
    date.setDate(date.getDate() + days);
    return date.getTime() + 1;
}

function sendLastWeek(res, { nextChangeAt, ...data }, message) {
    // Recompute the remaining delay on each cache hit.
    const refreshAfterMs = nextChangeAt === null ? null : Math.max(0, nextChangeAt - Date.now());
    return res.status(200).json({ message, ...data, refreshAfterMs, success: true });
}

const lastWeekExpense = async (req, res) => {
    try {
        const cacheKey = `lastWeek:${req.userId}:v2`;
        
        const cachedData = await getCache(cacheKey);
        if (cachedData && (cachedData.nextChangeAt === null || cachedData.nextChangeAt > Date.now())) {
            return sendLastWeek(res, cachedData, 'Success (cached)');
        }

        const user = await UserModel.findById(req.userId);
        if (!user) {
            return res.status(401).json({ message: 'User does not exist', success: false });
        }

        const {
            now,
            sevenDaysAgo,
            fourteenDaysAgo,
            fourtyTwoDaysAgo
        } = getLastWeekQueryDates();

        // A scheduled entry can enter the window without another write.
        const [allExpenses, upcoming] = await Promise.all([
            fetchExpense(fourtyTwoDaysAgo, now, user._id),
            ExpenseModel.findOne(
                { userId: user._id, expenseDate: { $gt: now } },
                { _id: 0, expenseDate: 1 }
            ).sort({ expenseDate: 1 }).lean()
        ]);

        const expenses = sortDescending(
            allExpenses.filter(e =>
                e.expenseDate >= sevenDaysAgo
            )
        );

        const previousSeven = sortDescending(
            allExpenses.filter(e =>
                e.expenseDate >= fourteenDaysAgo &&
                e.expenseDate < sevenDaysAgo
            )
        );

        const history = sortAscending(allExpenses);
        const weeklyData = bucketByWeek(history);

        const nextChange = Math.min(
            upcoming ? upcoming.expenseDate.getTime() : Infinity,
            leavesWindow(expenses.at(-1), 7),
            leavesWindow(previousSeven.at(-1), 14),
            leavesWindow(history[0], 42)
        );

        const responseData = {
            data: expenses,
            previousData: previousSeven,
            weeklyData,
            nextChangeAt: Number.isFinite(nextChange) ? nextChange : null
        };

        await setCache(cacheKey, responseData, 300);

        return sendLastWeek(res, responseData, 'Success');
    
    } catch (err) {
        logEvent({ level: 'error', scope: 'expense', event: 'last_week_failed', requestId: req.requestId, errorName: err && err.name, errorCode: err && err.code });
        res.status(500).json({ message: 'Internal Server Error', success: false });
    }
};

module.exports = { lastWeekExpense }