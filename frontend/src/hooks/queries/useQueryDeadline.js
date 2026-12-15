import { useEffect } from "react";

// Anchor the server's wait to the cached response so remounts don't restart it.
export const useQueryDeadline = (query, delay) => {
  const { refetch, dataUpdatedAt } = query;
  const refreshAt = Number.isFinite(delay) ? dataUpdatedAt + delay : null;

  useEffect(() => {
    if (refreshAt === null) return;
    let timer;
    const checkWindow = () => {
      clearTimeout(timer);
      const remaining = refreshAt - Date.now();
      if (remaining <= 0) {
        refetch({ cancelRefetch: false });
      } else {
        // Long projection windows can exceed the browser's maximum timeout.
        timer = setTimeout(checkWindow, Math.min(remaining, 2147483647));
      }
    };
    const onVisibility = () => {
      if (!document.hidden) checkWindow();
    };

    checkWindow();
    window.addEventListener("focus", checkWindow);
    window.addEventListener("pageshow", checkWindow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", checkWindow);
      window.removeEventListener("pageshow", checkWindow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshAt, refetch]);

  if (refreshAt === null) return query;
  // Subscribe to fetch state so a timer-triggered refresh also hides expired rows.
  const expired = Date.now() >= refreshAt;
  return {
    ...query,
    data: expired ? undefined : query.data,
    isLoading: expired ? !query.isError : query.isLoading,
  };
};