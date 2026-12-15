import { useMutation, useQueryClient } from "@tanstack/react-query";
import { commitImportSession } from "../../api/importsApi";
import { queryKeys } from "../../query/queryKeys";
import { invalidateExpenseQueries } from "../../query/invalidateExpenseQueries";

export const useCommitImportSessionMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => commitImportSession(id),
    onSettled: (result, error, id) => {
      // A lost response can follow a partial import.
      if (error?.response && error.response.status < 500) return;

      queryClient.invalidateQueries({ queryKey: queryKeys.imports.detail(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.imports.list() });
      if (result?.data?.committedCount !== 0) {
        invalidateExpenseQueries(queryClient);
      }
    },
  });
};
