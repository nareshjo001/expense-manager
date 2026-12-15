import { useMutation, useQueryClient } from "@tanstack/react-query";
import { decideImportRow } from "../../api/importsApi";
import { queryKeys } from "../../query/queryKeys";

// Accept/skip a single preview row.
export const useDecideImportRowMutation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, rowIndex, decision, category }) => decideImportRow(id, rowIndex, decision, category),
    onMutate: ({ id }) => queryClient.cancelQueries({ queryKey: queryKeys.imports.detail(id) }),
    onSuccess: (result, { id }) => {
      // PATCH returns the whole preview, including the normalized category.
      queryClient.setQueryData(queryKeys.imports.detail(id), result);
    },
  });
};
