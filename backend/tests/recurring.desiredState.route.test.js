"use strict";

const jwt = require("jsonwebtoken");
const request = require("supertest");

const SCHEMAS_PATH = "../config/Schemas";
const RECURRING_MODEL_PATH = "../models/RecurringExpense";
const EXPENSE_CACHE_PATH = "../utils/expenseCache";
const APP_PATH = "../app";

const TEST_JWT_SECRET = "recurring-desired-state-route-test-secret";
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
  return jwt.sign({ email: "recurring-route-test@example.test", _id: userId }, TEST_JWT_SECRET);
}

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0aa";
const OTHER_USER_ID = "64f1a2b3c4d5e6f7a8b9c0bb";
const EXPENSE_ID = "64f1a2b3c4d5e6f7a8b9c0cc";
const OTHER_EXPENSE_ID = "64f1a2b3c4d5e6f7a8b9c0dd";

function makeRecurringExpenseModel() {
  const store = new Map();
  const perKeyChain = new Map();
  let idCounter = 0;

  let gate = null;
  let callCount = 0;

  function key(userId, expenseId) {
    return `${userId}:${String(expenseId)}`;
  }

  async function findOneAndUpdate(filter, update, options) {
    const k = key(filter.userId, filter.expenseId);
    const upsert = !!(options && options.upsert);

    if (gate) {
      callCount += 1;
      if (callCount >= gate.releaseAtCount) gate.resolve();
      await gate.promise;
    }

    const previous = perKeyChain.get(k) || Promise.resolve();
    let release;
    const ownTurn = new Promise((resolve) => {
      release = resolve;
    });
    perKeyChain.set(k, previous.then(() => ownTurn));
    const existedBeforeThisTurn = store.has(k);
    await previous;

    try {
      if (store.has(k)) {
        if (!existedBeforeThisTurn && upsert) {
          const err = new Error(
            `E11000 duplicate key error collection: test.recurringExpenses index: userId_1_expenseId_1 dup key: { userId: "${filter.userId}", expenseId: "${filter.expenseId}" }`
          );
          err.code = 11000;
          err.name = "MongoServerError";
          throw err;
        }
        return { ...store.get(k) };
      }
      if (!upsert) return null;
      const doc = { _id: `recdef-${++idCounter}`, userId: filter.userId, expenseId: filter.expenseId, ...update.$setOnInsert };
      store.set(k, doc);
      return { ...doc };
    } finally {
      release();
    }
  }

  async function findOneAndDelete(filter) {
    const k = key(filter.userId, filter.expenseId);
    const existing = store.get(k);
    if (filter.posting && existing && existing.posting === filter.posting.$ne) return null;
    store.delete(k);
    return existing ? { ...existing } : null;
  }

  async function findOne(filter) {
    const k = key(filter.userId, filter.expenseId);
    const doc = store.get(k);
    return doc ? { ...doc } : null;
  }

  function find(filter) {
    return {
      lean: async () => {
        const ids = new Set((filter.expenseId && filter.expenseId.$in ? filter.expenseId.$in : []).map(String));
        return [...store.values()].filter(
          (doc) => String(doc.userId) === String(filter.userId) && ids.has(String(doc.expenseId))
        );
      },
    };
  }

  return {
    findOneAndUpdate,
    findOneAndDelete,
    findOne,
    find,
    __store: store,
    __armConcurrentUpsertGate: (releaseAtCount) => {
      let resolve;
      const promise = new Promise((res) => {
        resolve = res;
      });
      gate = { promise, resolve, releaseAtCount };
    },
  };
}

