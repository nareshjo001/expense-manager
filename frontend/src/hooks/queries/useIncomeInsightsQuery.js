import { useQuery } from "@tanstack/react-query";
import { getIncomeInsights } from "../../api/incomeApi";
import { queryKeys } from "../../query/queryKeys";
import { useCalendarDay } from "../useCalendarMonth";
import { incomePeriod } from "./incomePeriod";

export const useIncomeInsightsQuery = (period) => {
  const day = useCalendarDay();
  const scope = incomePeriod(period, day.slice(0, 7));
  const query = useQuery({
    ...scope.options,
    queryKey: queryKeys.income.insights(period, day),
    queryFn: ({ signal }) => getIncomeInsights(period, signal),
  });
  return scope.visible(query);
};
