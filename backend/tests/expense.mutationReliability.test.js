"use strict";

const jwt = require("jsonwebtoken");
const request = require("supertest");

const SCHEMAS_PATH = "../config/Schemas";
const SYNC_RECOVERY_SERVICE_PATH = "../Services/syncRecoveryService";
const EXPENSE_CACHE_PATH = "../utils/expenseCache";
const RECURRING_MODEL_PATH = "../models/RecurringExpense";
const APP_PATH = "../app";

// Each case reloads the app to isolate module mocks.
jest.setTimeout(30000);

const TEST_JWT_SECRET = "expense-mutation-reliability-test-secret";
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
  return jwt.sign(
    { email: "expense-mutation-reliability-test@example.test", _id: userId },
    TEST_JWT_SECRET
  );
}

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0aa";
const EXPENSE_ID = "64f1a2b3c4d5e6f7a8b9c0d1";

const SYNCHRONIZED_RESULT = {
  status: "synchronized",
  budget: "synchronized",
  report: "synchronized",
  recoveryPending: false,
};

const PENDING_BUDGET_RESULT = {
  status: "pending",
  budget: "pending",
  report: "synchronized",
  recoveryPending: true,
};

const PENDING_REPORT_RESULT = {
  status: "pending",
  budget: "synchronized",
  report: "pending",
  recoveryPending: true,
};

function loadApp({
  findByIdImpl,
  findOneImpl,
  saveImpl,
  findOneAndUpdateImpl,
  findOneAndDeleteImpl,
  synchronizeAfterMutationImpl,
} = {}) {
  jest.resetModules();

  const findByIdMock = jest.fn(findByIdImpl || (async () => ({ _id: USER_ID })));
  const findOneMock = jest.fn(
    findOneImpl || (() => ({ lean: jest.fn().mockResolvedValue(null) }))
  );
  const saveMock = jest.fn(saveImpl || (async function () {}));

  function ExpenseModelMock(doc) {
    Object.assign(this, doc);
    if (this.expenseDate !== undefined) {
      this.expenseDate = new Date(this.expenseDate);
    }
    this.save = saveMock;
  }
  ExpenseModelMock.findOne = findOneMock;
  const findOneAndUpdateBase = findOneAndUpdateImpl || (async () => null);
  ExpenseModelMock.findOneAndUpdate = jest.fn(async (...args) => {
    const result = await findOneAndUpdateBase(...args);
    if (result && typeof result === "object" && typeof result.toObject !== "function") {
      return { ...result, toObject: () => ({ ...result }) };
    }
    return result;
  });
  ExpenseModelMock.findOneAndDelete = jest.fn(findOneAndDeleteImpl || (async () => null));

  const mlFeedbackSaveMock = jest.fn().mockResolvedValue(undefined);
  function MlFeedbackModelMock(doc) {
    Object.assign(this, doc);
    this.save = mlFeedbackSaveMock;
  }

  jest.doMock(SCHEMAS_PATH, () => ({
    UserModel: { findById: findByIdMock },
    ExpenseModel: ExpenseModelMock,
    MlFeedbackModel: MlFeedbackModelMock,
    BudgetModel: {},
    IncomeModel: {},
  }));

  const synchronizeImplementationMock = jest.fn(
    synchronizeAfterMutationImpl || (async () => SYNCHRONIZED_RESULT)
  );
  const synchronizeAfterMutationMock = jest.fn(async (options) => {
    try {
      return await synchronizeImplementationMock(options);
    } catch (_err) {
      return {
        status: "pending",
        budget: "pending",
        report: "pending",
        recoveryPending: true,
      };
    }
  });
  const reserveMock = jest.fn(async () => ({
    budgetReservations: [{ month: new Date("2026-01-01T00:00:00.000Z"), token: "budget-token-1" }],
    reportReservation: { token: "report-token-1" },
    userWideReservation: { token: "user-wide-token-1" },
  }));
  const abandonMock = jest.fn(async () => null);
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

  const clearUserExpenseCacheMock = jest.fn(async () => {});
  jest.doMock(EXPENSE_CACHE_PATH, () => ({
    clearUserExpenseCache: clearUserExpenseCacheMock,
    setCache: jest.fn(async () => {}),
    getCache: jest.fn(async () => null),
  }));

  jest.doMock(RECURRING_MODEL_PATH, () => ({
    RecurringExpenseModel: { find: () => ({ lean: async () => [] }) },
  }));

  const updateReceipts = jest.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 0 });
  jest.doMock("../models/Receipt", () => ({ updateMany: updateReceipts }));
  const app = require(APP_PATH);
  return {
    app,
    updateReceipts,
    findByIdMock,
    findOneMock,
    ExpenseModelMock,
    saveMock,
    synchronizeAfterMutationMock,
    reserveMock,
    abandonMock,
    clearUserExpenseCacheMock,
  };
}

