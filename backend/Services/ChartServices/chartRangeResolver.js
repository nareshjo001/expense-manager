const { parseDateRange } = require('../../utils/calendarDateRange');
const { calendarParts } = require('../../utils/appCalendar');

// UTC arithmetic normalizes labels before resolving local boundaries.
const dateLabel = (year, month, day) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);

const range = (first, last) => {
    const { dateFrom, dateTo } = parseDateRange(first, last);
    return { startDate: dateFrom, endDate: dateTo };
};

const resolveMonthRange = (year, month) =>
    range(dateLabel(year, month, 1), dateLabel(year, Number(month) + 1, 0));

const resolveYearRange = year => range(dateLabel(year, 1, 1), dateLabel(year, 12, 31));

const resolveCurrentMonthRange = () => {
    const { year, month } = calendarParts();
    return resolveMonthRange(year, month);
};

const resolveCurrentYearRange = () => resolveYearRange(calendarParts().year);

const resolveMultiYearRange = years =>
    range(dateLabel(Math.min(...years), 1, 1), dateLabel(Math.max(...years), 12, 31));

const resolveAllTime = () => null;

module.exports = {
    calendarParts,
    resolveMonthRange,
    resolveYearRange,
    resolveCurrentMonthRange,
    resolveCurrentYearRange,
    resolveMultiYearRange,
    resolveAllTime
};
