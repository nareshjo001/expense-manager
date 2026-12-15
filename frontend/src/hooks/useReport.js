import { useQuery } from "@tanstack/react-query";
import { financialRefresh } from "../query/financialRefresh";
import { getReport } from "../api/reportApi";
import { queryKeys } from "../query/queryKeys";
import { currentMonth } from "./useCalendarMonth";

function differentMonth(report, month) {
  const period = report?.metadata?.reportPeriod;
  return Boolean(period) && `${period.year}-${String(period.month).padStart(2, "0")}` !== month;
}

export const useReport = (month = currentMonth()) => {
  const query = useQuery({
    queryKey: queryKeys.reports.monthly(month),
    queryFn: ({ signal }) => getReport(signal),
    ...financialRefresh,
    // Retry immediately on return if the server calendar was behind.
    refetchOnWindowFocus: ({ state }) => differentMonth(state.data, month) ? "always" : true,
  });

  if (differentMonth(query.data, month)) {
    return { ...query, data: undefined, waitingForMonth: true };
  }
  return query;
};
