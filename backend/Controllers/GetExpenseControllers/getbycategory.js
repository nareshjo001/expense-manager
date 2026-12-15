const { UserModel } = require('../../config/Schemas');
const { groupByMonth, groupByCategoryHelper, sortDescending } = require('../../Services/HelperServices/getexpense.service');
const { calendarParts, resolveMonthRange, resolveYearRange } = require('../../Services/ChartServices/chartRangeResolver');
const { fetchExpense } = require('./fetchExpenses');
const { getCache, setCache } = require('../../utils/expenseCache');

const getByCategory = async (req, res) => {
    try {
        const user = await UserModel.findById(req.userId);
        if (!user) {
            return res.status(401).json({ message: 'User does not exist', success: false });
        }

        // Use one calendar snapshot for both the cache key and query.
        const { period, calendarPeriod } = req.query;
        const monthly = period === 'thismonth';
        const pattern = monthly ? /^[1-9]\d{3}-(0[1-9]|1[0-2])$/ : /^[1-9]\d{3}$/;
        if (calendarPeriod !== undefined &&
            (typeof calendarPeriod !== 'string' || !pattern.test(calendarPeriod))) {
            return res.status(400).json({ message: 'Invalid calendar period', success: false });
        }

        const now = calendarParts();
        const year = calendarPeriod ? Number(calendarPeriod.slice(0, 4)) : now.year;
        const month = monthly && calendarPeriod ? Number(calendarPeriod.slice(5)) : now.month;
        const { startDate, endDate } = monthly ? resolveMonthRange(year, month) : resolveYearRange(year);
        const cacheKey = `category:${req.userId}:${monthly ? 'month' : 'year'}:${startDate.getTime()}`;

        const cachedData = await getCache(cacheKey);
        if (cachedData) {
            return res.status(200).json({
                message: 'Success (cached)',
                ...cachedData,
                success: true
            });
        }

        let history = [];
        let rangeExpenses;

        if (monthly) {
            const { startDate: threeMonthsAgo } = resolveMonthRange(year, month - 3);

            const allExpenses = await fetchExpense(threeMonthsAgo, endDate, user._id);

            history = groupByMonth(allExpenses, startDate);

            rangeExpenses = allExpenses.filter(e =>
                e.expenseDate >= startDate && e.expenseDate <= endDate
            );

        } else {

            rangeExpenses = await fetchExpense(startDate, endDate, user._id);
        }

        const expenses = sortDescending(rangeExpenses);

        const groupedExpenses = groupByCategoryHelper(expenses);

        const responseData = {
            data: groupedExpenses,
            pastThreeMonths: history
        };

        await setCache(cacheKey, responseData, 300);

        res.status(200).json({ message: 'Success', data: groupedExpenses, pastThreeMonths: history, success: true });
    
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Internal Server Error', success: false });
    }
};

module.exports = { getByCategory };
