import { useQuery } from "@tanstack/react-query";
import { getIncomeSummary } from "../../api/incomeApi";
import { queryKeys } from "../../query/queryKeys";
import { useCalendarMonth } from "../useCalendarMonth";
import { incomePeriod } from "./incomePeriod";

export const useIncomeSummaryQuery = (period) => {
  const month = useCalendarMonth();
  const scope = incomePeriod(period, month);
  const query = useQuery({
    ...scope.options,
    queryKey: queryKeys.income.summary(period, scope.start),
    queryFn: ({ signal }) => getIncomeSummary(period, signal),
  });
  return scope.visible(query);
};
