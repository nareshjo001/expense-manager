import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../../query/queryClient";
import { getBudgets, setBudget } from "../../../api/budgetApi";
import SetBudget from "./SetBudget";

jest.mock("../../../api/budgetApi", () => ({ getBudgets: jest.fn(), setBudget: jest.fn() }));
jest.mock("../../alertsEffects/toastMessages", () => ({}));

const december = { month: "Dec 2026", budget: 1000, spent: 850 };
const january = { month: "Jan 2027", budget: 2500, spent: 123 };
const history = (...data) => ({ success: true, data });
const show = () => render(
  <QueryClientProvider client={queryClient}><SetBudget /></QueryClientProvider>
);

async function settle() {
  // Flush the response and React Query's deferred notifications.
  for (let i = 0; i < 3; i++) {
    await act(async () => { jest.advanceTimersByTime(10); });
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  getBudgets.mockResolvedValue(history(december));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test("a month without a budget replaces the previous bar with the Set prompt", async () => {
  show();
  await settle();
  expect(screen.getByText("85%")).toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  expect(screen.getByText("Set Your Monthly Budget!")).toBeInTheDocument();
  expect(screen.queryByText("Budget - Dec")).not.toBeInTheDocument();
  expect(getBudgets).toHaveBeenCalledTimes(2);
  expect(setBudget).not.toHaveBeenCalled();
});

test("old figures disappear during a slow rollover and the new bar uses January amounts", async () => {
  show();
  await settle();
  expect(screen.getByText("Budget - Dec")).toBeInTheDocument();
  let finish;
  getBudgets.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  expect(screen.getByText("Fetching budget...")).toBeInTheDocument();
  expect(screen.queryByText("85%")).not.toBeInTheDocument();
  finish(history(december, january));
  await settle();
  expect(screen.getByText("Budget - Jan")).toBeInTheDocument();
  expect(screen.getByText("5%")).toBeInTheDocument();
  expect(screen.getByText("₹2,500.00")).toBeInTheDocument();
  expect(screen.getByText("₹123.00")).toBeInTheDocument();
  // BudgetBar schedules the animated fill 100 ms after the new bar mounts.
  act(() => { jest.advanceTimersByTime(100); });
  expect(screen.getByText("", { selector: ".progress-bar" })).toHaveStyle({ width: "5%" });
});

test.each(["focus", "visibilitychange", "pageshow"])("a sleeping tab catches up on %s", async event => {
  show();
  await settle();
  getBudgets.mockResolvedValue(history(december, january));
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  const target = event === "visibilitychange" ? document : window;
  fireEvent(target, new Event(event));
  await settle();
  expect(screen.getByText("Budget - Jan")).toBeInTheDocument();
  fireEvent(target, new Event(event));
  await settle();
  expect(getBudgets).toHaveBeenCalledTimes(2);
});

test("late December history cannot replace the January bar", async () => {
  let finish;
  getBudgets.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(history(december, january));
  show();
  await settle();
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  finish(history(december));
  await settle();
  expect(screen.getByText("Budget - Jan")).toBeInTheDocument();
  expect(screen.getByText("5%")).toBeInTheDocument();
});

test("midnight within the same month leaves the current bar and cache alone", async () => {
  jest.setSystemTime(new Date(2026, 11, 30, 23, 59));
  show();
  await settle();
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  expect(screen.getByText("85%")).toBeInTheDocument();
  expect(getBudgets).toHaveBeenCalledTimes(1);
});

test.each([true, false])("December draft cannot be confirmed in January, existing budget %s", async existing => {
  getBudgets.mockResolvedValue(history());
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Set" }));
  const input = screen.getByRole("spinbutton");
  fireEvent.change(input, { target: { value: "1700" } });
  getBudgets.mockResolvedValue(existing ? history(january) : history());
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent(/Dec 2026.*1,700/);
  expect(setBudget).not.toHaveBeenCalled();
  expect(Boolean(screen.queryByText("Budget - Jan"))).toBe(existing);
  expect(Boolean(screen.queryByRole("button", { name: "Set" }))).toBe(!existing);
});

test("starting January after an expired draft opens a blank input", async () => {
  getBudgets.mockResolvedValue(history());
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Set" }));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "1700" } });
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Set" }));
  expect(screen.getByRole("spinbutton")).toHaveValue(null);
});

test("a sleeping form blocks submission even before its midnight timer runs", async () => {
  setBudget.mockImplementation(() => new Promise(() => {}));
  getBudgets.mockResolvedValue(history());
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Set" }));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "1700" } });
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await settle();
  expect(setBudget).not.toHaveBeenCalled();
});

test("a fresh January draft submits the intended device month", async () => {
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  setBudget.mockImplementation(() => new Promise(() => {}));
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Set" }));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "2200" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await settle();
  expect(setBudget.mock.calls[0][0]).toEqual({
    budget: 2200, budgetMonth: "Jan 2027", utcOffsetMinutes: -new Date().getTimezoneOffset(),
  });
});
