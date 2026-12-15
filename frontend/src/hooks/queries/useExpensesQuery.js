import { useQueryDeadline } from "./useQueryDeadline";
import { useQuery } from "@tanstack/react-query";
import { useCalendarMonth } from "../useCalendarMonth";
import { getLastWeekExpenses, getExpensesByCategory } from "../../api/expenseApi";
import { queryKeys } from "../../query/queryKeys";

const resolveExpenseMode = (filter, period, month) => {
  if (filter === "") {
    return {
      filters: { mode: "lastWeek" },
      queryFn: ({ signal }) => getLastWeekExpenses(signal),
      enabled: true,
    };
  }

  if (filter === "bycategory" && period) {
    const calendarPeriod = period === "thismonth" ? month : month.slice(0, 4);
    return {
      filters: { mode: "category", period, calendarPeriod },
      queryFn: ({ signal }) => getExpensesByCategory(period, signal, calendarPeriod),
      enabled: true,
    };
  }

  return { filters: { mode: "none" }, queryFn: () => null, enabled: false };
};

export const useExpensesQuery = (filter, period) => {
  const month = useCalendarMonth();
  const { filters, queryFn, enabled } = resolveExpenseMode(filter, period, month);

  const query = useQuery({
    queryKey: queryKeys.expenses.list(filters),
    queryFn,
    enabled,
    // Server-side postings can change the list without a local edit.
    refetchInterval: filters.mode === "category" ? 5 * 60 * 1000 : false,
    refetchOnWindowFocus: filters.mode === "category",
  });

  const delay = filter === "" ? query.data?.refreshAfterMs : null;
  return useQueryDeadline(query, delay);
};
