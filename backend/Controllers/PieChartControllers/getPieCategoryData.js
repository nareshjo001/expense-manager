const { UserModel } = require('../../config/Schemas');
const { getCategoryBreakdown } = require('../../Services/ChartServices/chart.service');
const { resolveYearRange, resolveMonthRange, resolveCurrentMonthRange } = require('../../Services/ChartServices/chartRangeResolver');
const { getCache, setCache } = require('../../utils/expenseCache');

const getPieCategoryData  = async (req, res) => {
    try {
        const { year, month, type } = req.query;
        if (month !== undefined && (year !== undefined ||
            typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))) {
            return res.status(400).json({ success: false, message: 'Provide either a month as YYYY-MM or a year' });
        }

        // Keep the cache key and query in the same month across midnight.
        let range;
        if (year) {
            range = resolveYearRange(Number(year));
        } else if (month) {
            const [selectedYear, selectedMonth] = month.split('-').map(Number);
            range = resolveMonthRange(selectedYear, selectedMonth);
        } else {
            range = resolveCurrentMonthRange();
        }
        const { startDate, endDate } = range;
        const cacheKey = `pie:${req.userId}:${year ? 'year' : 'month'}:${startDate.getTime()}:${type || 'total'}`;

        const cachedData = await getCache(cacheKey);
        if (cachedData) {
            return res.status(200).json({
                success: true,
                data: cachedData,
                message: 'Success (cached)'
            });
        }

        const user = await UserModel.findById(req.userId);
        if (!user) {
            return res.status(401).json({ message: 'User does not exist', success: false });
        }

        const result = await getCategoryBreakdown({
            userId: req.userId,
            startDate,
            endDate,
            type
        });

        await setCache(cacheKey, result);

        res.status(200).json({ success: true, data: result });

    } catch(err) {
        console.error("Error in getcountforpie:", err);
        res.status(500).json({ message: "Internal Server Error", success: false });
    }
}

module.exports = { getPieCategoryData  };
