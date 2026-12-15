import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addExpense } from "../../api/expenseApi";
import { invalidateExpenseQueries } from "../../query/invalidateExpenseQueries";

export const useAddExpenseMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: addExpense,
    onSuccess: () => invalidateExpenseQueries(queryClient),
  });
};
