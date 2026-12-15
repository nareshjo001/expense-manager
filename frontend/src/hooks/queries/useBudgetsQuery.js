import { useQuery } from "@tanstack/react-query";
import { getBudgets } from "../../api/budgetApi";
import { useCalendarMonth } from "../useCalendarMonth";
import { queryKeys } from "../../query/queryKeys";

export const useBudgetsQuery = () => {
  const month = useCalendarMonth();
  return useQuery({
    queryKey: queryKeys.budgets.history(month),
    queryFn: ({ signal }) => getBudgets(signal),
  });
};
