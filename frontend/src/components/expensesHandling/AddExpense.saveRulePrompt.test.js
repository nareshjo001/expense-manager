import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LandingPage from "../landingPage/LandingPage";
import { linkReceipt } from "../../api/receiptsApi";
import { useAddExpenseMutation } from "../../hooks/mutations/useAddExpenseMutation";
import { useUpdateExpenseMutation } from "../../hooks/mutations/useUpdateExpenseMutation";
import { useSaveMerchantRuleMutation } from "../../hooks/mutations/useSaveMerchantRuleMutation";
import {
  expenseAddSuccessToast,
  merchantRuleSaveSuccessToast,
  merchantRuleSaveErrorToast,
} from "../alertsEffects/toastMessages";
import { queryClient } from "../../query/queryClient";

jest.mock("../../hooks/mutations/useAddExpenseMutation", () => ({
  useAddExpenseMutation: jest.fn(),
}));
jest.mock("../../hooks/mutations/useUpdateExpenseMutation", () => ({
  useUpdateExpenseMutation: jest.fn(),
}));
jest.mock("../../hooks/mutations/useSaveMerchantRuleMutation", () => ({
  useSaveMerchantRuleMutation: jest.fn(),
}));
jest.mock("../alertsEffects/toastMessages", () => ({
  expenseAddSuccessToast: jest.fn(),
  expenseAddErrorToast: jest.fn(),
  merchantRuleSaveSuccessToast: jest.fn(),
  merchantRuleSaveErrorToast: jest.fn(),
}));
jest.mock("../billScanner/BillUpload", () => () => null);
jest.mock("../../api/expenseApi", () => ({
  getExpenseEditData: jest.fn(),
}));
jest.mock("../../query/queryClient", () => ({
  queryClient: { fetchQuery: jest.fn(), invalidateQueries: jest.fn() },
}));

// Jest 27 cannot resolve the router's v7 DOM exports.
jest.mock("react-router-dom", () => {
  global.TextEncoder = require("util").TextEncoder;
  return jest.requireActual("react-router");
}, { virtual: true });
jest.mock("../../api/receiptsApi", () => ({ linkReceipt: jest.fn() }));
jest.mock("../../hooks/mutations/useDeleteExpenseMutation", () => ({
  useDeleteExpenseMutation: () => ({ mutate: jest.fn() }),
}));
jest.mock("./budget/BudgetsPage", () => () => null);
jest.mock("./AddIncome", () => () => null);
jest.mock("../imports/Imports", () => ({
  ThemeContext: require("react").createContext({ theme: "light-theme", toggleTheme: jest.fn() }),
  Add: jest.requireActual("./Add").default,
  ExpensesPage: () => <h1>Expense list</h1>,
  ReceiptInbox: () => <h1>Receipt inbox</h1>,
  MerchantRules: () => null,
  RecurringPage: () => null,
  NotificationPreferences: () => null,
  SiaPreferences: () => null,
  DataTransfer: () => null,
}));

beforeEach(() => {
  queryClient.fetchQuery.mockResolvedValue({ data: null });
  process.env.REACT_APP_BACKEND_URL = "http://localhost:8080";
  global.fetch = jest.fn(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ predictedCategory: "Food", confidence: 92 }),
    })
  );
});

afterEach(() => {
  jest.clearAllMocks();
  delete global.fetch;
});

function renderAddExpense(state = null) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/add", state }]}>
      <LandingPage />
    </MemoryRouter>
  );
}

async function fillNameAndWaitForPrediction(name = "Starbucks Coffee") {
  fireEvent.change(screen.getByLabelText(/name of the expense/i), { target: { value: name } });
  await waitFor(() => expect(screen.getByLabelText(/category/i)).toHaveValue("Food"));
}

function fillRemainingFieldsAndSubmit() {
  fireEvent.change(screen.getByLabelText(/amount spent/i), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText(/date spent/i), { target: { value: "2026-01-15" } });
  fireEvent.click(screen.getByText("Add Expense", { selector: 'button[type="submit"]' }));
}

