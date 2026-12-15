"use strict";

const { analyze } = require("../analytics/analyzers/budgetAnalyzer");

const january = new Date(2027, 0, 10);
const row = (month, spent = 200, budget = 1000) => ({ month, spent, budget });
const streak = history => analyze({ history, asOfDate: january });

test.each([
  ["initial", 850, 2],
  ["add", 1050, 1],
  ["edit to the limit", 1000, 2],
  ["edit over the limit", 1100, 1],
  ["delete", 850, 2],
])("January streak after December %s (spent %i)", (_action, spent, expected) => {
  // The report prepends live January spending to oldest-first budget records.
  const history = [
    row("Jan 2027"), row("Oct 2026"), row("Nov 2026", 1150), row("Dec 2026", spent),
  ];
  expect(streak(history)).toMatchObject({ currentStreak: expected, longestStreak: expected });
});

test("a missing November separates two runs without changing the shared input", () => {
  const history = Object.freeze([
    row("Jan 2027"), row("Aug 2026"), row("Sep 2026"), row("Oct 2026"), row("Dec 2026"),
  ]);
  expect(streak(history)).toMatchObject({ currentStreak: 2, longestStreak: 3 });
});

test("a zero budget breaks the run even when spending was zero", () => {
  expect(streak([row("Jan 2027"), row("Nov 2026"), row("Dec 2026", 0, 0)]))
    .toMatchObject({ currentStreak: 1, longestStreak: 1 });
});

test("count each month once through the report date, regardless of input order", () => {
  const history = [
    row("Dec 2026"), row("Feb 2027"), row("Jan 2027"), row("Oct 2026", 1001),
    row("Nov 2026"), row("Dec 2026"), row("Jan 2026"),
  ];
  expect(streak(history)).toMatchObject({ currentStreak: 3, longestStreak: 3 });
});

test("January overspend ends the current streak but preserves the December run", () => {
  expect(streak([row("Jan 2027", 1000.01), row("Nov 2026"), row("Dec 2026")]))
    .toMatchObject({ currentStreak: 0, longestStreak: 2, streakBrokenReason: null });
});

test.each([null, row("Jan 2027", 0, 0)])("no current budget (%j) leaves only the earlier run", (current) => {
  const history = current ? [current, row("Dec 2026")] : [row("Dec 2026")];
  expect(streak(history)).toMatchObject({
    currentStreak: 0, longestStreak: 1, streakBrokenReason: "NO_BUDGET_THIS_MONTH",
  });
});
