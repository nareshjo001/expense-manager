const { setbudget } = require("../Controllers/BudgetControllers/setbudget");
const { updatebudget } = require("../Controllers/BudgetControllers/updatebudget");
const { BudgetModel } = require("../config/Schemas");
const recovery = require("../Services/syncRecoveryService");
const { getMonthKey } = require("../utils/monthKeyNormalization");

jest.mock("../config/Schemas", () => ({
  UserModel: { findById: async id => ({ _id: id }) },
  BudgetModel: { findOneAndUpdate: jest.fn(), findOne: () => ({ lean: async () => ({}) }) },
}));
jest.mock("../Services/syncRecoveryService", () => ({
  reserve: jest.fn(async () => ({ budgetReservations: [] })),
  synchronizeAfterMutation: jest.fn(),
}));
jest.mock("../utils/expenseCache", () => ({ clearUserExpenseCache: jest.fn() }));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-31T18:31:00Z"));
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe.each([["set", setbudget], ["update", updatebudget]])("%s monthly budget", (_, handle) => {
  async function submit(fields) {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await handle({ userId: "u", body: { budget: 2200, ...fields } }, res);
    return res.status.mock.calls[0][0];
  }

  test.each([
    ["Jan 2027", 330, "2026-12-31T18:31:00Z"],
    ["Dec 2026", -300, "2027-01-01T03:00:00Z"],
    ["Feb 2027", 330, "2027-01-31T18:30:00Z"],
  ])("writes and recomputes %s using one date", async (budgetMonth, utcOffsetMinutes, at) => {
    jest.setSystemTime(new Date(at));
    expect(await submit({ budgetMonth, utcOffsetMinutes })).toBe(200);
    expect(BudgetModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ userId: "u", month: budgetMonth });
    expect(BudgetModel.findOneAndUpdate.mock.calls[0][1].$set.budget).toBe(2200);
    const date = recovery.reserve.mock.calls[0][0].budgetDates[0];
    expect(getMonthKey(date)).toBe(budgetMonth);
    expect(recovery.synchronizeAfterMutation.mock.calls[0][0].budgetDates).toEqual([date]);
  });

  test.each([
    { budgetMonth: "Dec 2026", utcOffsetMinutes: 330 },
    { budgetMonth: "Jan 2027", utcOffsetMinutes: 900 },
    { budgetMonth: "Jan 2027", utcOffsetMinutes: -800 },
    { budgetMonth: "Jan 2027" }, { utcOffsetMinutes: 330 },
    { budgetMonth: "Jan 2027", utcOffsetMinutes: "330" },
  ])("rejects a closed month or invalid calendar before reserving %j", async fields => {
    expect(await submit(fields)).toBe(400);
    expect(recovery.reserve).not.toHaveBeenCalled();
    expect(BudgetModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test("amount-only requests from older clients keep the server month", async () => {
    expect(await submit({})).toBe(200);
    expect(BudgetModel.findOneAndUpdate.mock.calls[0][0].month).toBe(getMonthKey(new Date()));
  });
});