function makeExpenseModel(seedDocs) {
  const store = new Map();
  for (const doc of seedDocs) store.set(String(doc._id), { ...doc });

  let mirrorUpdateShouldThrow = false;

  return {
    __store: store,
    __setMirrorUpdateShouldThrow: (value) => {
      mirrorUpdateShouldThrow = value;
    },
    findOne: async (query) => {
      const doc = store.get(String(query._id));
      if (!doc || String(doc.userId) !== String(query.userId)) return null;
      return { ...doc };
    },
    updateOne: async (query, update) => {
      if (mirrorUpdateShouldThrow) {
        const err = new Error("simulated mirror-write crash");
        throw err;
      }
      const doc = store.get(String(query._id));
      if (!doc || String(doc.userId) !== String(query.userId)) {
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      }
      Object.assign(doc, update.$set);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
  };
}

function loadApp(seedExpenses) {
  jest.resetModules();

  const ExpenseModelMock = makeExpenseModel(seedExpenses);
  const RecurringExpenseModelMock = makeRecurringExpenseModel();

  jest.doMock(SCHEMAS_PATH, () => ({
    UserModel: { findById: jest.fn(async (id) => ({ _id: id })) },
    ExpenseModel: ExpenseModelMock,
    MlFeedbackModel: {},
    BudgetModel: {},
    IncomeModel: {},
  }));

  jest.doMock(RECURRING_MODEL_PATH, () => ({
    RecurringExpenseModel: RecurringExpenseModelMock,
  }));

  const clearUserExpenseCacheMock = jest.fn(async () => {});
  jest.doMock(EXPENSE_CACHE_PATH, () => ({
    clearUserExpenseCache: clearUserExpenseCacheMock,
    setCache: jest.fn(async () => {}),
    getCache: jest.fn(async () => null),
  }));

  const app = require(APP_PATH);
  return { app, ExpenseModelMock, RecurringExpenseModelMock, clearUserExpenseCacheMock };
}

const seedExpense = (overrides = {}) => ({
  _id: EXPENSE_ID,
  userId: USER_ID,
  expenseName: "Netflix",
  expenseCategory: "Entertainment",
  expenseAmount: 15.99,
  expenseDate: new Date("2026-01-05T00:00:00.000Z"),
  isRecurring: false,
  ...overrides,
});

const patchRecurring = (app, userId, body) =>
  request(app)
    .patch("/api/recurring")
    .set("Authorization", `Bearer ${signToken(userId)}`)
    .send(body);

describe("PATCH /api/recurring -- idempotent desired-state operation", () => {
  it.each([
    { recurringDefinitionId: "schedule", expenseDescription: "Edited" },
    { id: "a".repeat(64), expenseDescription: "Auto logged recurring expense" },
  ])("blocks both toggles on generated expenses with %j", async (source) => {
    const { app, RecurringExpenseModelMock, ExpenseModelMock } = loadApp([seedExpense({ ...source, isRecurring: true })]);
    for (const isRecurring of [true, false]) {
      const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring });
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe("RECURRING_OCCURRENCE");
    }
    expect(RecurringExpenseModelMock.__store.size).toBe(0);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(true);
  });

  it("keeps a manual schedule manageable even when the client ID resembles an old worker key", async () => {
    const { app, ExpenseModelMock, RecurringExpenseModelMock } = loadApp([seedExpense({ id: "a".repeat(64) })]);
    const mark = { expenseId: EXPENSE_ID, isRecurring: true };
    expect((await patchRecurring(app, USER_ID, mark)).status).toBe(200);
    const { annotateRecurringState } = require("../Services/RecurringServices/recurringStateService");
    const owner = await annotateRecurringState(USER_ID, ExpenseModelMock.__store.get(EXPENSE_ID));
    expect(owner.isRecurring).toBe(true);
    expect(owner).not.toHaveProperty("isRecurringOccurrence");
    expect((await patchRecurring(app, USER_ID, mark)).status).toBe(200);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
    expect((await patchRecurring(app, USER_ID, { ...mark, isRecurring: false })).status).toBe(200);
    expect(RecurringExpenseModelMock.__store.size).toBe(0);
  });

  it("1. valid mark creates exactly one definition and reports success", async () => {
    const { app, RecurringExpenseModelMock, ExpenseModelMock } = loadApp([seedExpense()]);

    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.isRecurring).toBe(true);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(true);
  });

  it("2. valid unmark deletes the definition and reports success", async () => {
    const { app, RecurringExpenseModelMock, ExpenseModelMock } = loadApp([seedExpense({ isRecurring: true })]);
    RecurringExpenseModelMock.__store.set(`${USER_ID}:${EXPENSE_ID}`, {
      _id: "recdef-seed",
      userId: USER_ID,
      expenseId: EXPENSE_ID,
      expenseName: "Netflix",
      expenseCategory: "Entertainment",
      expenseAmount: 15.99,
      lastLoggedDate: new Date("2026-01-05T00:00:00.000Z"),
      nextDueDate: new Date("2026-02-01T00:00:00.000Z"),
    });

    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.isRecurring).toBe(false);
    expect(RecurringExpenseModelMock.__store.size).toBe(0);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(false);
  });

  it("unmark during posting returns a conflict without changing the source expense", async () => {
    const { app, RecurringExpenseModelMock, ExpenseModelMock } = loadApp([seedExpense({ isRecurring: true })]);
    const key = `${USER_ID}:${EXPENSE_ID}`;
    RecurringExpenseModelMock.__store.set(key, { userId: USER_ID, expenseId: EXPENSE_ID, posting: true });
    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });
    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(RecurringExpenseModelMock.__store.has(key)).toBe(true);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(true);
  });

  it("3. repeated mark is a successful idempotent replay -- no error, no duplicate definition", async () => {
    const { app, RecurringExpenseModelMock } = loadApp([seedExpense()]);

    const first = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });
    const second = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.success).toBe(true);
    expect(second.body.isRecurring).toBe(true);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
  });

  it("4. repeated unmark is a successful idempotent replay -- absent definition is a safe no-op", async () => {
    const { app, RecurringExpenseModelMock } = loadApp([seedExpense()]);

    const first = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });
    const second = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.success).toBe(true);
    expect(second.body.isRecurring).toBe(false);
    expect(RecurringExpenseModelMock.__store.size).toBe(0);
  });

  it("5. mark replay repairs a stale Expense.isRecurring=false left over from a prior crash", async () => {
    const { app, RecurringExpenseModelMock, ExpenseModelMock } = loadApp([seedExpense({ isRecurring: false })]);
    RecurringExpenseModelMock.__store.set(`${USER_ID}:${EXPENSE_ID}`, {
      _id: "recdef-precrash",
      userId: USER_ID,
      expenseId: EXPENSE_ID,
      expenseName: "Netflix",
      expenseCategory: "Entertainment",
      expenseAmount: 15.99,
      lastLoggedDate: new Date("2026-01-05T00:00:00.000Z"),
      nextDueDate: new Date("2026-02-01T00:00:00.000Z"),
    });

    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(true);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
  });

  it("6. unmark replay repairs a stale Expense.isRecurring=true left over from a prior crash", async () => {
    const { app, ExpenseModelMock } = loadApp([seedExpense({ isRecurring: true })]);

    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(false);
  });

  it("7/8. concurrent mark calls produce exactly one definition -- a genuine E11000 race is re-read and treated as successful state", async () => {
    const { app, RecurringExpenseModelMock } = loadApp([seedExpense()]);
    RecurringExpenseModelMock.__armConcurrentUpsertGate(2);

    const [resA, resB] = await Promise.all([
      patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true }),
      patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true }),
    ]);

    expect([resA.status, resB.status]).toEqual([200, 200]);
    expect(resA.body.success).toBe(true);
    expect(resB.body.success).toBe(true);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
  });

  it("9. existing recurring definition fields are not overwritten during a mark replay", async () => {
    const { app, RecurringExpenseModelMock } = loadApp([seedExpense()]);
    const originalNextDueDate = new Date("2099-01-01T00:00:00.000Z");
    RecurringExpenseModelMock.__store.set(`${USER_ID}:${EXPENSE_ID}`, {
      _id: "recdef-preexisting",
      userId: USER_ID,
      expenseId: EXPENSE_ID,
      expenseName: "Custom Name Set By An Earlier Edit",
      expenseCategory: "Entertainment",
      expenseAmount: 999,
      lastLoggedDate: new Date("2020-01-01T00:00:00.000Z"),
      nextDueDate: originalNextDueDate,
    });

    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });

    expect(res.status).toBe(200);
    const stored = RecurringExpenseModelMock.__store.get(`${USER_ID}:${EXPENSE_ID}`);
    expect(stored.expenseName).toBe("Custom Name Set By An Earlier Edit");
    expect(stored.expenseAmount).toBe(999);
    expect(stored.nextDueDate).toEqual(originalNextDueDate);
  });

  it("10. malformed ObjectId returns 400 with no database mutation", async () => {
    const { app, RecurringExpenseModelMock, ExpenseModelMock } = loadApp([seedExpense()]);

    const res = await patchRecurring(app, USER_ID, { expenseId: "not-a-valid-object-id", isRecurring: true });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(RecurringExpenseModelMock.__store.size).toBe(0);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(false);
  });

  it("11. missing expenseId returns 400", async () => {
    const { app } = loadApp([seedExpense()]);
    const res = await patchRecurring(app, USER_ID, { isRecurring: true });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it("12. missing/non-boolean isRecurring returns 400", async () => {
    const { app } = loadApp([seedExpense()]);

    const missing = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID });
    expect(missing.status).toBe(400);

    const nonBoolean = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: "true" });
    expect(nonBoolean.status).toBe(400);
  });

  it("13. a foreign-owned expense and a nonexistent expense id both return the identical non-disclosing 404", async () => {
    const { app } = loadApp([seedExpense()]);

    const foreign = await patchRecurring(app, OTHER_USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });
    const nonexistent = await patchRecurring(app, USER_ID, { expenseId: OTHER_EXPENSE_ID, isRecurring: true });

    expect(foreign.status).toBe(404);
    expect(nonexistent.status).toBe(404);
    expect(foreign.body).toEqual(nonexistent.body);
  });

  it("14. authoritative mutation success followed by a mirror-write failure remains safely retryable and eventually repairs", async () => {
    const { app, ExpenseModelMock, RecurringExpenseModelMock } = loadApp([seedExpense()]);
    ExpenseModelMock.__setMirrorUpdateShouldThrow(true);

    const failed = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });
    expect(failed.status).toBe(500);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(false);

    ExpenseModelMock.__setMirrorUpdateShouldThrow(false);
    const retried = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });
    expect(retried.status).toBe(200);
    expect(retried.body.success).toBe(true);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(true);
  });

  it("15. no raw database error object/message ever reaches the response body", async () => {
    const { app, ExpenseModelMock } = loadApp([seedExpense()]);
    ExpenseModelMock.__setMirrorUpdateShouldThrow(true);

    const res = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });

    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/simulated mirror-write crash/);
    expect(res.body).toEqual({ message: "Internal Server Error", success: false });
  });
});

