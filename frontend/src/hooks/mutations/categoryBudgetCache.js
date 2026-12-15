import { format } from "date-fns";
import { queryKeys } from "../../query/queryKeys";

// A write crossing midnight can return yesterday's summary.
export function applyCategorySummary(queryClient, response, { month, day }) {
  const summary = response?.data?.summary;
  if (response?.success && summary?.month === month && day === format(new Date(), "yyyy-MM-dd")) {
    queryClient.setQueryData(queryKeys.budgets.categorySummary(month, day), {
      success: true,
      contractVersion: response.contractVersion,
      data: summary,
    });
    return;
  }
  queryClient.invalidateQueries({ queryKey: queryKeys.budgets.category(month) });
}
