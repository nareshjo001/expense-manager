import { useMutation, useQueryClient } from "@tanstack/react-query";
import { saveCategoryBudget } from "../../api/categoryBudgetApi";
import { queryKeys } from "../../query/queryKeys";

import { applyCategorySummary } from "./categoryBudgetCache";

export const useSaveCategoryBudgetMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ month, category, amount }) =>
      saveCategoryBudget({ month, category, amount }),
    onSuccess: (data, variables) => {
      applyCategorySummary(queryClient, data, variables);
    },
    // A month can become read-only while the form is open.
    onError: (error, variables) => {
      if (error?.response) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.budgets.category(variables.month),
        });
      }
    },
  });
};
