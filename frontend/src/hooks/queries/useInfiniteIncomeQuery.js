import { useInfiniteQuery } from "@tanstack/react-query";
import { getIncome } from "../../api/incomeApi";
import { queryKeys } from "../../query/queryKeys";
import { useCalendarMonth } from "../useCalendarMonth";
import { incomePeriod } from "./incomePeriod";

const PAGE_SIZE = 50;

export const useInfiniteIncomeQuery = (period, enabled) => {
  const month = useCalendarMonth(Boolean(period));
  const scope = period ? incomePeriod(period, month) : null;
  const query = useInfiniteQuery({
    ...scope?.options,
    queryKey: queryKeys.income.list(period, scope?.start),
    queryFn: ({ pageParam, signal }) => getIncome(period, signal, { limit: PAGE_SIZE, cursor: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => (lastPage?.success && lastPage.hasMore ? lastPage.nextCursor : undefined),
    enabled,
  });
  return scope ? scope.visible(query) : query;
};
