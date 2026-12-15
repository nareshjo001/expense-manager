import { useQuery } from "@tanstack/react-query";
import { financialRefresh } from "../../query/financialRefresh";
import { getCategoryBudgets } from "../../api/categoryBudgetApi";
import { queryKeys } from "../../query/queryKeys";

export const useCategoryBudgetsQuery = (month, day) => {
  // The device can enter a new month before the server does.
  const active = month === day.slice(0, 7);
  const awaitingProjection = query =>
    active &&
    query.state.data?.data?.categories?.some(row => row.projectedSpentMinor === null);

  return useQuery({
    queryKey: queryKeys.budgets.categorySummary(month, day),
    refetchInterval: active ? financialRefresh.refetchInterval : false,
    refetchOnWindowFocus: query => awaitingProjection(query) ? "always" : active,
    queryFn: ({ signal }) => getCategoryBudgets(month, signal),
    enabled: Boolean(month),
  });
};
