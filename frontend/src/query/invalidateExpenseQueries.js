import { queryKeys } from "./queryKeys";

// Income and insights also depend on expense totals.
export const expenseDependentKeys = [
  queryKeys.expenses.all,
  queryKeys.budgets.all,
  queryKeys.reports.all,
  queryKeys.charts.all,
  [...queryKeys.income.all, "summary"],
  [...queryKeys.income.all, "insights"],
];

export function invalidateExpenseQueries(queryClient) {
  expenseDependentKeys.forEach(queryKey => queryClient.invalidateQueries({ queryKey }));
}
