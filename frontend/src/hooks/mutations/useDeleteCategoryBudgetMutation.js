import { useMutation, useQueryClient } from "@tanstack/react-query";
import { deleteCategoryBudget } from "../../api/categoryBudgetApi";
import { queryKeys } from "../../query/queryKeys";

import { applyCategorySummary } from "./categoryBudgetCache";

export const useDeleteCategoryBudgetMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id }) => deleteCategoryBudget(id),
    onSuccess: (data, variables) => {
      applyCategorySummary(queryClient, data, variables);
    },
    // Another session may already have deleted this budget.
    onError: (error, variables) => {
      if (error?.response) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.budgets.category(variables.month),
        });
      }
    },
  });
};
