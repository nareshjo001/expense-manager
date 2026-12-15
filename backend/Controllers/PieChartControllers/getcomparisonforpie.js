const { UserModel } = require('../../config/Schemas');
const { getBudgetComparison } = require('../../Services/ChartServices/chart.service');
const { getCache, setCache } = require('../../utils/expenseCache');
const { getMonthKey, buildMonthKeyFromParts } = require('../../utils/monthKeyNormalization');

const getcomparisonforpie = async (req, res) => {
    try {
        // The device and server can reach midnight at different times.
        const month = req.query?.month;
        if (month !== undefined && (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))) {
            return res.status(400).json({ success: false, message: 'Provide a month as YYYY-MM' });
        }

        const monthKey = month
            ? buildMonthKeyFromParts(Number(month.slice(0, 4)), Number(month.slice(5)))
            : getMonthKey(new Date());
        const cacheKey = `pieComparison:${req.userId}:${monthKey}`;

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

        const comparison = await getBudgetComparison({
            userId: req.userId,
            mode: 'month',
            monthKey
        });

        if (!comparison) {
            return res.status(200).json({
                success: true,
                data: [
                { category: 'Budget', total: 0 },
                { category: 'Spent', total: 0 }
                ]
            });
        }

        const result = [
            { category: 'Remaining', total: comparison.remaining },
            { category: 'Spent', total: comparison.spent }
        ];

        await setCache(cacheKey, result);

        res.status(200).json({ success: true, data: result });

    } catch(err) {
        console.error("Error in getcomparisonforpie:", err);
        res.status(500).json({ message: "Internal Server Error", success: false });
    }
}

module.exports = { getcomparisonforpie };
