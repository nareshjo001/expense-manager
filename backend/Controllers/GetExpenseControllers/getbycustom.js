const { parseDateRange } = require('../../utils/calendarDateRange');
const { UserModel } = require('../../config/Schemas');
const { annotateRecurringState } = require('../../Services/RecurringServices/recurringStateService');
const { resolveLimit, decodeCursor, PaginationValidationError } = require('../../utils/pagination');
const { withMinorFieldsAll } = require('../../utils/moneyView');
const { searchExpenses } = require('../../Services/ExpenseServices/expenseSearchService');

const getByCustomPaginated = async (user, searchParams, limit, cursor) => {
    const { page, hasMore, nextCursor, ownerIds } = await searchExpenses(user._id, searchParams, limit, cursor);
    const annotated = await annotateRecurringState(user._id, page, ownerIds);

    // Keep the cursor order stable across page boundaries.
    return { data: withMinorFieldsAll(annotated, ['expenseAmount']), hasMore, nextCursor };
};

const getByCustom = async (req, res) => {
    try {
        const user = await UserModel.findById(req.userId);
        if (!user) {
            return res.status(401).json({ message: 'User does not exist', success: false });
        }

        const { startDate, endDate, limit: rawLimit, cursor: rawCursor, nameContains, category, minAmount, maxAmount, isRecurring } = req.query;
        
        if (!startDate || !endDate) {
            return res.status(400).json({ message: 'startDate and endDate are required', success: false });
        }
        
        // Direct callers can still supply unparsed date strings.
        const { dateFrom: start, dateTo: end } = parseDateRange(startDate, endDate);

        if (!start || !end || start > end) {
            return res.status(400).json({ message: 'startDate and endDate must be valid dates', success: false });
        }

        const searchParams = {
            startDate: start,
            endDate: end,
            nameContains: typeof nameContains === 'string' ? nameContains : undefined,
            category: typeof category === 'string' ? category : undefined,
            minAmount: minAmount !== undefined ? Number(minAmount) : undefined,
            maxAmount: maxAmount !== undefined ? Number(maxAmount) : undefined,
            isRecurring: isRecurring === undefined ? undefined : (isRecurring === true || isRecurring === 'true'),
        };

        let limit;
        let cursor;
        try {
            limit = resolveLimit(rawLimit);
            cursor = decodeCursor(rawCursor);
        } catch (validationErr) {
            if (validationErr instanceof PaginationValidationError) {
                return res.status(400).json({ message: validationErr.message, success: false, errorCode: validationErr.code });
            }
            throw validationErr;
        }

        const { data, hasMore, nextCursor } = await getByCustomPaginated(user, searchParams, limit, cursor);
        return res.status(200).json({ message: 'Success', data, success: true, hasMore, nextCursor });
    
    } catch(err) {
        console.error(err);
        res.status(500).json({ message: 'Internal Server Error', success: false });
    }
}

module.exports = { getByCustom }
