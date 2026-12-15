import { invalidateExpenseQueries } from "../../query/invalidateExpenseQueries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { deleteExpense } from "../../api/expenseApi";
import { queryKeys } from "../../query/queryKeys";
import { removeExpenseFromCachedPages } from "../../query/pagedCacheReconciliation";

export const useDeleteExpenseMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteExpense,
    onSuccess: (_data, deletedExpenseId) => {
      // Remove the expense from every cached page.
      removeExpenseFromCachedPages(queryClient, deletedExpenseId);

      invalidateExpenseQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: queryKeys.receipts.all });
    },
  });
};