describe("PATCH /api/recurring -- crash-sequence regression (confirmed defect closure)", () => {
  it("mark crash: definition commit succeeds, mirror update fails, subsequent read reports active state, retry succeeds, mirror repairs, user can then unmark, no duplicate definition is ever created", async () => {
    const { app, ExpenseModelMock, RecurringExpenseModelMock } = loadApp([seedExpense()]);
    ExpenseModelMock.__setMirrorUpdateShouldThrow(true);

    const crashed = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });
    expect(crashed.status).toBe(500);
    expect(RecurringExpenseModelMock.__store.size).toBe(1);

    const { annotateRecurringState } = require("../Services/RecurringServices/recurringStateService");
    const annotated = await annotateRecurringState(USER_ID, { _id: EXPENSE_ID });
    expect(annotated.isRecurring).toBe(true);

    ExpenseModelMock.__setMirrorUpdateShouldThrow(false);
    const retried = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: true });
    expect(retried.status).toBe(200);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(true);

    const unmarked = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });
    expect(unmarked.status).toBe(200);
    expect(RecurringExpenseModelMock.__store.size).toBe(0);

    expect(RecurringExpenseModelMock.__store.size).toBe(0);
  });

  it("unmark crash: definition deletion succeeds, mirror update fails, subsequent read reports inactive state, retry succeeds and repairs the mirror", async () => {
    const { app, ExpenseModelMock, RecurringExpenseModelMock } = loadApp([seedExpense({ isRecurring: true })]);
    RecurringExpenseModelMock.__store.set(`${USER_ID}:${EXPENSE_ID}`, {
      _id: "recdef-seed",
      userId: USER_ID,
      expenseId: EXPENSE_ID,
      expenseName: "Netflix",
      expenseCategory: "Entertainment",
      expenseAmount: 15.99,
      lastLoggedDate: new Date("2026-01-05T00:00:00.000Z"),
      nextDueDate: new Date("2026-02-01T00:00:00.000Z"),
    });
    ExpenseModelMock.__setMirrorUpdateShouldThrow(true);

    const crashed = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });
    expect(crashed.status).toBe(500);
    expect(RecurringExpenseModelMock.__store.size).toBe(0);

    const { annotateRecurringState } = require("../Services/RecurringServices/recurringStateService");
    const annotated = await annotateRecurringState(USER_ID, { _id: EXPENSE_ID });
    expect(annotated.isRecurring).toBe(false);

    ExpenseModelMock.__setMirrorUpdateShouldThrow(false);
    const retried = await patchRecurring(app, USER_ID, { expenseId: EXPENSE_ID, isRecurring: false });
    expect(retried.status).toBe(200);
    expect(ExpenseModelMock.__store.get(EXPENSE_ID).isRecurring).toBe(false);
  });
});
