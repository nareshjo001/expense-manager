"use strict";

const jwt = require("jsonwebtoken");
const request = require("supertest");

const SCHEMAS_PATH = "../config/Schemas";
const SYNC_RECOVERY_SERVICE_PATH = "../Services/syncRecoveryService";
const EXPENSE_CACHE_PATH = "../utils/expenseCache";
const RECURRING_MODEL_PATH = "../models/RecurringExpense";
const APP_PATH = "../app";

const TEST_JWT_SECRET = "expense-cross-month-race-test-secret";
let originalJwtSecret;

beforeAll(() => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
});

afterAll(() => {
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

afterEach(() => {
  jest.resetModules();
  jest.restoreAllMocks();
});

function signToken(userId) {
  return jwt.sign({ email: "cross-month-race-test@example.test", _id: userId }, TEST_JWT_SECRET);
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0aa";
const EXPENSE_ID = "64f1a2b3c4d5e6f7a8b9c0d1";

const JAN = "2026-01-15";
const FEB = "2026-02-10";
const MAR = "2026-03-05";

function makeExpenseModel(seedDocs) {
  const store = new Map();
  for (const doc of seedDocs) {
    store.set(String(doc._id), { ...doc, expenseDate: new Date(doc.expenseDate) });
  }

  let deleteGate = null;
  let onDeletePaused = null;
  let updateGateIndex = null;
  let updateGatePromise = null;
  let onUpdatePaused = null;
  let updateCallCount = 0;

  function readMatching(filter) {
    const doc = store.get(String(filter._id));
    if (!doc || String(doc.userId) !== String(filter.userId)) return null;
    return { ...doc };
  }

  return {
    _store: store,
    __armDeleteGate(promise, onPaused) {
      deleteGate = promise;
      onDeletePaused = onPaused;
    },
    __armUpdateGate(callIndex, promise, onPaused) {
      updateGateIndex = callIndex;
      updateGatePromise = promise;
      onUpdatePaused = onPaused;
    },
    findOne: (filter) => {
      return {
        lean: async () => readMatching(filter),
        then: (resolve, reject) => {
          try {
            resolve(readMatching(filter));
          } catch (e) {
            reject(e);
          }
        },
      };
    },
    findOneAndDelete: async (filter) => {
      if (deleteGate) {
        if (onDeletePaused) onDeletePaused();
        await deleteGate;
      }
      const key = String(filter._id);
      const doc = store.get(key);
      if (!doc || String(doc.userId) !== String(filter.userId)) return null;
      store.delete(key);
      return { ...doc };
    },
    findOneAndUpdate: async (filter, update, options = {}) => {
      const myIndex = updateCallCount;
      updateCallCount += 1;
      if (updateGateIndex === myIndex) {
        if (onUpdatePaused) onUpdatePaused();
        await updateGatePromise;
      }
      const key = String(filter._id);
      const doc = store.get(key);
      if (!doc || String(doc.userId) !== String(filter.userId)) return null;
      const prior = { ...doc };
      const updated = { ...doc, ...update.$set };
      if (updated.expenseDate !== undefined) {
        updated.expenseDate = new Date(updated.expenseDate);
      }
      store.set(key, updated);
      const base = options.new === false ? prior : updated;
      return { ...base, toObject: () => ({ ...base }) };
    },
  };
}

function loadApp({ seedDocs } = {}) {
  jest.resetModules();

  const findByIdMock = jest.fn(async (id) => ({ _id: id }));
  const ExpenseModelMock = makeExpenseModel(seedDocs);

  jest.doMock(SCHEMAS_PATH, () => ({
    UserModel: { findById: findByIdMock },
    ExpenseModel: ExpenseModelMock,
    MlFeedbackModel: function () {
      this.save = jest.fn().mockResolvedValue(undefined);
    },
    BudgetModel: {},
    IncomeModel: {},
  }));

  let reserveCallCounter = 0;
  const reserveMock = jest.fn(async ({ reserveUserWide, reserveReport } = {}) => {
    reserveCallCounter += 1;
    const call = reserveCallCounter;
    const userWideReservation = reserveUserWide ? { token: `userwide-tok-${call}` } : null;
    const reportReservation = reserveReport ? { token: `report-tok-${call}` } : null;
    return { budgetReservations: [], reportReservation, userWideReservation };
  });
  const abandonMock = jest.fn(async () => null);

  const syncControl = { throwOnCallIndex: null, callCount: 0 };
  const synchronizeAfterMutationMock = jest.fn(async () => {
    const myIndex = syncControl.callCount;
    syncControl.callCount += 1;
    if (syncControl.throwOnCallIndex === myIndex) {
      throw new Error("simulated crash: process died before confirm() completed");
    }
    return { status: "synchronized", budget: "synchronized", report: "synchronized", recoveryPending: false };
  });

  jest.doMock(SYNC_RECOVERY_SERVICE_PATH, () => ({
    synchronizeAfterMutation: synchronizeAfterMutationMock,
    reserve: reserveMock,
    abandon: abandonMock,
    confirm: jest.fn(),
    repairIfPending: jest.fn(async () => ({ attempted: false, stillPending: false })),
    markPending: jest.fn(),
    getPendingSync: jest.fn(),
    clearIfRevisionMatches: jest.fn(),
  }));

  jest.doMock(EXPENSE_CACHE_PATH, () => ({
    clearUserExpenseCache: jest.fn(async () => {}),
    setCache: jest.fn(async () => {}),
    getCache: jest.fn(async () => null),
  }));

  jest.doMock(RECURRING_MODEL_PATH, () => ({
    RecurringExpenseModel: { find: () => ({ lean: async () => [] }) },
  }));

  jest.doMock("../models/Receipt", () => ({
    updateMany: jest.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 0 }),
  }));
  const app = require(APP_PATH);
  return { app, ExpenseModelMock, reserveMock, abandonMock, synchronizeAfterMutationMock, syncControl };
}

const authHeader = () => `Bearer ${signToken(USER_ID)}`;

describe("Phase C.3 -- DELETE race: pre-read goes stale because a concurrent edit moves the expense first", () => {
  it("targets FEBRUARY (the delete's own true result), not the stale January pre-read, using only the single broad reservation taken before the write", async () => {
    const { app, ExpenseModelMock, reserveMock, synchronizeAfterMutationMock } = loadApp({
      seedDocs: [{ _id: EXPENSE_ID, userId: USER_ID, expenseDate: JAN, expenseName: "Rent", expenseCategory: "Housing", expenseAmount: 500 }],
    });

    const gate = deferred();
    const reachedGate = deferred();
    ExpenseModelMock.__armDeleteGate(gate.promise, () => reachedGate.resolve());

    const deletePromise = request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", authHeader())
      .send({ id: EXPENSE_ID })
      .then((res) => res);

    await reachedGate.promise;

    // Finish the edit while the delete is paused.
    const editBRes = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", authHeader())
      .send({ expenseDate: FEB });
    expect(editBRes.status).toBe(200);
    expect(ExpenseModelMock._store.get(EXPENSE_ID).expenseDate.toISOString().slice(0, 7)).toBe("2026-02");

    gate.resolve();
    const deleteRes = await deletePromise;

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.success).toBe(true);
    expect(ExpenseModelMock._store.has(EXPENSE_ID)).toBe(false);

    const deleteAReserveCall = reserveMock.mock.calls.find((call) => call[0].reserveUserWide);
    expect(deleteAReserveCall).toBeDefined();
    expect(deleteAReserveCall[0]).not.toHaveProperty("budgetDates");

    const finalSyncCall = synchronizeAfterMutationMock.mock.calls[synchronizeAfterMutationMock.mock.calls.length - 1][0];
    const syncedMonths = finalSyncCall.budgetDates.map((d) => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 7));
    expect(syncedMonths).toEqual(["2026-02"]);
    expect(finalSyncCall.userWideToken).toMatch(/^userwide-tok-/);
  });

  it("CRASH-AFTER-COMMIT variant: if synchronization fails AFTER the delete's primary write already committed, the single broad reservation is NEVER abandoned (Phase C.3 requirement #4)", async () => {
    const { app, ExpenseModelMock, reserveMock, abandonMock, syncControl } = loadApp({
      seedDocs: [{ _id: EXPENSE_ID, userId: USER_ID, expenseDate: JAN, expenseName: "Rent", expenseCategory: "Housing", expenseAmount: 500 }],
    });
    syncControl.throwOnCallIndex = 1;

    const gate = deferred();
    const reachedGate = deferred();
    ExpenseModelMock.__armDeleteGate(gate.promise, () => reachedGate.resolve());

    const deletePromise = request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", authHeader())
      .send({ id: EXPENSE_ID })
      .then((res) => res);

    await reachedGate.promise;

    const editBRes = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", authHeader())
      .send({ expenseDate: FEB });
    expect(editBRes.status).toBe(200);

    gate.resolve();
    const deleteRes = await deletePromise;

    expect(deleteRes.status).toBe(500);
    expect(ExpenseModelMock._store.has(EXPENSE_ID)).toBe(false);

    expect(abandonMock).not.toHaveBeenCalled();
  });
});

