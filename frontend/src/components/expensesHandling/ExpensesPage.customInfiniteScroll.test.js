import React from "react";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import ExpensesPage from "./ExpensesPage";
import { useExpensesQuery } from "../../hooks/queries/useExpensesQuery";
import { useInfiniteExpensesQuery } from "../../hooks/queries/useInfiniteExpensesQuery";
import { useExpenseInsights } from "../contexts/ai-contexts/ExpenseInsightsContext";

jest.mock("framer-motion", () => ({
  motion: { p: ({ children }) => <p>{children}</p> },
}));

jest.mock("../imports/expensesImport", () => ({
  ExpenseItem: ({ expense }) => <div>{expense.expenseName}</div>,
  SetBudget: () => <div />,
  formatDateRange: (start, end) => `${start} to ${end}`,
}));

jest.mock("../../hooks/queries/useExpensesQuery", () => ({
  useExpensesQuery: jest.fn(),
}));

jest.mock("../../hooks/queries/useInfiniteExpensesQuery", () => ({
  useInfiniteExpensesQuery: jest.fn(),
}));

jest.mock("../contexts/ai-contexts/ExpenseInsightsContext", () => ({
  useExpenseInsights: jest.fn(),
}));

jest.mock("../insights/InlineExpenseInsight", () => () => null);

jest.mock("./budget/CategoryBudgets", () => () => null);

jest.mock("react-router-dom", () => ({
  useSearchParams: () => [new URLSearchParams(), jest.fn()],
}), { virtual: true });

const makeExpense = (id) => ({ _id: id, expenseName: `Expense ${id}`, expenseAmount: 10 });

function selectCustomRange(startDate = "2026-01-01", endDate = "2026-01-31") {
  fireEvent.change(screen.getByDisplayValue("Filter By"), { target: { value: "custom" } });
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: startDate } });
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: endDate } });
}

describe("ExpensesPage -- custom-range infinite query", () => {
  let observerCallback;

  beforeEach(() => {
    observerCallback = null;
    window.IntersectionObserver = class {
      constructor(callback) {
        observerCallback = callback;
      }

      observe() {}
      disconnect() {}
    };

    useExpenseInsights.mockReturnValue({
      notifyInitialLoad: jest.fn(),
      notifyFilterApplied: jest.fn(),
      clearExpenseInsights: jest.fn(),
      insightText: [],
      isInsightReady: false,
    });

    useExpensesQuery.mockReturnValue({ data: undefined, isLoading: false, dataUpdatedAt: 0 });
  });

  afterEach(() => {
    cleanup();
    delete window.IntersectionObserver;
  });

  it("shows a subtotal until row 51 arrives and preserves the order across pages", () => {
    const firstPage = {
      success: true,
      data: Array.from({ length: 50 }, (_, i) => makeExpense(51 - i)),
      hasMore: true,
      nextCursor: "cursor",
    };
    const query = {
      data: { pages: [firstPage] },
      isLoading: false,
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage: jest.fn(),
    };
    useInfiniteExpensesQuery.mockReturnValue(query);
    const props = { onDelete: jest.fn(), setIsEdit: jest.fn() };
    const { rerender } = render(<ExpensesPage {...props} />);
    selectCustomRange("2026-01-01", "2026-02-28");

    expect(screen.getByText("Subtotal (50 loaded) ₹500.00")).toBeInTheDocument();
    expect(screen.queryByText(/^Total /)).not.toBeInTheDocument();
    act(() => {
      observerCallback([{ isIntersecting: true }]);
    });
    expect(query.fetchNextPage).toHaveBeenCalledTimes(1);

    const lastPage = { success: true, data: [makeExpense(1)], hasMore: false, nextCursor: null };
    useInfiniteExpensesQuery.mockReturnValue({
      ...query,
      data: { pages: [firstPage, lastPage] },
      hasNextPage: false,
    });
    rerender(<ExpensesPage {...props} />);

    expect(screen.getByText("Total ₹510.00")).toBeInTheDocument();
    expect(screen.queryByText(/Subtotal/)).not.toBeInTheDocument();
    const rows = screen.getAllByText(/^Expense \d+$/);
    expect(rows).toHaveLength(51);
    expect(rows[49]).toHaveTextContent(/^Expense 2$/);
    expect(rows[50]).toHaveTextContent(/^Expense 1$/);
  });

  it("renders expenses flattened from every already-fetched page", () => {
    useInfiniteExpensesQuery.mockReturnValue({
      data: { pages: [{ success: true, data: [makeExpense(1), makeExpense(2)] }, { success: true, data: [makeExpense(3)] }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: jest.fn(),
    });

    render(<ExpensesPage onDelete={jest.fn()} setIsEdit={jest.fn()} />);
    selectCustomRange();

    expect(screen.getByText("Expense 1")).toBeInTheDocument();
    expect(screen.getByText("Expense 2")).toBeInTheDocument();
    expect(screen.getByText("Expense 3")).toBeInTheDocument();
  });

  it("shows the loading state from the infinite query while in custom mode", () => {
    useInfiniteExpensesQuery.mockReturnValue({
      data: undefined,
      isLoading: true,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: jest.fn(),
    });

    render(<ExpensesPage onDelete={jest.fn()} setIsEdit={jest.fn()} />);
    selectCustomRange();

    expect(screen.getByRole("status", { name: "Loading expenses" })).toBeInTheDocument();
  });

  it("shows the load-more indicator only while the server reports another page exists, and fetches it once the sentinel intersects", () => {
    const fetchNextPage = jest.fn();
    useInfiniteExpensesQuery.mockReturnValue({
      data: { pages: [{ success: true, data: [makeExpense(1)] }] },
      isLoading: false,
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage,
    });

    render(<ExpensesPage onDelete={jest.fn()} setIsEdit={jest.fn()} />);
    selectCustomRange();

    expect(screen.getByText("Loading more expenses…")).toBeInTheDocument();

    act(() => {
      observerCallback([{ isIntersecting: true }]);
    });

    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("never issues a second fetchNextPage call while one is already in flight", () => {
    const fetchNextPage = jest.fn();
    useInfiniteExpensesQuery.mockReturnValue({
      data: { pages: [{ success: true, data: [makeExpense(1)] }] },
      isLoading: false,
      hasNextPage: true,
      isFetchingNextPage: true,
      fetchNextPage,
    });

    render(<ExpensesPage onDelete={jest.fn()} setIsEdit={jest.fn()} />);
    selectCustomRange();

    act(() => {
      observerCallback([{ isIntersecting: true }]);
    });

    expect(screen.getByText("Subtotal (1 loaded) ₹10.00")).toBeInTheDocument();
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  it("hides the load-more indicator once the server reports no further pages", () => {
    useInfiniteExpensesQuery.mockReturnValue({
      data: { pages: [{ success: true, data: [makeExpense(1)] }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: jest.fn(),
    });

    render(<ExpensesPage onDelete={jest.fn()} setIsEdit={jest.fn()} />);
    selectCustomRange();

    expect(screen.queryByText("Loading more expenses…")).not.toBeInTheDocument();
  });
});
