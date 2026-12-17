"use strict";

function setup(overrides = {}) {
  jest.resetModules();
  const row = {
    _id: "rent", userId: "tenant", status: "active", scheduleVersion: 3,
    nextDueDate: new Date("2025-01-01T06:00:00Z"), skippedDates: [],
    expenseName: "Rent", expenseAmount: 500, expenseCategory: "Housing",
    ...overrides,
  };
  const matches = (filter) => Object.entries(filter).every(([key, value]) => {
    if (value instanceof Date) return +row[key] === +value;
    if (value && value.$in) return value.$in.includes(row[key]);
    if (value && "$ne" in Object(value)) return row[key] !== value.$ne;
    return row[key] === value;
  });
  const model = {
    find: () => ({ lean: async () => [{ ...row }] }),
    findOne: (filter) => ({ lean: async () => matches(filter) ? { ...row } : null }),
    findOneAndUpdate: jest.fn((filter, update) => {
      const execute = async () => {
        if (!matches(filter)) return null;
        Object.assign(row, update.$set);
        if (update.$inc) row.scheduleVersion += update.$inc.scheduleVersion;
        if (update.$addToSet) row.skippedDates = [...row.skippedDates, update.$addToSet.skippedDates];
        return { ...row };
      };
      return { lean: execute, then: (resolve, reject) => execute().then(resolve, reject) };
    }),
  };
  let tick;
  const insert = jest.fn(async (doc) => ({ ...doc, _id: "posted" }));
  const notify = jest.fn(async () => ({ _id: "notice" }));
  const sync = jest.fn(async () => ({ recoveryPending: false }));
  const abandon = jest.fn();
  const tokens = { budgetReservations: [{ token: "budget" }], reportReservation: { token: "report" } };
  const reserve = jest.fn(async () => tokens);
  jest.doMock("node-cron", () => ({ schedule: (_, fn) => { tick = fn; } }));
  jest.doMock("../utils/jobLease", () => ({ runWithLease: (_name, _ttl, fn) => fn() }));
  jest.doMock("../models/RecurringExpense", () => ({ RecurringExpenseModel: model }));
  jest.doMock("../config/Schemas", () => ({
    ExpenseModel: { create: insert, findOne: () => ({ lean: async () => null }) },
    UserModel: { find: () => ({ select: () => ({ lean: async () => [] }) }) },
  }));
  jest.doMock("../models/Notification", () => ({ create: notify, updateOne: jest.fn() }));
  jest.doMock("../Services/push.service", () => ({ sendPush: async () => ({ success: true }) }));
  jest.doMock("../utils/expenseCache", () => ({ clearUserExpenseCache: jest.fn() }));
  jest.doMock("../Services/syncRecoveryService", () => ({ reserve, abandon, synchronizeAfterMutation: sync }));
  require("../cron/recurringJob");
  const lifecycle = require("../Services/RecurringServices/recurringLifecycleService");
  return { row, model, tick, insert, notify, sync, reserve, tokens, abandon, lifecycle };
}

const changes = [
  ["pause", (s) => s.pauseDefinition("tenant", "rent", 3)],
  ["skip", (s) => s.skipOccurrence("tenant", "rent", "2025-01-01", 3)],
  ["end", (s) => s.endDefinition("tenant", "rent", 3)],
  ["amount edit", (s) => s.editDefinition("tenant", "rent", { expenseAmount: 650 }, 3)],
];

test.each(changes)("%s wins after selection, before posting", async (_, change) => {
  const h = setup();
  let result;
  h.reserve.mockImplementationOnce(async () => {
    result = await change(h.lifecycle);
    return h.tokens;
  });
  await h.tick();
  expect(result).toMatchObject({ ok: true });
  expect(h.insert).not.toHaveBeenCalled();
  expect(h.sync).not.toHaveBeenCalled();
  expect(h.notify).not.toHaveBeenCalled();
  expect(h.abandon).toHaveBeenCalledWith({ userId: "tenant", budgetTokens: ["budget"], reportToken: "report" });
});

