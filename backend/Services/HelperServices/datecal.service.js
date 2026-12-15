const { calendarParts, startOfDay } = require('../../utils/appCalendar');

// Budget queries use an exclusive upper bound.
const getMonthRange = (date = new Date()) => {
    const { year, month } = calendarParts(date);
    return { monthStart: startOfDay(year, month), monthEnd: startOfDay(year, month + 1) };
};

// Utility function to calculate date ranges 
const getLastWeekQueryDates = () => {
    // Current date reference
    const now = new Date();

    // Calculate date ranges
    const sevenDaysAgo = new Date(now);
    sevenDaysAgo.setDate(now.getDate() - 7);

    const fourteenDaysAgo = new Date(now);
    fourteenDaysAgo.setDate(now.getDate() - 14);

    const fourtyTwoDaysAgo = new Date(now);
    fourtyTwoDaysAgo.setDate(now.getDate() - 42);

    return {
        now,
        sevenDaysAgo,
        fourteenDaysAgo,
        fourtyTwoDaysAgo
    }
}

module.exports = { getMonthRange, getLastWeekQueryDates };