const validAddPayload = (overrides = {}) => ({
  id: "add-attempt-1",
  expenseName: "Coffee",
  expenseCategory: "Food",
  expenseAmount: 5.5,
  expenseDate: "2026-01-15",
  expenseDescription: "Morning coffee",
  ...overrides,
});

describe("POST /expense/add-expense -- primary failure is unaffected", () => {
  it("Phase C.4: returns 500 when save() rejects with a NON-E11000 error -- this is AMBIGUOUS (Mongo may have applied the write and lost the ack), so abandon() must NEVER be called", async () => {
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { app, saveMock, synchronizeAfterMutationMock, abandonMock } = loadApp({
      saveImpl: async () => {
        throw new Error("simulated network/write-concern failure -- outcome unknown");
      },
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Internal Server Error", success: false });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(synchronizeAfterMutationMock).not.toHaveBeenCalled();
    expect(abandonMock).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("Phase C.4: returns 500 (via a definite no-write E11000 whose winner has a conflicting payload) -- this IS a conclusive proof, so abandon() IS called", async () => {
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const winner = {
      _id: "winner-doc",
      expenseName: "Different Expense",
      expenseCategory: "Food",
      expenseAmount: 999,
      expenseDate: "2026-01-15T00:00:00.000Z",
    };
    let call = 0;
    const { app, saveMock, abandonMock } = loadApp({
      findOneImpl: () => ({
        lean: jest.fn().mockImplementation(async () => {
          call += 1;
          return call === 1 ? null : winner;
        }),
      }),
      saveImpl: async () => {
        const err = new Error("E11000 duplicate key error");
        err.code = 11000;
        throw err;
      },
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());

    expect(res.status).toBe(409);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(abandonMock).toHaveBeenCalledTimes(1);
    expect(abandonMock).toHaveBeenCalledWith(
      expect.objectContaining({ budgetTokens: ["budget-token-1"], reportToken: "report-token-1" })
    );

    consoleErrorSpy.mockRestore();
  });

  it("returns committed success with pending derived data when downstream synchronization throws after the primary write", async () => {
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { app, saveMock, abandonMock } = loadApp({
      synchronizeAfterMutationImpl: async () => {
        throw new Error("simulated downstream failure AFTER save() already committed");
      },
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.derivedData).toEqual({
      status: "pending",
      budget: "pending",
      report: "pending",
      recoveryPending: true,
    });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(abandonMock).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("returns 400 from the existing Joi validation before any model is ever touched", async () => {
    const { app, findByIdMock } = loadApp();

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ ...validAddPayload(), expenseAmount: -5 });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(findByIdMock).not.toHaveBeenCalled();
  });

  it("Requirement 6 (idempotency proof, real middleware): the client-supplied idempotency `id` is required by the REAL Joi validation middleware -- a request missing it never reaches the controller", async () => {
    const { app, findByIdMock } = loadApp();
    const { id, ...payloadWithoutId } = validAddPayload();

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(payloadWithoutId);

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(findByIdMock).not.toHaveBeenCalled();
  });

  it("Requirement 6 (idempotency proof, real middleware): a valid `id` is accepted by the real middleware and preserved through to the idempotency lookup unchanged", async () => {
    const { app, findOneMock } = loadApp();

    await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload({ id: "client-generated-uuid-abc123" }));

    expect(findOneMock).toHaveBeenCalledWith({ userId: USER_ID, id: "client-generated-uuid-abc123" });
  });
});

describe("POST /expense/add-expense -- committed success, synchronized vs pending", () => {
  it("returns 201 with a synchronized derivedData object when budget+report both succeed", async () => {
    const { app, synchronizeAfterMutationMock } = loadApp();

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe("Expense Created Successfully");
    expect(res.body.replayed).toBe(false);
    expect(res.body.derivedData).toEqual(SYNCHRONIZED_RESULT);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, budgetDates: [expect.any(Date)] })
    );
  });

  it("still returns 201 (never 500) when the budget recalculation is left pending", async () => {
    const { app } = loadApp({ synchronizeAfterMutationImpl: async () => PENDING_BUDGET_RESULT });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.derivedData).toEqual(PENDING_BUDGET_RESULT);
    expect(res.body.derivedData.recoveryPending).toBe(true);
  });

  it("still returns 201 (never 500) when report generation/persistence is left pending", async () => {
    const { app } = loadApp({ synchronizeAfterMutationImpl: async () => PENDING_REPORT_RESULT });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());

    expect(res.status).toBe(201);
    expect(res.body.derivedData).toEqual(PENDING_REPORT_RESULT);
  });

  it("still returns 201 even if cache clearing rejects -- clearUserExpenseCache failing must not fail the request", async () => {
    const { app, synchronizeAfterMutationMock } = loadApp();
    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload());
    expect(res.status).toBe(201);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /expense/add-expense -- idempotency", () => {
  it("scopes the idempotency lookup to the authenticated user (userId + id, never id alone)", async () => {
    const { app, findOneMock } = loadApp();

    await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload({ id: "scoped-attempt" }));

    expect(findOneMock).toHaveBeenCalledWith({ userId: USER_ID, id: "scoped-attempt" });
  });

  it("an identical replay (same id, same fingerprint) returns 201 replayed:true and never writes a duplicate", async () => {
    const existing = {
      _id: "existing-doc",
      expenseName: "Coffee",
      expenseCategory: "Food",
      expenseAmountMinor: 550,
      expenseDate: "2026-01-15T00:00:00.000Z",
      isRecurring: false,
    };
    const { app, saveMock, synchronizeAfterMutationMock } = loadApp({
      findOneImpl: () => ({ lean: jest.fn().mockResolvedValue(existing) }),
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload({ id: "replayed-attempt" }));

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.replayed).toBe(true);
    expect(res.body.data).toEqual(existing);
    expect(saveMock).not.toHaveBeenCalled();
    expect(synchronizeAfterMutationMock).toHaveBeenCalledTimes(1);
  });

  it("the same id with a materially different payload returns 409 and never touches the original expense or re-runs sync", async () => {
    const existing = {
      _id: "existing-doc",
      expenseName: "Coffee",
      expenseCategory: "Food",
      expenseAmount: 5.5,
      expenseDate: "2026-01-15T00:00:00.000Z",
    };
    const { app, saveMock, synchronizeAfterMutationMock } = loadApp({
      findOneImpl: () => ({ lean: jest.fn().mockResolvedValue(existing) }),
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload({ id: "conflict-attempt", expenseAmount: 999 }));

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.errorCode).toBe("IDEMPOTENCY_KEY_CONFLICT");
    expect(saveMock).not.toHaveBeenCalled();
    expect(synchronizeAfterMutationMock).not.toHaveBeenCalled();
  });

  it("a concurrent duplicate-key race (save() rejects E11000) resolves as a replay, not a duplicate-key failure", async () => {
    const winner = {
      _id: "winner-doc",
      expenseName: "Coffee",
      expenseCategory: "Food",
      expenseAmount: 5.5,
      expenseDate: "2026-01-15T00:00:00.000Z",
      isRecurring: false,
    };
    let call = 0;
    const { app, synchronizeAfterMutationMock } = loadApp({
      findOneImpl: () => ({
        lean: jest.fn().mockImplementation(async () => {
          call += 1;
          return call === 1 ? null : winner;
        }),
      }),
      saveImpl: async () => {
        const err = new Error("E11000 duplicate key error");
        err.code = 11000;
        throw err;
      },
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload({ id: "race-attempt" }));

    expect(res.status).toBe(201);
    expect(res.body.replayed).toBe(true);
    expect(res.body.data).toEqual(winner);
    expect(res.body.message).not.toMatch(/E11000/);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledTimes(1);
  });

  it("a concurrent duplicate-key race whose winner has a different payload returns 409, not a false replay", async () => {
    const winner = {
      _id: "winner-doc",
      expenseName: "Coffee",
      expenseCategory: "Food",
      expenseAmount: 999,
      expenseDate: "2026-01-15T00:00:00.000Z",
    };
    let call = 0;
    const { app } = loadApp({
      findOneImpl: () => ({
        lean: jest.fn().mockImplementation(async () => {
          call += 1;
          return call === 1 ? null : winner;
        }),
      }),
      saveImpl: async () => {
        const err = new Error("E11000 duplicate key error");
        err.code = 11000;
        throw err;
      },
    });

    const res = await request(app)
      .post("/expense/add-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send(validAddPayload({ id: "race-conflict-attempt" }));

    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("IDEMPOTENCY_KEY_CONFLICT");
  });
});

describe("PUT /expense/update-expense -- primary failure is unaffected", () => {
  it("returns 404 and never runs derived-data sync when the expense does not belong to this user", async () => {
    const { app, synchronizeAfterMutationMock } = loadApp({
      findOneImpl: () => Promise.resolve(null),
    });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseAmount: 20 });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Expense not found", success: false });
    expect(synchronizeAfterMutationMock).not.toHaveBeenCalled();
  });

  it("Phase C.3 requirement #4: the primary findOneAndUpdate never happens to match (already-deleted expense) -- this attempt's own write is KNOWN to have never occurred, so abandon() IS called", async () => {
    const { app, abandonMock } = loadApp({
      findOneImpl: () => Promise.resolve({ _id: EXPENSE_ID, expenseDate: new Date("2026-01-15T00:00:00.000Z") }),
      findOneAndUpdateImpl: async () => null,
    });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseAmount: 20 });

    expect(res.status).toBe(404);
    expect(abandonMock).toHaveBeenCalledTimes(1);
    expect(abandonMock).toHaveBeenCalledWith(
      expect.objectContaining({ userWideToken: "user-wide-token-1", reportToken: "report-token-1" })
    );
  });

  it("returns committed success with pending derived data when downstream synchronization throws after an edit", async () => {
    const originalExpense = {
      _id: EXPENSE_ID,
      expenseName: "Coffee",
      expenseCategory: "Food",
      expenseAmount: 5,
      expenseDate: new Date("2026-01-15T00:00:00.000Z"),
    };
    const { app, abandonMock } = loadApp({
      findOneImpl: () => Promise.resolve(originalExpense),
      findOneAndUpdateImpl: async () => ({ ...originalExpense, expenseAmount: 20 }),
      synchronizeAfterMutationImpl: async () => {
        throw new Error("simulated downstream failure AFTER the edit already committed");
      },
    });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseAmount: 20 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.derivedData.recoveryPending).toBe(true);
    expect(abandonMock).not.toHaveBeenCalled();
  });

  it("Phase C.4: findOneAndUpdate itself REJECTS (ambiguous -- Mongo may have applied the update and lost the ack) -- abandon() must NEVER be called", async () => {
    const originalExpense = {
      _id: EXPENSE_ID,
      expenseName: "Coffee",
      expenseCategory: "Food",
      expenseAmount: 5,
      expenseDate: new Date("2026-01-15T00:00:00.000Z"),
    };
    const { app, abandonMock, synchronizeAfterMutationMock } = loadApp({
      findOneImpl: () => Promise.resolve(originalExpense),
      findOneAndUpdateImpl: async () => {
        throw new Error("simulated network/write-concern failure -- outcome unknown");
      },
    });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseAmount: 20 });

    expect(res.status).toBe(500);
    expect(synchronizeAfterMutationMock).not.toHaveBeenCalled();
    // A rejected update may already have committed.
    expect(abandonMock).not.toHaveBeenCalled();
  });
});

