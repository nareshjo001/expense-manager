import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import LandingPage from "./LandingPage";
import { useDeleteExpenseMutation } from "../../hooks/mutations/useDeleteExpenseMutation";
import { deleteSuccessToast, deleteErrorToast } from "../imports/Imports";
import { clearAccessToken, getAccessToken, setAccessToken } from "../../api/sessionClient";

jest.mock("../../hooks/mutations/useDeleteExpenseMutation", () => ({
  useDeleteExpenseMutation: jest.fn(),
}));

jest.mock(
  "react-router-dom",
  () => ({
    Routes: ({ children }) => <>{children}</>,
    Route: ({ element }) => element,
    Link: ({ to, children, ...rest }) => (
      <a href={typeof to === "string" ? to : "#"} {...rest}>
        {children}
      </a>
    ),
    useLocation: () => ({ pathname: "/" }),
    useNavigate: () => jest.fn(),
  }),
  { virtual: true }
);

jest.mock("../../query/queryClient", () => ({
  queryClient: { clear: jest.fn() },
}));

jest.mock("../imports/Imports", () => {
  const React = require("react");
  return {
    ThemeContext: React.createContext({ theme: "light-theme", toggleTheme: jest.fn() }),
    ExpensesPage: ({ onDelete }) => (
      <button onClick={() => onDelete("expense-1")}>trigger-delete</button>
    ),
    AddExpense: () => null,
    DeleteAlert: ({ confirmDeleteHandler, cancelDeleteHandler }) => (
      <div data-testid="delete-alert">
        <button onClick={confirmDeleteHandler}>confirm-delete</button>
        <button onClick={cancelDeleteHandler}>cancel-delete</button>
      </div>
    ),
    deleteSuccessToast: jest.fn(),
    deleteErrorToast: jest.fn(),
    Add: () => null,
    MerchantRules: () => null,
    // The mock router renders routes without matching the URL.
    RecurringPage: () => null,
    NotificationPreferences: () => null,
    DataExport: () => null,
    ReceiptInbox: () => null,
    ImportWizard: () => null,
    SiaPreferences: () => null,
    DataTransfer: () => null,
  };
});

jest.mock("../charts/linechart/TrendChartPage", () => () => null);
jest.mock("../charts/barchart/BarChartPage", () => () => null);
jest.mock("../charts/piechart/PieChartPage", () => () => null);
jest.mock("../monthlyInsights/Insights", () => () => null);
jest.mock("../expensesHandling/budget/BudgetsPage", () => () => null);

beforeEach(() => {
  setAccessToken("fake-test-token");
});

afterEach(() => {
  jest.clearAllMocks();
  clearAccessToken();
});

function renderLandingPage() {
  return render(
    <LandingPage setIsSpinnerLoad={jest.fn()} setIsLogout={jest.fn()} setIsLoggedIn={jest.fn()} />
  );
}

function triggerDeleteAndCapture(mockMutate) {
  fireEvent.click(screen.getByText("trigger-delete"));
  fireEvent.click(screen.getByText("confirm-delete"));

  if (mockMutate.mock.calls.length === 0) {
    // eslint-disable-next-line no-console
    console.error("[DIAG] mutate was never called.", {
      accessToken: getAccessToken(),
      deleteAlertPresent: !!screen.queryByTestId("delete-alert"),
      confirmButtonPresent: !!screen.queryByText("confirm-delete"),
    });
  }

  const [confirmDeleteId, callbacks] = mockMutate.mock.calls[mockMutate.mock.calls.length - 1];
  return { confirmDeleteId, callbacks };
}

describe("LandingPage confirmDeleteHandler -- committed delete UX", () => {
  let mockDeleteMutate;

  beforeEach(() => {
    mockDeleteMutate = jest.fn();
    useDeleteExpenseMutation.mockReturnValue({ mutate: mockDeleteMutate });
  });

  it("renders the interaction-blocking settings overlay and allows choosing chart options", () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });

    try {
      const { container } = renderLandingPage();
      fireEvent.click(container.querySelector(".mobile-bottom-nav-btn"));

      expect(container.querySelector(".settings-overlay")).toBeInTheDocument();
      expect(container.querySelector(".mobile-settings-panel")).toBeInTheDocument();

      const chartsToggle = container.querySelector(".mobile-menu-dropdown-toggle");
      expect(chartsToggle).toBeInTheDocument();

      expect(screen.queryByText("Trend Flow")).not.toBeInTheDocument();
      fireEvent.click(chartsToggle);
      expect(screen.getByText("Trend Flow")).toBeInTheDocument();
      expect(screen.getByText("Bars View")).toBeInTheDocument();
      expect(screen.getByText("Pie Scope")).toBeInTheDocument();

      fireEvent.click(container.querySelector(".settings-overlay"));
      expect(container.querySelector(".settings-overlay")).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("a synchronized 2xx closes the confirmation modal and shows the plain success toast", () => {
    renderLandingPage();
    const { callbacks } = triggerDeleteAndCapture(mockDeleteMutate);

    act(() => {
      callbacks.onSuccess({ success: true, derivedData: { status: "synchronized", recoveryPending: false } });
    });

    expect(deleteSuccessToast).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("delete-alert")).not.toBeInTheDocument();
  });

  it("a committed-but-pending 2xx STILL closes the modal and toasts success, with the pending flag surfaced", () => {
    renderLandingPage();
    const { callbacks } = triggerDeleteAndCapture(mockDeleteMutate);

    act(() => {
      callbacks.onSuccess({
        success: true,
        derivedData: { status: "pending", budget: "pending", report: "synchronized", recoveryPending: true },
      });
    });

    expect(deleteSuccessToast).toHaveBeenCalledWith(true);
    expect(screen.queryByTestId("delete-alert")).not.toBeInTheDocument();
  });

  it("warns about an incomplete receipt unlink without offering to delete again", () => {
    renderLandingPage();
    const { callbacks } = triggerDeleteAndCapture(mockDeleteMutate);
    act(() => { callbacks.onSuccess({ success: true, receiptUnlinkPending: true }); });
    expect(deleteSuccessToast).toHaveBeenCalledWith(false, true);
    expect(screen.queryByTestId("delete-alert")).not.toBeInTheDocument();
  });

  it("a genuine primary failure (500) does NOT close the modal or toast success", () => {
    renderLandingPage();
    const { callbacks } = triggerDeleteAndCapture(mockDeleteMutate);

    act(() => {
      callbacks.onError({ response: { status: 500, data: { message: "Internal Server Error" } } });
    });

    expect(deleteSuccessToast).not.toHaveBeenCalled();
    expect(deleteErrorToast).toHaveBeenCalledWith({ message: "Internal Server Error" });
    expect(screen.getByTestId("delete-alert")).toBeInTheDocument();
  });

  it("an idempotency/other conflict (409) is a controlled error -- not masqueraded as success, modal stays open", () => {
    renderLandingPage();
    const { callbacks } = triggerDeleteAndCapture(mockDeleteMutate);

    act(() => {
      callbacks.onError({ response: { status: 409, data: { errorCode: "IDEMPOTENCY_KEY_CONFLICT" } } });
    });

    expect(deleteSuccessToast).not.toHaveBeenCalled();
    expect(deleteErrorToast).not.toHaveBeenCalled();
    expect(screen.getByTestId("delete-alert")).toBeInTheDocument();
  });
});
