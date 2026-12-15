import React from "react";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import AddExpense from "./AddExpense";
import { useExpenseSearchQuery } from "../../hooks/queries/useExpenseSearchQuery";
import { useAddExpenseMutation } from "../../hooks/mutations/useAddExpenseMutation";
import { useUpdateExpenseMutation } from "../../hooks/mutations/useUpdateExpenseMutation";
import { useSaveMerchantRuleMutation } from "../../hooks/mutations/useSaveMerchantRuleMutation";
import { expenseAddSuccessToast, expenseAddErrorToast } from "../alertsEffects/toastMessages";
import { queryClient } from "../../query/queryClient";
import api from "../../api/axios";
import { queryKeys } from "../../query/queryKeys";

jest.mock("../../hooks/queries/useExpenseSearchQuery", () => ({ useExpenseSearchQuery: jest.fn() }));
jest.mock("../../api/axios", () => ({ post: jest.fn() }));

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
}));
jest.mock("../billScanner/BillUpload", () => () => null);
jest.mock("./NaturalLanguageQuickAdd", () => () => null);
jest.mock("../../api/expenseApi", () => ({
  getExpenseEditData: jest.fn(),
}));
jest.mock("../../query/queryClient", () => ({
  queryClient: { fetchQuery: jest.fn(), invalidateQueries: jest.fn() },
}));

beforeEach(() => {
  useExpenseSearchQuery.mockReturnValue({ data: { data: [] } });
  queryClient.fetchQuery.mockResolvedValue({ data: null });
  useSaveMerchantRuleMutation.mockReturnValue({ mutate: jest.fn(), isPending: false });
});

const mockNavigate = jest.fn();
let mockReceiptState = null;
jest.mock(
  "react-router-dom",
  () => ({
    useNavigate: () => mockNavigate,
    useLocation: () => ({ state: mockReceiptState }),
  }),
  { virtual: true }
);

afterEach(() => {
  jest.clearAllMocks();
});

function fillRequiredFields({ name = "Tx" } = {}) {
  fireEvent.change(screen.getByLabelText(/name of the expense/i), { target: { value: name } });
  fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Food" } });
  fireEvent.change(screen.getByLabelText(/amount spent/i), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText(/date spent/i), { target: { value: "2026-01-15" } });
}

function renderAddExpense(isEdit = { enableEdit: false, expense_id: "" }, setIsEdit = jest.fn()) {
  return render(<AddExpense isEdit={isEdit} setIsEdit={setIsEdit} />);
}

function submitAndCaptureCallbacks(mockMutate, callIndex = 0) {
  fireEvent.submit(document.querySelector("form.add-expense"));
  const [payload, callbacks] = mockMutate.mock.calls[callIndex];
  return { payload, callbacks };
}

describe("New Year expense dates", () => {
  const original = new Date(2027, 0, 1, 0, 1).toISOString();
  const tea = { expenseName: "Tea", expenseAmount: 75, expenseCategory: "Food", expenseDate: original };
  let update;
  beforeEach(() => {
    update = jest.fn();
    useUpdateExpenseMutation.mockReturnValue({ mutate: update });
    useAddExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });
  afterEach(() => { mockReceiptState = null; });

  it.each([["2027-01-01", original], ["2027-01-02", "2027-01-02"]])(
    "shows the local day and preserves the timestamp unless the user changes the date to %s",
    async (selected, sent) => {
      queryClient.fetchQuery.mockResolvedValue({ data: tea });
      renderAddExpense({ enableEdit: true, expense_id: "tea" });
      const date = await screen.findByDisplayValue("2027-01-01");
      fireEvent.change(date, { target: { value: selected } });
      fireEvent.change(screen.getByLabelText(/description/i), { target: { value: "note" } });
      expect(submitAndCaptureCallbacks(update).payload.payload.expenseDate).toBe(sent);
    }
  );

  it.each([["2027-01-01", true], ["2026-12-31", false]])(
    "compares the receipt day %s with the local expense day",
    (expenseDate, expected) => {
      useExpenseSearchQuery.mockReturnValue({ data: { data: [tea] } });
      mockReceiptState = { receiptData: { expenseName: "Cafe", expenseAmount: 75, expenseDate } };
      renderAddExpense();
      const warning = screen.queryByText(/possible duplicate expense detected/i);
      expect(Boolean(warning)).toBe(expected);
      expect(Boolean(screen.queryByText(/2027-01-01/, { selector: ".duplicate-detected-text" }))).toBe(expected);
    }
  );
});