test.each(changes)("%s cannot report success mid-insert", async (_, change) => {
  const h = setup();
  let result;
  h.insert.mockImplementationOnce(async (doc) => {
    result = await change(h.lifecycle);
    return doc;
  });
  await h.tick();
  expect(result).toMatchObject({ ok: false, reason: "version_conflict" });
  expect(h.row.nextDueDate).toEqual(new Date("2025-02-01T00:00:00Z"));
  expect(h.row.scheduleVersion).toBe(3);
  expect(h.notify).toHaveBeenCalledTimes(1);
  expect(await h.lifecycle.pauseDefinition("tenant", "rent", 3)).toMatchObject({ ok: true });
});

test("two workers picking the same snapshot claim once and release only the losing tokens", async () => {
  const h = setup();
  const other = { budgetReservations: [{ token: "other-budget" }], reportReservation: { token: "other-report" } };
  h.reserve.mockResolvedValueOnce(h.tokens).mockResolvedValueOnce(other);
  await Promise.all([h.tick(), h.tick()]);
  expect(h.reserve).toHaveBeenCalledTimes(2);
  expect(h.insert).toHaveBeenCalledTimes(1);
  expect(h.sync).toHaveBeenCalledTimes(1);
  expect(h.notify).toHaveBeenCalledTimes(1);
  expect(h.abandon).toHaveBeenCalledTimes(1);
  expect(h.abandon).toHaveBeenCalledWith({
    userId: "tenant", budgetTokens: ["other-budget"], reportToken: "other-report",
  });
  expect(h.sync).toHaveBeenCalledWith(expect.objectContaining({
    budgetTokens: ["budget"], reportToken: "report",
  }));
});

test("a lost claim response prevents insertion and a later worker recovers the claim", async () => {
  const h = setup();
  h.row.expenseAmount = undefined;
  h.row.expenseAmountMinor = 50001;
  h.model.findOneAndUpdate.mockImplementationOnce(async () => {
    h.row.posting = true;
    throw new Error("claim response lost");
  });
  await h.tick();
  expect(h.insert).not.toHaveBeenCalled();
  expect(h.abandon).toHaveBeenCalledTimes(1);
  expect(h.row.posting).toBe(true);
  await h.tick();
  expect(h.insert).toHaveBeenCalledTimes(1);
  expect(h.insert.mock.calls[0][0]).toMatchObject({ expenseAmount: 500.01, expenseAmountMinor: 50001 });
  expect(h.row.posting).toBe(false);
});

test("skip started before posting cannot silently skip an already posted date", async () => {
  const h = setup();
  const write = h.model.findOneAndUpdate.getMockImplementation();
  h.model.findOneAndUpdate.mockImplementationOnce((...args) => ({
    lean: async () => {
      await h.tick();
      return write(...args).lean();
    },
  }));
  const result = await h.lifecycle.skipOccurrence("tenant", "rent", "2025-01-01", 3);
  expect(h.insert).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ ok: false, reason: "version_conflict" });
  expect(h.row.skippedDates).toEqual([]);
});

test.each([new Error("unknown write outcome"), Object.assign(new Error("unverified duplicate"), { code: 11000 })])(
  "uncertain insert keeps the same due date for retry (%s)", async (error) => {
    const h = setup();
    h.insert.mockRejectedValueOnce(error);
    await h.tick();
    expect(h.row.nextDueDate).toEqual(new Date("2025-01-01T06:00:00Z"));
    expect(h.sync).not.toHaveBeenCalled();
    expect(h.abandon).not.toHaveBeenCalled();
    expect(await h.lifecycle.endDefinition("tenant", "rent", 3)).toMatchObject({ reason: "version_conflict" });
    await h.tick();
    expect(h.insert.mock.calls[1][0].id).toBe(h.insert.mock.calls[0][0].id);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(await h.lifecycle.endDefinition("tenant", "rent", 3)).toMatchObject({ ok: true });
  }
);