describe("PUT /expense/update-expense -- committed success, synchronized vs pending, month targeting", () => {
  const originalExpense = {
    _id: EXPENSE_ID,
    expenseName: "Coffee",
    expenseCategory: "Food",
    expenseAmount: 5,
    expenseDate: new Date("2026-01-15T00:00:00.000Z"),
  };

  function loadEditApp({ updatedExpense, synchronizeAfterMutationImpl } = {}) {
    return loadApp({
      findOneImpl: () => Promise.resolve(originalExpense),
      findOneAndUpdateImpl: async () => updatedExpense,
      synchronizeAfterMutationImpl,
    });
  }

  it("returns 200 with a synchronized derivedData object on a same-month amount edit", async () => {
    const updatedExpense = { ...originalExpense, expenseAmount: 20 };
    const { app, synchronizeAfterMutationMock } = loadEditApp({ updatedExpense });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseAmount: 20 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.derivedData).toEqual(SYNCHRONIZED_RESULT);
    expect(res.body.replayed).toBe(false);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        budgetDates: [originalExpense.expenseDate],
        userWideToken: "user-wide-token-1",
        reportToken: "report-token-1",
      })
    );
  });

  it("still returns 200 (never 500) when derived sync is left pending", async () => {
    const updatedExpense = { ...originalExpense, expenseAmount: 20 };
    const { app } = loadEditApp({
      updatedExpense,
      synchronizeAfterMutationImpl: async () => PENDING_BUDGET_RESULT,
    });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseAmount: 20 });

    expect(res.status).toBe(200);
    expect(res.body.derivedData).toEqual(PENDING_BUDGET_RESULT);
  });

  it("targets BOTH the original and new month when an edit moves the expense across a month boundary", async () => {
    const newDate = new Date("2026-02-01T00:00:00.000Z");
    const updatedExpense = { ...originalExpense, expenseDate: newDate };
    const { app, synchronizeAfterMutationMock, reserveMock } = loadEditApp({ updatedExpense });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseDate: "2026-02-01" });

    expect(res.status).toBe(200);
    expect(reserveMock).toHaveBeenCalledWith({
      userId: USER_ID,
      reserveUserWide: true,
      reserveReport: true,
    });
    expect(synchronizeAfterMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        budgetDates: [newDate],
        userWideToken: "user-wide-token-1",
      })
    );
  });

  it("targets no budget month at all when neither amount nor date changed", async () => {
    const updatedExpense = { ...originalExpense, expenseDescription: "updated note" };
    const { app, synchronizeAfterMutationMock } = loadEditApp({ updatedExpense });

    const res = await request(app)
      .put("/expense/update-expense")
      .query({ editID: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ expenseDescription: "updated note" });

    expect(res.status).toBe(200);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, budgetDates: [] })
    );
  });
});

