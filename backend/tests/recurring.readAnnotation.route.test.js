"use strict";

const jwt = require("jsonwebtoken");
const request = require("supertest");
const sift = require("sift").default;

const SCHEMAS_PATH = "../config/Schemas";
const RECURRING_MODEL_PATH = "../models/RecurringExpense";
const EXPENSE_CACHE_PATH = "../utils/expenseCache";
const APP_PATH = "../app";

const TEST_JWT_SECRET = "recurring-read-annotation-route-test-secret";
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
  return jwt.sign({ email: "recurring-read-annotation-route-test@example.test", _id: userId }, TEST_JWT_SECRET);
}

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0aa";
const EXPENSE_ID = "64f1a2b3c4d5e6f7a8b9c0cc";

function loadApp({ expenses, recurringDefinitions }) {
  jest.resetModules();

  const ExpenseModelMock = {
    find: (query) => {
      const matches = () =>
        expenses
          .filter(sift(query))
          .map((e) => ({ ...e }));

      const chain = {
        _docs: null,
        sort() {
          this._docs = (this._docs || matches()).sort((a, b) => {
            const diff = new Date(b.expenseDate) - new Date(a.expenseDate);
            return diff !== 0 ? diff : String(b._id).localeCompare(String(a._id));
          });
          return this;
        },
        limit(n) {
          this._docs = (this._docs || matches()).slice(0, n);
          return this;
        },
        lean: async function () {
          return this._docs || matches();
        },
      };
      return chain;
    },
    findOne: async (query) => {
      const doc = expenses.find(
        (e) => String(e._id) === String(query._id) && String(e.userId) === String(query.userId)
      );
      if (!doc) return null;
      return { ...doc, toObject: () => ({ ...doc }) };
    },
  };

  const RecurringExpenseModelMock = {
    distinct: async (field, filter) => recurringDefinitions.filter(sift(filter)).map((d) => d[field]),
    find: (filter) => ({
      lean: async () => {
        const ids = new Set((filter.expenseId.$in || []).map(String));
        return recurringDefinitions.filter(
          (d) => String(d.userId) === String(filter.userId) && ids.has(String(d.expenseId))
        );
      },
    }),
  };

  jest.doMock(SCHEMAS_PATH, () => ({
    UserModel: { findById: jest.fn(async (id) => ({ _id: id })) },
    ExpenseModel: ExpenseModelMock,
    MlFeedbackModel: {},
    BudgetModel: {},
    IncomeModel: {},
  }));

  jest.doMock(RECURRING_MODEL_PATH, () => ({ RecurringExpenseModel: RecurringExpenseModelMock }));

  jest.doMock(EXPENSE_CACHE_PATH, () => ({
    clearUserExpenseCache: jest.fn(async () => {}),
    setCache: jest.fn(async () => {}),
    getCache: jest.fn(async () => null),
  }));

  const app = require(APP_PATH);
  return { app };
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

describe("Expense read endpoints expose authoritative isRecurring", () => {
  it("filters owners and automatic entries before pagination, including stale flags", async () => {
    const occurrence = "64f1a2b3c4d5e6f7a8b9c0cd";
    const legacy = "64f1a2b3c4d5e6f7a8b9c0ce";
    const single = "64f1a2b3c4d5e6f7a8b9c0cf";
    const { app } = loadApp({
      expenses: [
        seedExpense({ isRecurring: false }),
        seedExpense({ _id: occurrence, recurringDefinitionId: "schedule", expenseDescription: "Edited" }),
        seedExpense({ _id: legacy, isRecurring: true, id: "a".repeat(64), expenseDescription: "Auto logged recurring expense" }),
        seedExpense({ _id: single, isRecurring: true, id: "manual", expenseDescription: "Auto logged recurring expense" }),
      ],
      recurringDefinitions: [
        { userId: USER_ID, expenseId: EXPENSE_ID },
        { userId: "another-user", expenseId: single },
      ],
    });
    const search = (filters) => request(app).get("/expense/search")
      .query({ startDate: "2026-01-01", endDate: "2026-01-31", ...filters })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`).expect(200);

    const first = await search({ isRecurring: true, limit: 2 });
    expect(first.body.data.map((e) => e._id).sort()).toEqual([occurrence, legacy]);
    expect(first.body.data.every((e) => e.isRecurring && e.isRecurringOccurrence)).toBe(true);
    expect(first.body.hasMore).toBe(true);
    const second = await search({ isRecurring: true, limit: 2, cursor: first.body.nextCursor });
    expect(second.body.data).toMatchObject([{ _id: EXPENSE_ID, isRecurring: true }]);
    expect(second.body.data[0]).not.toHaveProperty("isRecurringOccurrence");
    expect(second.body.hasMore).toBe(false);
    const once = await search({ isRecurring: false });
    expect(once.body.data).toMatchObject([{ _id: single, isRecurring: false }]);
    expect(once.body.data[0]).not.toHaveProperty("isRecurringOccurrence");
    const all = await search({});
    expect(all.body.data).toHaveLength(4);
    expect(all.body.data.filter((e) => e.isRecurringOccurrence).map((e) => e._id).sort()).toEqual([occurrence, legacy]);
  });

  it("GET /expense/search (getbycustom.js -> fetchExpenses.js) overrides a stale false mirror with the authoritative true", async () => {
    const { app } = loadApp({
      expenses: [seedExpense({ isRecurring: false })],
      recurringDefinitions: [{ userId: USER_ID, expenseId: EXPENSE_ID }],
    });

    const res = await request(app)
      .get("/expense/search")
      .query({ startDate: "2026-01-01", endDate: "2026-01-31" })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].isRecurring).toBe(true);
  });

  it("GET /expense/expense-edit-data (geteditexpense.js) overrides a stale true mirror with the authoritative false", async () => {
    const { app } = loadApp({
      expenses: [seedExpense({ isRecurring: true })],
      recurringDefinitions: [],
    });

    const res = await request(app)
      .get("/expense/expense-edit-data")
      .query({ expenseId: EXPENSE_ID })
      .set("Authorization", `Bearer ${signToken(USER_ID)}`);

    expect(res.status).toBe(200);
    expect(res.body.data.isRecurring).toBe(false);
  });
});
