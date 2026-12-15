"use strict";

jest.mock("../sia/llmService", () => ({ askLlm: jest.fn() }));

const { askLlm } = require("../sia/llmService");
const { answerDirectly, validateDirectAnswer, askWithTransientRetry } = require("../sia/directAnswerService");
const { copySafe } = require("../sia/financialSnapshotService");

const snapshot = { period: { label: "this month" }, analytics: { summary: { totalSpent: 4250 } }, income: { currentMonthTotal: 10000 } };

describe("SIA direct answer service", () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it("passes explanatory questions and the sanitized report to the model", async () => {
    askLlm.mockResolvedValue({ answer: "Your income exceeds spending." });

    await expect(answerDirectly({ question: "Explain my cash flow.", snapshot })).resolves.toEqual({
      ok: true,
      answer: "Your income exceeds spending.",
    });
    expect(askLlm).toHaveBeenCalledWith(expect.objectContaining({ question: "Explain my cash flow.", context: { financialReport: snapshot } }));
    expect(askLlm.mock.calls[0][0].structuredOutput).toBeUndefined();
  });

  it("uses only the report for a current spending total", async () => {
    askLlm.mockResolvedValue({ answer: "You spent INR 999 this month." });
    const report = { ...snapshot, analytics: { summary: { totalSpent: 123 } } };
    const result = await answerDirectly({ question: "How much did I spend this month?", snapshot: report });
    expect(result).toMatchObject({ ok: true, answer: "You spent ₹123 this month." });
    expect(askLlm).not.toHaveBeenCalled();
  });

  it.each([
    ["What is my current month’s total spent?", "₹4,250"],
    ["What is my income this month?", "₹10,000"],
    ["What's my income vs expenses this month?", "₹10,000"],
    ["What is my net cash flow this month?", "₹5,750"],
  ])("calculates %s without calling the provider", async (question, expected) => {
    const result = await answerDirectly({ question, snapshot });
    expect(result.ok).toBe(true);
    expect(result.answer).toContain(expected);
    if (question.includes("vs")) expect(result.answer).toContain("₹4,250");
    expect(askLlm).not.toHaveBeenCalled();
  });

  it.each([null, undefined, NaN, Infinity, "123"])("never substitutes zero for unavailable spending (%s)", async totalSpent => {
    askLlm.mockResolvedValue({ answer: "You spent ₹0 this month." });
    const result = await answerDirectly({
      question: "How much have I spent this month?", snapshot: { ...snapshot, analytics: { summary: { totalSpent } } },
    });
    expect(result.answer).toMatch(/unavailable/i);
    expect(result.answer).not.toMatch(/\d/);
    expect(askLlm).not.toHaveBeenCalled();
  });

  it("distinguishes zero from missing data and subtracts exact paise for negative cash flow", async () => {
    const report = { ...snapshot, analytics: { summary: { totalSpent: 0 } }, income: { currentMonthTotal: 0.1 } };
    const spend = await answerDirectly({ question: "Total spending this month?", snapshot: report });
    expect(spend.answer).toContain("₹0");
    report.analytics.summary.totalSpent = 0.3;
    const net = await answerDirectly({ question: "Net cash flow this month?", snapshot: report });
    expect(net.answer).toContain("-₹0.20");
  });

  it.each([
    "You spent INR 999 this month.",
    "You spent ₹10,000 this month.",
    "Your income is ₹4,250 this month.",
    "You spent ₹4,250 last month.",
    "You spent ₹4,250 this month and Rs. 999 yesterday.",
    "You spent 999.",
    "Your spending was 999 rupees.",
    "You spent ₹4,250.001 this month.",
    "You spent -₹4,250 this month.",
    "You spent ₹4,250 lakh this month.",
  ])("rejects an unsupported claim %s", answer => {
    expect(validateDirectAnswer({ question: "How much did I spend this month?", answer, snapshot }).valid).toBe(false);
  });

  it("accepts a matching grouped rupee amount for the requested period", () => {
    expect(validateDirectAnswer({
      question: "How much did I spend this month?", answer: "You spent INR 4,250.00 this month.", snapshot,
    })).toEqual({ valid: true });
  });

  it.each(["How much did I spend last month?", "How much did I spend on food this month?",
    "What was my spending yesterday?", "Explain my budget."])("does not reuse a monthly total for %s", async question => {
    askLlm.mockResolvedValue({ answer: "You spent ₹4,250 this month." });
    const result = await answerDirectly({ question, snapshot });
    expect(result.ok === false || /unavailable/i.test(result.answer)).toBe(true);
    expect(result.answer || "").not.toContain("4,250");
  });

  it("answers from the requested category or budget field without using the overall total", async () => {
    const report = { ...snapshot, analytics: {
      ...snapshot.analytics,
      categories: { monthly: { categoryDistribution: [{ category: "Food", amount: 25.75 }] } },
      budgets: { hasBudget: true, budget: 5000, remainingBudget: 750 },
    } };
    const ask = question => answerDirectly({ question, snapshot: report });
    expect((await ask("How much did I spend on food this month?")).answer).toContain("₹25.75");
    expect((await ask("What is my budget this month?")).answer).toContain("₹5,000");
    expect((await ask("What is my remaining budget this month?")).answer).toContain("₹750");
    expect(askLlm).not.toHaveBeenCalled();
  });

  it("withholds totals if the supplied report period or spending fields disagree", async () => {
    const question = "How much did I spend this month?";
    for (const report of [
      { ...snapshot, period: { label: "last month" } },
      { ...snapshot, analytics: { ...snapshot.analytics, spending: { totalSpent: 123 } } },
    ]) {
      const result = await answerDirectly({ question, snapshot: report });
      expect(result.answer).toMatch(/unavailable/i);
      expect(result.answer).not.toMatch(/\d/);
    }
    expect(askLlm).not.toHaveBeenCalled();
  });

  it("keeps verified spending in a longer explanation but rejects an added claim", async () => {
    const question = "Explain my spending this month.";
    const answer = "You spent INR 4250.00 this month. Income exceeded spending.";
    askLlm.mockResolvedValueOnce({ answer });
    await expect(answerDirectly({ question, snapshot })).resolves.toEqual({ ok: true, answer });
    for (const extra of [" You spent ₹999.", " You spent fifty.", " Your income is ₹4,250."]) {
      expect(validateDirectAnswer({ question, snapshot, answer: answer + extra }).valid).toBe(false);
    }
  });

  it("allows a user-requested duration but never treats it as proof of an amount", () => {
    const question = "Show me my spending trend over the last 3 months.";
    expect(validateDirectAnswer({ question, snapshot, answer: "The last 3 months look similar." }).valid).toBe(true);
    expect(validateDirectAnswer({ question, snapshot, answer: "You spent ₹3." }).valid).toBe(false);
  });

  it("allows a derived financial calculation while retaining leakage checks", () => {
    expect(validateDirectAnswer({ answer: "Your net cash flow is ₹5,750.", snapshot })).toEqual({ valid: true });
    expect(validateDirectAnswer({ answer: "Internal userId is abcdef0123456789abcdef01.", snapshot })).toEqual({
      valid: false,
      reasonCode: "RAW_DATA_LEAKAGE",
    });
  });

  it("retries exactly once for a transient provider response", async () => {
    askLlm.mockRejectedValueOnce(Object.assign(new Error("rate limited"), { httpStatus: 429, retryAfterMs: 0 })).mockResolvedValueOnce({ answer: "Recovered." });

    await expect(askWithTransientRetry({ question: "test" })).resolves.toEqual({ answer: "Recovered." });
    expect(askLlm).toHaveBeenCalledTimes(2);
  });

  it("strips transaction-like report values before the model can receive them", () => {
    expect(copySafe({ expenseName: "Purchase - Birthday", expenseDate: "2026-08-13", category: "Shopping", amount: 780 })).toEqual({
      category: "Shopping",
      amount: 780,
    });
  });
});