describe("Phase C.3 -- EDIT race: A's pre-read goes stale because a concurrent edit moves the expense first", () => {
  it("targets FEBRUARY and MARCH -- the true prior month and the true new month -- using only the single broad reservation taken before the write", async () => {
    const { app, ExpenseModelMock, reserveMock, synchronizeAfterMutationMock } = loadApp({
      seedDocs: [{ _id: EXPENSE_ID, userId: USER_ID, expenseDate: JAN, expenseName: "Rent", expenseCategory: "Housing", expenseAmount: 500 }],
    });

    const gate = deferred();
    const reachedGate = deferred();
    ExpenseModelMock.__armUpdateGate(0, gate.promise, () => reachedGate.resolve());

    const editAPromise = request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", authHeader())
      .send({ expenseDate: MAR })
      .then((res) => res);

    await reachedGate.promise;

    // Finish the second edit before the first resumes.
    const editBRes = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", authHeader())
      .send({ expenseDate: FEB });
    expect(editBRes.status).toBe(200);
    expect(ExpenseModelMock._store.get(EXPENSE_ID).expenseDate.toISOString().slice(0, 7)).toBe("2026-02");

    gate.resolve();
    const editARes = await editAPromise;

    expect(editARes.status).toBe(200);
    expect(ExpenseModelMock._store.get(EXPENSE_ID).expenseDate.toISOString().slice(0, 7)).toBe("2026-03");

    const editACalls = reserveMock.mock.calls.filter((call) => call[0].reserveUserWide);
    expect(editACalls.length).toBeGreaterThanOrEqual(1);
    for (const call of editACalls) {
      expect(call[0]).not.toHaveProperty("budgetDates");
    }

    const editASyncCall = synchronizeAfterMutationMock.mock.calls[synchronizeAfterMutationMock.mock.calls.length - 1][0];
    const syncedMonths = new Set(
      editASyncCall.budgetDates.map((d) => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 7))
    );
    expect(syncedMonths).toEqual(new Set(["2026-02", "2026-03"]));
    expect(editASyncCall.userWideToken).toMatch(/^userwide-tok-/);
  });

  it("CRASH-AFTER-COMMIT variant: if synchronization fails AFTER the edit's primary write already committed, the single broad reservation is NEVER abandoned (Phase C.3 requirement #4)", async () => {
    const { app, ExpenseModelMock, reserveMock, abandonMock, syncControl } = loadApp({
      seedDocs: [{ _id: EXPENSE_ID, userId: USER_ID, expenseDate: JAN, expenseName: "Rent", expenseCategory: "Housing", expenseAmount: 500 }],
    });
    syncControl.throwOnCallIndex = 1;

    const gate = deferred();
    const reachedGate = deferred();
    ExpenseModelMock.__armUpdateGate(0, gate.promise, () => reachedGate.resolve());

    const editAPromise = request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", authHeader())
      .send({ expenseDate: MAR })
      .then((res) => res);

    await reachedGate.promise;

    const editBRes = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", authHeader())
      .send({ expenseDate: FEB });
    expect(editBRes.status).toBe(200);

    gate.resolve();
    const editARes = await editAPromise;

    expect(editARes.status).toBe(500);
    expect(ExpenseModelMock._store.get(EXPENSE_ID).expenseDate.toISOString().slice(0, 7)).toBe("2026-03");

    expect(abandonMock).not.toHaveBeenCalled();
  });
});
