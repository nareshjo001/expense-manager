import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import api from "../../api/axios";
import ReceiptDetail from "./ReceiptDetail";
import AddExpense from "../expensesHandling/AddExpense";

let mockReceiptState;
jest.mock("react-router-dom", () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ state: mockReceiptState }),
}), { virtual: true });
jest.mock("../../api/axios", () => ({ get: jest.fn() }));
jest.mock("../alertsEffects/toastMessages", () => ({}));
jest.mock("../billScanner/BillUpload", () => () => null);
jest.mock("../expensesHandling/NaturalLanguageQuickAdd", () => () => null);

const midnight = Date.parse("2027-01-01T00:00:00Z");
const day = 86400000;
let client;
let searches;
async function advance(ms) {
  await act(async () => { jest.advanceTimersByTime(ms); });
}
async function settle() {
  for (let i = 0; i < 6; i++) await advance(1);
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(midnight - 60000);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  searches = [];
});
afterEach(() => {
  cleanup();
  client.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

describe.each([
  ["Receipt Detail", "2026-11-16", "2026-11-17", 50, /Matching Expense Found/i],
  ["Add Expense", "2026-12-01", "2026-12-02", 30, /already recorded an expense/i],
])("%s receipt matching", (page, first, next, limit, banner) => {
  async function show(expenseDate = "") {
    const fields = { expenseName: "Tx", expenseAmount: 120, expenseDate };
    const receipt = { id: "r1", extractedFields: fields, reviewStatus: "reviewed" };
    mockReceiptState = { receiptData: { ...fields, receiptId: receipt.id } };
    const row = { ...fields, _id: "e1", expenseCategory: "Food", expenseDate: first };
    api.get.mockImplementation(async (url, { params }) => {
      if (url === "/api/receipts/r1") return { data: { success: true, data: receipt } };
      if (url === "/api/receipts/r1/duplicates") return { data: { success: true, data: [] } };
      if (url !== "/expense/search") throw new Error("Unexpected request " + url);
      searches.push(params);
      return { data: { success: true, data: params.startDate <= first ? [row] : [] } };
    });
    render(<QueryClientProvider client={client}>
      {page === "Receipt Detail" ? <ReceiptDetail receiptId="r1" />
        : <AddExpense isEdit={{ enableEdit: false }} setIsEdit={jest.fn()} />}
    </QueryClientProvider>);
    await settle();
    expect(screen.getByText(banner)).toBeInTheDocument();
  }

  test("an undated receipt drops the old suggestion at UTC midnight and keeps the draft", async () => {
    await show();
    const draft = page === "Receipt Detail"
      ? screen.getByLabelText(/link to expense \(search or ID\)/i)
      : screen.getByLabelText(/amount spent/i);
    fireEvent.change(draft, { target: { value: "125" } });
    await advance(midnight - Date.now() - 1);
    expect(searches).toEqual([{ startDate: first, endDate: "2027-01-14", limit }]);
    await advance(1);
    await settle();
    expect(searches).toHaveLength(2);
    expect(searches[1]).toEqual({ startDate: next, endDate: "2027-01-15", limit });
    expect(screen.queryByText(banner)).toBeNull();
    expect(screen.getByDisplayValue("125")).toBeInTheDocument();
  });

  test.each(["focus", "pageshow", "visibilitychange"])("a late %s skips straight to the current day", async event => {
    await show();
    jest.setSystemTime(midnight + 2 * day);
    act(() => { (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event)); });
    await settle();
    expect(searches).toHaveLength(2);
    expect(searches[1].endDate).toBe("2027-01-17");
    expect(screen.queryByText(banner)).toBeNull();
  });

  test("an explicit date keeps its original match without another search", async () => {
    await show("2026-12-31");
    const count = searches.length;
    await advance(day);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(searches).toHaveLength(count);
    expect(screen.getByText(banner)).toBeInTheDocument();
  });

  if (page === "Add Expense") {
    test("a dismissed duplicate stays dismissed", async () => {
      await show();
      fireEvent.click(screen.getByRole("button", { name: /keep & add as new/i }));
      await advance(day);
      await settle();
      expect(searches).toHaveLength(1);
      expect(screen.queryByText(banner)).toBeNull();
    });
  }
});