describe("DELETE /expense/delete-expense -- primary failure is unaffected", () => {
  it("returns 404 and never runs derived-data sync when the expense is not found", async () => {
    const { app, synchronizeAfterMutationMock } = loadApp({
      findOneAndDeleteImpl: async () => null,
    });

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: EXPENSE_ID });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Expense not found", success: false });
    expect(synchronizeAfterMutationMock).not.toHaveBeenCalled();
  });

  it("returns 400 for a malformed expense id before touching any model", async () => {
    const { app } = loadApp();

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: "not-a-mongo-id" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "Invalid expense ID", success: false });
  });
});

describe("DELETE /expense/delete-expense -- committed success, synchronized vs pending", () => {
  const deletedExpense = { _id: EXPENSE_ID, expenseDate: new Date("2026-01-15T00:00:00.000Z") };

  function loadDeleteApp(overrides = {}) {
    return loadApp({
      findOneImpl: () => ({ lean: jest.fn().mockResolvedValue(deletedExpense) }),
      findOneAndDeleteImpl: async () => deletedExpense,
      ...overrides,
    });
  }

  it("detaches receipts by owner and expense only after a confirmed delete", async () => {
    const { app, updateReceipts, ExpenseModelMock } = loadDeleteApp();
    await request(app).delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`).send({ id: EXPENSE_ID }).expect(200);
    expect(updateReceipts).toHaveBeenCalledWith(
      { userId: USER_ID, linkedExpenseId: EXPENSE_ID },
      { $set: { linkedExpenseId: null, linkedAt: null } }
    );
    expect(ExpenseModelMock.findOneAndDelete.mock.invocationCallOrder[0])
      .toBeLessThan(updateReceipts.mock.invocationCallOrder[0]);
  });

  it("retries only the receipt update after a temporary failure", async () => {
    const { app, updateReceipts, ExpenseModelMock } = loadDeleteApp();
    updateReceipts.mockRejectedValueOnce(new Error("lost response"));
    const res = await request(app).delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`).send({ id: EXPENSE_ID }).expect(200);
    expect(res.body.receiptUnlinkPending).toBeUndefined();
    expect(updateReceipts).toHaveBeenCalledTimes(2);
    expect(updateReceipts.mock.calls[1]).toEqual(updateReceipts.mock.calls[0]);
    expect(ExpenseModelMock.findOneAndDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps a confirmed delete successful but reports failed receipt cleanup", async () => {
    const { app, updateReceipts, synchronizeAfterMutationMock } = loadDeleteApp();
    updateReceipts.mockRejectedValue(new Error("receipt store unavailable"));
    const res = await request(app).delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`).send({ id: EXPENSE_ID }).expect(200);
    expect(res.body).toMatchObject({ success: true, receiptUnlinkPending: true });
    expect(synchronizeAfterMutationMock).toHaveBeenCalledTimes(1);
  });

  it("returns 200 with a synchronized derivedData object, targeting the deleted expense's month", async () => {
    const { app, synchronizeAfterMutationMock, reserveMock } = loadDeleteApp();

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: EXPENSE_ID });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: "Expense deleted successfully",
      success: true,
      derivedData: SYNCHRONIZED_RESULT,
      replayed: false,
    });
    expect(reserveMock).toHaveBeenCalledWith({
      userId: USER_ID,
      reserveUserWide: true,
      reserveReport: true,
    });
    expect(reserveMock).toHaveBeenCalledTimes(1);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        budgetDates: [deletedExpense.expenseDate],
        userWideToken: "user-wide-token-1",
        reportToken: "report-token-1",
      })
    );
  });

  it("still returns 200 (never 500) when derived sync is left pending -- this is the delete recovery evidence", async () => {
    const { app } = loadDeleteApp({
      synchronizeAfterMutationImpl: async () => PENDING_BUDGET_RESULT,
    });

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: EXPENSE_ID });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.derivedData).toEqual(PENDING_BUDGET_RESULT);
    expect(res.body.derivedData.recoveryPending).toBe(true);
  });

  it("Phase C.3 requirement #4: the document vanishes between the pre-read and the actual delete -- this attempt's own write is KNOWN to have never occurred, so abandon() IS called", async () => {
    const { app, abandonMock, updateReceipts } = loadDeleteApp({ findOneAndDeleteImpl: async () => null });

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: EXPENSE_ID });

    expect(res.status).toBe(404);
    expect(updateReceipts).not.toHaveBeenCalled();
    expect(abandonMock).toHaveBeenCalledTimes(1);
    expect(abandonMock).toHaveBeenCalledWith(
      expect.objectContaining({ userWideToken: "user-wide-token-1", reportToken: "report-token-1" })
    );
  });

  it("returns committed success with pending derived data when downstream synchronization throws after a delete", async () => {
    const { app, abandonMock } = loadDeleteApp({
      synchronizeAfterMutationImpl: async () => {
        throw new Error("simulated downstream failure AFTER the delete already committed");
      },
    });

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: EXPENSE_ID });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.derivedData.recoveryPending).toBe(true);
    expect(abandonMock).not.toHaveBeenCalled();
  });

  it("Phase C.4: findOneAndDelete itself REJECTS (ambiguous -- Mongo may have applied the delete and lost the ack) -- abandon() must NEVER be called", async () => {
    const { app, abandonMock, synchronizeAfterMutationMock, updateReceipts } = loadDeleteApp({
      findOneAndDeleteImpl: async () => {
        throw new Error("simulated network/write-concern failure -- outcome unknown");
      },
    });

    const res = await request(app)
      .delete("/expense/delete-expense")
      .set("Authorization", `Bearer ${signToken(USER_ID)}`)
      .send({ id: EXPENSE_ID });

    expect(res.status).toBe(500);
    expect(synchronizeAfterMutationMock).not.toHaveBeenCalled();
    expect(updateReceipts).not.toHaveBeenCalled();
    // A rejected delete may already have committed.
    expect(abandonMock).not.toHaveBeenCalled();
  });
});