describe("AddExpense -- save-rule prompt (CAT-001-T05)", () => {
  let mockAddMutate;
  let mockSaveRuleMutate;

  beforeEach(() => {
    mockAddMutate = jest.fn((_payload, { onSuccess }) => onSuccess({}));
    useAddExpenseMutation.mockReturnValue({ mutate: mockAddMutate });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
    mockSaveRuleMutate = jest.fn();
    useSaveMerchantRuleMutation.mockReturnValue({ mutate: mockSaveRuleMutate, isPending: false });
  });

  it("prompts to save a rule when the submitted category overrides the ML prediction", async () => {
    renderAddExpense();
    await fillNameAndWaitForPrediction();

    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();

    expect(await screen.findByText("Expense list")).toBeInTheDocument();
    expect(screen.queryByLabelText(/name of the expense/i)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: /remember that/i })).toBeInTheDocument();
    expect(expenseAddSuccessToast).toHaveBeenCalledTimes(1);
    expect(mockSaveRuleMutate).not.toHaveBeenCalled();
    expect(screen.getByText("Starbucks Coffee")).toBeInTheDocument();
    expect(screen.getByText("Entertainment")).toBeInTheDocument();
  });

  it("keeps the correction through a receipt link retry without adding another expense", async () => {
    mockAddMutate.mockImplementation((_payload, { onSuccess }) => onSuccess({ data: { _id: "saved" } }));
    linkReceipt.mockRejectedValueOnce(new Error("lost reply")).mockResolvedValueOnce({ success: true });
    renderAddExpense({ receiptData: { receiptId: "receipt-1", expenseName: "Scan" } });
    await fillNameAndWaitForPrediction();
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();

    const retry = await screen.findByRole("button", { name: /retry link/i });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByText("Expense list")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent(/Starbucks Coffee.*Entertainment/);
    expect(mockAddMutate).toHaveBeenCalledTimes(1);
    expect(linkReceipt).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved correction available when opening Receipts for manual linking", async () => {
    renderAddExpense({ receiptData: { receiptId: "receipt-1", expenseName: "Scan" } });
    await fillNameAndWaitForPrediction();
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();
    fireEvent.click(await screen.findByRole("button", { name: /open receipts/i }));
    expect(await screen.findByText("Receipt inbox")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent(/Starbucks Coffee.*Entertainment/);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockSaveRuleMutate).not.toHaveBeenCalled();
  });

  it("leaves the form available without offering a rule when the save fails", async () => {
    mockAddMutate.mockImplementation((_payload, { onError }) => onError({ response: { status: 409 } }));
    renderAddExpense();
    await fillNameAndWaitForPrediction();
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();
    expect(screen.getByLabelText(/name of the expense/i)).toHaveValue("Starbucks Coffee");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not prompt when the submitted category matches the ML prediction", async () => {
    renderAddExpense();
    await fillNameAndWaitForPrediction();

    fillRemainingFieldsAndSubmit();

    expect(await screen.findByText("Expense list")).toBeInTheDocument();
    expect(screen.queryByText(/remember that/i)).not.toBeInTheDocument();
  });

  it("does not prompt for a plain, uncorrected submission with no ML prediction at all", async () => {
    renderAddExpense();

    fireEvent.change(screen.getByLabelText(/name of the expense/i), { target: { value: "AB" } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Food" } });
    fillRemainingFieldsAndSubmit();

    expect(await screen.findByText("Expense list")).toBeInTheDocument();
    expect(screen.queryByText(/remember that/i)).not.toBeInTheDocument();
  });

  it("confirming the prompt saves the merchant rule and shows a success toast", async () => {
    mockSaveRuleMutate.mockImplementation((_vars, { onSuccess }) => onSuccess());
    renderAddExpense();
    await fillNameAndWaitForPrediction();

    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();

    fireEvent.click(await screen.findByRole("button", { name: /save rule/i }));

    expect(mockSaveRuleMutate).toHaveBeenCalledWith(
      { merchantName: "Starbucks Coffee", category: "Entertainment" },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) })
    );
    expect(merchantRuleSaveSuccessToast).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/remember that/i)).not.toBeInTheDocument();
  });

  it("surfaces a save-rule error via the error toast and still dismisses the prompt", async () => {
    mockSaveRuleMutate.mockImplementation((_vars, { onError }) => onError({ response: { data: { message: "boom" } } }));
    renderAddExpense();
    await fillNameAndWaitForPrediction();

    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();

    fireEvent.click(await screen.findByRole("button", { name: /save rule/i }));

    expect(merchantRuleSaveErrorToast).toHaveBeenCalledWith({ message: "boom" });
    expect(screen.queryByText(/remember that/i)).not.toBeInTheDocument();
  });

  it("prevents duplicate confirmation and dismissal while the rule is saving", async () => {
    renderAddExpense();
    await fillNameAndWaitForPrediction();
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    useSaveMerchantRuleMutation.mockReturnValue({ mutate: mockSaveRuleMutate, isPending: true });
    fillRemainingFieldsAndSubmit();

    expect(await screen.findByText("Expense list")).toBeInTheDocument();
    const saving = screen.getByRole("button", { name: /saving/i });
    expect(saving).toBeDisabled();
    expect(screen.getByRole("button", { name: /no thanks/i })).toBeDisabled();
    fireEvent.click(saving);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(mockSaveRuleMutate).not.toHaveBeenCalled();
  });

  it("dismissing the prompt does not save a rule", async () => {
    renderAddExpense();
    await fillNameAndWaitForPrediction();

    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Entertainment" } });
    fillRemainingFieldsAndSubmit();

    fireEvent.click(await screen.findByRole("button", { name: /no thanks/i }));
    expect(screen.getByText("Expense list")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Add" }));
    expect(await screen.findByLabelText(/name of the expense/i)).toHaveValue("");
    expect(mockAddMutate).toHaveBeenCalledTimes(1);
    expect(mockSaveRuleMutate).not.toHaveBeenCalled();
    expect(screen.queryByText(/remember that/i)).not.toBeInTheDocument();
  });
});
