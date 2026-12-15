import { useMutation, useQueryClient } from "@tanstack/react-query";
import { updateExpense } from "../../api/expenseApi";
import { invalidateExpenseQueries } from "../../query/invalidateExpenseQueries";

export const useUpdateExpenseMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ editID, payload }) => updateExpense(editID, payload),
    onSuccess: () => invalidateExpenseQueries(queryClient),
  });
};