describe("AddExpense receipt linking", () => {
  let add;
  beforeEach(() => {
    mockReceiptState = { receiptData: {
      receiptId: "receipt-1", expenseName: "Tx", expenseAmount: 10,
      expenseCategory: "Food", expenseDate: "2026-01-15",
    } };
    add = jest.fn();
    useAddExpenseMutation.mockReturnValue({ mutate: add });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });
  afterEach(() => { mockReceiptState = null; });

  function saveExpense(data = { _id: "expense-1" }) {
    const { unmount } = renderAddExpense();
    const { callbacks } = submitAndCaptureCallbacks(add);
    act(() => {
      callbacks.onSuccess({ success: true, data, replayed: true });
      callbacks.onSettled();
    });
    return unmount;
  }

  it("waits for the link, then retries only that link after a lost response", async () => {
    let rejectLink;
    api.post.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectLink = reject; }));
    saveExpense();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByText(/linking receipt/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add expense/i })).not.toBeInTheDocument();
    await act(async () => { rejectLink(new Error("response lost")); });
    expect(screen.getByRole("alert")).toHaveTextContent(/expense saved/i);
    expect(mockNavigate).not.toHaveBeenCalled();

    api.post.mockResolvedValueOnce({ data: { success: true } });
    fireEvent.click(screen.getByRole("button", { name: /retry link/i }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/", { replace: true }));
    const link = ["/api/receipts/receipt-1/link", { expenseId: "expense-1" }, { timeout: 15000 }];
    expect(api.post.mock.calls).toEqual([link, link]);
    expect(add).toHaveBeenCalledTimes(1);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.receipts.detail("receipt-1") });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.receipts.lists() });
  });

  it("does not submit another expense when the receipt is already linked elsewhere", async () => {
    api.post.mockRejectedValueOnce({ response: { data: { errorCode: "ALREADY_LINKED_TO_ANOTHER_EXPENSE" } } });
    saveExpense();
    expect(await screen.findByRole("alert")).toHaveTextContent(/another expense/i);
    fireEvent.click(screen.getByRole("button", { name: /open receipts/i }));
    expect(mockNavigate).toHaveBeenCalledWith("/receipts", { replace: true });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("does not redirect the user back after they leave during a pending link", async () => {
    let finish;
    api.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const unmount = saveExpense();
    unmount();
    await act(async () => { finish({ data: { success: true } }); });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("shows partial success if the saved expense ID is unavailable", async () => {
    saveExpense({});
    expect(await screen.findByRole("alert")).toHaveTextContent(/expense saved/i);
    expect(screen.queryByRole("button", { name: /retry link/i })).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe("AddExpense -- stable add-attempt idempotency id", () => {
  let mockAddMutate;

  beforeEach(() => {
    mockAddMutate = jest.fn();
    useAddExpenseMutation.mockReturnValue({ mutate: mockAddMutate });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });

  it("previews and submits the rounded expense, rejecting amounts that become zero", () => {
    renderAddExpense();
    fillRequiredFields();
    const amount = screen.getByLabelText(/amount spent/i);
    fireEvent.change(amount, { target: { value: "0.004" } });
    fireEvent.submit(amount.form);
    expect(mockAddMutate).not.toHaveBeenCalled();
    fireEvent.change(amount, { target: { value: "1.005" } });
    expect(screen.getByText(/will save as ₹1\.01/i)).toBeInTheDocument();
    expect(submitAndCaptureCallbacks(mockAddMutate).payload.expenseAmount).toBe(1.01);
  });

  it("reuses the same id across a retried submit while the form stays open (lost-response retry)", () => {
    renderAddExpense();
    fillRequiredFields();

    const first = submitAndCaptureCallbacks(mockAddMutate, 0);
    fireEvent.submit(document.querySelector("form.add-expense"));
    const second = mockAddMutate.mock.calls[1][0];

    expect(second.id).toBe(first.payload.id);
  });

  it("does not regenerate the id merely because the mutation function reference is re-derived on rerender", () => {
    const { rerender } = renderAddExpense();
    fillRequiredFields();
    const first = submitAndCaptureCallbacks(mockAddMutate, 0);

    // Simulate a new mutation callback after render.
    const newMockMutate = jest.fn();
    useAddExpenseMutation.mockReturnValue({ mutate: newMockMutate });
    rerender(<AddExpense isEdit={{ enableEdit: false, expense_id: "" }} setIsEdit={jest.fn()} />);
    fireEvent.submit(document.querySelector("form.add-expense"));

    expect(newMockMutate.mock.calls[0][0].id).toBe(first.payload.id);
  });

  it("issues a NEW id for the next add after a committed success", () => {
    renderAddExpense();
    fillRequiredFields();
    const first = submitAndCaptureCallbacks(mockAddMutate, 0);

    act(() => {
      first.callbacks.onSuccess({
        success: true,
        message: "Expense Created Successfully",
        data: {},
        derivedData: { status: "synchronized", recoveryPending: false },
        replayed: false,
      });
    });

    fillRequiredFields({ name: "Ta" });
    fireEvent.submit(document.querySelector("form.add-expense"));
    const second = mockAddMutate.mock.calls[1][0];

    expect(second.id).not.toBe(first.payload.id);
  });

  it("clears the in-flight add-attempt id when entering edit mode (a genuinely new form session)", async () => {
    const { rerender } = renderAddExpense({ enableEdit: false, expense_id: "" }, jest.fn());
    fillRequiredFields();
    const first = submitAndCaptureCallbacks(mockAddMutate, 0);

    await act(async () => {
      rerender(<AddExpense isEdit={{ enableEdit: true, expense_id: "some-expense-id" }} setIsEdit={jest.fn()} />);
    });
    await waitFor(() => expect(queryClient.fetchQuery).toHaveBeenCalled());

    rerender(<AddExpense isEdit={{ enableEdit: false, expense_id: "" }} setIsEdit={jest.fn()} />);
    fillRequiredFields({ name: "Ta" });
    fireEvent.submit(document.querySelector("form.add-expense"));
    const second = mockAddMutate.mock.calls[1][0];

    expect(second.id).not.toBe(first.payload.id);
  });
});

describe("AddExpense -- committed success UX (synchronized vs pending)", () => {
  let mockAddMutate;

  beforeEach(() => {
    mockAddMutate = jest.fn();
    useAddExpenseMutation.mockReturnValue({ mutate: mockAddMutate });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });

  it("a synchronized 2xx follows the normal success path with the unmodified backend message", () => {
    renderAddExpense();
    fillRequiredFields();
    const { callbacks } = submitAndCaptureCallbacks(mockAddMutate, 0);

    act(() => {
      callbacks.onSuccess({
        success: true,
        message: "Expense Created Successfully",
        data: {},
        derivedData: { status: "synchronized", recoveryPending: false },
        replayed: false,
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith("/");
    expect(expenseAddSuccessToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Expense Created Successfully" })
    );
    expect(screen.getByLabelText(/name of the expense/i).value).toBe("");
  });

  it("a committed-but-pending 2xx still follows the success path, with calm non-alarming wording", () => {
    renderAddExpense();
    fillRequiredFields();
    const { callbacks } = submitAndCaptureCallbacks(mockAddMutate, 0);

    act(() => {
      callbacks.onSuccess({
        success: true,
        message: "Expense Created Successfully",
        data: {},
        derivedData: { status: "pending", budget: "pending", report: "synchronized", recoveryPending: true },
        replayed: false,
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith("/");
    expect(screen.getByLabelText(/name of the expense/i).value).toBe("");

    const toastArg = expenseAddSuccessToast.mock.calls[0][0];
    expect(toastArg.message).toBe("Expense saved. Budget and insights are still refreshing.");
    expect(toastArg.message.toLowerCase()).not.toMatch(/fail|error|resubmit|try again|fraud|security/);
  });

  it("an idempotent replay (replayed:true) is treated as committed success, not a duplicate warning", () => {
    renderAddExpense();
    fillRequiredFields();
    const { callbacks } = submitAndCaptureCallbacks(mockAddMutate, 0);

    act(() => {
      callbacks.onSuccess({
        success: true,
        message: "Expense Created Successfully",
        data: {},
        derivedData: { status: "synchronized", recoveryPending: false },
        replayed: true,
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith("/");
    expect(expenseAddErrorToast).not.toHaveBeenCalled();
    expect(expenseAddSuccessToast).toHaveBeenCalled();
  });
});

describe("AddExpense -- genuine failure and idempotency-conflict UX", () => {
  let mockAddMutate;

  beforeEach(() => {
    mockAddMutate = jest.fn();
    useAddExpenseMutation.mockReturnValue({ mutate: mockAddMutate });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });

  it("a genuine primary failure (500) keeps the failure UX: form state kept, not navigated, error toast shown", () => {
    renderAddExpense();
    fillRequiredFields({ name: "Failing entry" });
    const { callbacks } = submitAndCaptureCallbacks(mockAddMutate, 0);

    act(() => {
      callbacks.onError({ response: { status: 500, data: { message: "Internal Server Error" } } });
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(expenseAddErrorToast).toHaveBeenCalledWith({ message: "Internal Server Error" });
    expect(screen.getByLabelText(/name of the expense/i).value).toBe("Failing entry");
  });

  it("an idempotency conflict (409) is a controlled error, not masqueraded as success -- form stays open, no duplicate resubmit id change", () => {
    renderAddExpense();
    fillRequiredFields({ name: "Conflicting entry" });
    const { payload, callbacks } = submitAndCaptureCallbacks(mockAddMutate, 0);

    act(() => {
      callbacks.onError({ response: { status: 409, data: { errorCode: "IDEMPOTENCY_KEY_CONFLICT" } } });
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(expenseAddErrorToast).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/name of the expense/i).value).toBe("Conflicting entry");

    fireEvent.submit(document.querySelector("form.add-expense"));
    expect(mockAddMutate.mock.calls[1][0].id).toBe(payload.id);
  });
});

describe("AddExpense -- Category Normalization: edit-load display and unknown-category submit", () => {
  beforeEach(() => {
    useAddExpenseMutation.mockReturnValue({ mutate: jest.fn() });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });

  it("#17: displays a historical category's mechanically-normalized (trimmed/collapsed/Title-Cased) form when loaded into edit mode", async () => {
    queryClient.fetchQuery.mockResolvedValue({
      data: {
        expenseName: "Doctor visit",
        expenseCategory: "  medical   checkup ",
        expenseAmount: 200,
        expenseDate: "2026-01-10T00:00:00.000Z",
        expenseDescription: "Routine checkup",
      },
    });

    await act(async () => {
      renderAddExpense({ enableEdit: true, expense_id: "existing-expense-1" }, jest.fn());
    });
    await waitFor(() => expect(queryClient.fetchQuery).toHaveBeenCalled());

    await waitFor(() =>
      expect(screen.getByLabelText(/category/i).value).toBe("Medical Checkup")
    );
  });

  it("#17b: an already-canonical historical category loads unchanged", async () => {
    queryClient.fetchQuery.mockResolvedValue({
      data: {
        expenseName: "Groceries",
        expenseCategory: "Food",
        expenseAmount: 50,
        expenseDate: "2026-01-10T00:00:00.000Z",
        expenseDescription: "Weekly groceries",
      },
    });

    await act(async () => {
      renderAddExpense({ enableEdit: true, expense_id: "existing-expense-2" }, jest.fn());
    });
    await waitFor(() => expect(queryClient.fetchQuery).toHaveBeenCalled());

    await waitFor(() => expect(screen.getByLabelText(/category/i).value).toBe("Food"));
  });

  it("#18: an unknown/custom category remains freely editable and submits normally (no fixed dropdown/allowlist)", () => {
    const mockAddMutate = jest.fn();
    useAddExpenseMutation.mockReturnValue({ mutate: mockAddMutate });

    renderAddExpense();
    fireEvent.change(screen.getByLabelText(/name of the expense/i), { target: { value: "Fish tank filter" } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "Pet Supplies" } });
    fireEvent.change(screen.getByLabelText(/amount spent/i), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText(/date spent/i), { target: { value: "2026-01-15" } });

    expect(screen.getByLabelText(/category/i).value).toBe("Pet Supplies");

    fireEvent.submit(document.querySelector("form.add-expense"));

    expect(mockAddMutate).toHaveBeenCalledTimes(1);
    expect(mockAddMutate.mock.calls[0][0].expenseCategory).toBe("Pet Supplies");
  });
});

describe("AddExpense -- natural-language Quick Add (AI-002) entry point", () => {
  beforeEach(() => {
    useAddExpenseMutation.mockReturnValue({ mutate: jest.fn() });
    useUpdateExpenseMutation.mockReturnValue({ mutate: jest.fn() });
  });

  it("renders a Quick add button alongside the Upload button", () => {
    renderAddExpense();

    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Quick Add" })).toBeInTheDocument();
  });

  it("clicking Quick add shows the NaturalLanguageQuickAdd component and hides the form", () => {
    renderAddExpense();

    fireEvent.click(screen.getByRole("button", { name: "Quick Add" }));

    expect(screen.queryByRole("button", { name: "Quick Add" })).not.toBeInTheDocument();
    expect(document.querySelector("form.add-expense")).not.toBeInTheDocument();
  });

  it("Quick add and Upload never render at the same time", () => {
    renderAddExpense();

    fireEvent.click(screen.getByRole("button", { name: "Upload" }));

    expect(screen.queryByRole("button", { name: "Quick Add" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload" })).not.toBeInTheDocument();
  });
});
