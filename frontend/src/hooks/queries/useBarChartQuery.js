import { useQuery } from "@tanstack/react-query";
import { getBarChartByCategory, getBarChartByMonth } from "../../api/chartApi";
import { queryKeys } from "../../query/queryKeys";

const resolveBarChartMode = (viewBy, month, specificMonth, selectedYear, currentYear) => {
  if (viewBy === "bycategory" && !specificMonth) {
    return {
      filters: { mode: "category", year: currentYear },
      queryFn: ({ signal }) => getBarChartByCategory({ year: currentYear }, signal),
      enabled: true,
    };
  }

  if (viewBy === "bycategory" && specificMonth && month) {
    return {
      filters: { mode: "category", month },
      queryFn: ({ signal }) => getBarChartByCategory({ month }, signal),
      enabled: true,
    };
  }

  if (viewBy === "bymonth" && selectedYear.length === 4) {
    return {
      filters: { mode: "month", year: selectedYear },
      queryFn: ({ signal }) => getBarChartByMonth(selectedYear, signal),
      enabled: true,
    };
  }

  return { filters: { mode: "none" }, queryFn: () => null, enabled: false };
};

export const useBarChartQuery = (viewBy, month, specificMonth, selectedYear, currentYear) => {
  const { filters, queryFn, enabled } = resolveBarChartMode(viewBy, month, specificMonth, selectedYear, currentYear);

  const query = useQuery({
    queryKey: queryKeys.charts.bar(filters),
    queryFn,
    enabled,
    placeholderData: (data, previousQuery) => {
      const previous = previousQuery?.queryKey.at(-1);
      if (previous?.mode === "category" && previous.year && previous.year !== currentYear) {
        return undefined;
      }
      return data;
    },
  });

  // Distinguish incomplete filters from a pending request.
  return { ...query, enabled };
};
