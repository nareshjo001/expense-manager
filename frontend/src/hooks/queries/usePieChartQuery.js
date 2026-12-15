import { useQuery } from "@tanstack/react-query";
import { getPieCategoryData, getPieComparisonData } from "../../api/chartApi";
import { queryKeys } from "../../query/queryKeys";

const periodFor = (viewBy, month) => viewBy === "thisyear" ? month.slice(0, 4) : month;

const resolvePieChartMode = (show, viewBy, month) => {
  if (show === "distribution" || show === "count") {
    const type = show === "distribution" ? "total" : "count";
    const calendarPeriod = periodFor(viewBy, month);
    const year = viewBy === "thisyear" ? Number(calendarPeriod) : undefined;

    return {
      filters: { mode: show, viewBy, calendarPeriod },
      queryFn: ({ signal }) => getPieCategoryData(type, year, signal, year ? undefined : month),
      enabled: true,
    };
  }

  if (show === "comparison") {
    return {
      filters: { mode: "comparison", calendarPeriod: month },
      queryFn: ({ signal }) => getPieComparisonData(signal, month),
      enabled: true,
    };
  }

  return { filters: { mode: "none" }, queryFn: () => null, enabled: false };
};

export const usePieChartQuery = (show, viewBy, month) => {
  const { filters, queryFn, enabled } = resolvePieChartMode(show, viewBy, month);

  const query = useQuery({
    queryKey: queryKeys.charts.pie(filters),
    queryFn,
    enabled,
    placeholderData: (data, previousQuery) => {
      const previous = previousQuery?.queryKey.at(-1);
      if (previous?.calendarPeriod && previous.calendarPeriod !== periodFor(previous.viewBy, month)) {
        return undefined;
      }
      return data;
    },
  });

  // Distinguish incomplete filters from a pending request.
  return { ...query, enabled, calendarPeriod: filters.calendarPeriod };
};
