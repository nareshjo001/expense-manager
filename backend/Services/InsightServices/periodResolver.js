const { calendarParts, startOfDay, monthLabel } = require('../../utils/appCalendar');

// The list, totals and insight cards must all read the same half-open period.
function resolvePeriod(period, now = new Date()) {
    const { year, month } = calendarParts(now);
    let startDate, endDate;
    if (period === 'current_month') {
        startDate = startOfDay(year, month);
        endDate = startOfDay(year, month + 1);
    } else if (period === 'financial_year') {
        const firstYear = month >= 4 ? year : year - 1;
        startDate = startOfDay(firstYear, 4);
        endDate = startOfDay(firstYear + 1, 4);
    } else {
        return null;
    }
    return { startDate, endDate, periodStart: monthLabel(startDate) };
}

module.exports = { resolvePeriod };
