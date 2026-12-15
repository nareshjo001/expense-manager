"use strict";

const jwt = require("jsonwebtoken");
const request = require("supertest");

const SCHEMAS_PATH = "../config/Schemas";
const SYNC_RECOVERY_SERVICE_PATH = "../Services/syncRecoveryService";
const EXPENSE_CACHE_PATH = "../utils/expenseCache";
const RECURRING_MODEL_PATH = "../models/RecurringExpense";
const APP_PATH = "../app";

const TEST_JWT_SECRET = "expense-ml-outcome-tracking-route-test-secret";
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
    { email: "expense-ml-outcome-tracking-route-test@example.test", _id: userId },
    TEST_JWT_SECRET
  );
}

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0bb";

const SYNCHRONIZED_RESULT = {
  status: "synchronized",
  budget: "synchronized",
  report: "synchronized",
  recoveryPending: false,
};

function makeExpenseModel() {
  const store = new Map();
  let idCounter = 0;

  function ExpenseModelMock(doc) {
    Object.assign(this, doc);
    if (this.expenseDate !== undefined) {
      this.expenseDate = new Date(this.expenseDate);
    }

    this.save = async function () {
      await ExpenseModelMock.beforeInsert();
      const key = `${this.userId}:${this.id}`;
      if (store.has(key)) {
        const err = new Error(
          `E11000 duplicate key error collection: test.expenses index: userId_1_id_1 dup key: { userId: "${this.userId}", id: "${this.id}" }`
        );
        err.code = 11000;
        err.name = "MongoServerError";
        err.keyPattern = { userId: 1, id: 1 };
        err.keyValue = { userId: this.userId, id: this.id };
        throw err;
      }
      this._id = `expense-doc-${++idCounter}`;
      store.set(key, { ...this });
      await ExpenseModelMock.afterInsert();
      return this;
    };
  }

  ExpenseModelMock.findOne = (query) => {
    const resolve = async () => {
      const key = `${query.userId}:${query.id}`;
      const doc = store.get(key);
      return doc ? { ...doc } : null;
    };
    return {
      lean: resolve,
      then: (onFulfilled, onRejected) => resolve().then(onFulfilled, onRejected),
    };
  };

  ExpenseModelMock.beforeInsert = jest.fn();
  ExpenseModelMock.afterInsert = jest.fn();
  ExpenseModelMock.__store = store;
  return ExpenseModelMock;
}

function loadApp() {
  jest.resetModules();

  const findByIdMock = jest.fn(async (id) => ({ _id: id }));
  const ExpenseModelMock = makeExpenseModel();

  const mlFeedbackDocs = [];
  const mlFeedbackSaveMock = jest.fn(async function () {
    if (this._id && mlFeedbackDocs.some(row => row._id === this._id)) {
      throw Object.assign(new Error("duplicate feedback"), { code: 11000, keyPattern: { _id: 1 } });
    }
    mlFeedbackDocs.push(this);
  });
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

  const synchronizeAfterMutationMock = jest.fn(async () => SYNCHRONIZED_RESULT);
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

  const app = require(APP_PATH);
  return { app, ExpenseModelMock, mlFeedbackDocs, mlFeedbackSaveMock, reserveMock, synchronizeAfterMutationMock };
}

const validAddPayload = (overrides = {}) => ({
  id: "add-1",
  expenseName: "Coffee",
  expenseCategory: "Food",
  expenseAmount: 5.5,
  expenseDate: "2026-01-15",
  expenseDescription: "Morning coffee",
  ...overrides,
});

const postAdd = (app, userId, payload) =>
  request(app)
    .post("/expense/add-expense")
    .set("Authorization", `Bearer ${signToken(userId)}`)
    .send(payload);

describe("Expense feedback and retries", () => {
  const correction = validAddPayload({ mlPredictedCategory: "Travel", mlConfidence: 0.8 });

  it.each(["reservation", "insert"])("a failed %s produces no feedback, even when followed by retries", async (failure) => {
    const { app, ExpenseModelMock, mlFeedbackDocs, reserveMock } = loadApp();
    const fail = failure === "reservation" ? reserveMock : ExpenseModelMock.beforeInsert;
    fail.mockRejectedValueOnce(new Error("write unavailable"));
    const submit = () => postAdd(app, USER_ID, correction);

    expect((await submit()).status).toBe(500);
    expect(ExpenseModelMock.__store.size).toBe(0);
    expect(mlFeedbackDocs).toHaveLength(0);

    const saved = await submit();
    expect(saved.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0]).toMatchObject({
      expenseId: saved.body.data._id, userId: USER_ID, status: "pending", corrected: true,
    });
    mlFeedbackDocs[0].status = "trained";
    expect((await submit()).body.replayed).toBe(true);
    expect(ExpenseModelMock.__store.size).toBe(1);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].status).toBe("trained");
  }, 90000);

  it("recovers a lost expense acknowledgement only after finding the committed row", async () => {
    const { app, ExpenseModelMock, mlFeedbackDocs } = loadApp();
    ExpenseModelMock.afterInsert.mockRejectedValueOnce(new Error("acknowledgement lost"));
    expect((await postAdd(app, USER_ID, correction)).status).toBe(500);
    expect(ExpenseModelMock.__store.size).toBe(1);
    expect(mlFeedbackDocs).toHaveLength(0);

    const retry = await postAdd(app, USER_ID, { ...correction, mlPredictedCategory: "Food" });
    expect(retry.body.replayed).toBe(true);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0]).toMatchObject({
      expenseId: retry.body.data._id, predictedCategory: "Travel", actualCategory: "Food", status: "pending",
    });
  }, 90000);

  it("keeps a saved expense successful when feedback fails and recovers on replay", async () => {
    const { app, ExpenseModelMock, mlFeedbackDocs, mlFeedbackSaveMock, synchronizeAfterMutationMock } = loadApp();
    mlFeedbackSaveMock.mockRejectedValueOnce(new Error("feedback unavailable"));
    const first = await postAdd(app, USER_ID, correction);
    expect(first.status).toBe(201);
    expect(synchronizeAfterMutationMock).toHaveBeenCalledTimes(1);
    expect(mlFeedbackDocs).toHaveLength(0);
    expect((await postAdd(app, USER_ID, correction)).body.replayed).toBe(true);
    expect(ExpenseModelMock.__store.size).toBe(1);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].expenseId).toBe(first.body.data._id);
  }, 90000);

  it.each([
    ["Food", 201],
    ["Travel", 409],
  ])("concurrent submissions with second category %s record only the winner", async (category, expectedStatus) => {
    const { app, ExpenseModelMock, mlFeedbackDocs } = loadApp();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    ExpenseModelMock.beforeInsert.mockImplementationOnce(() => gate).mockImplementationOnce(() => release());
    const responses = await Promise.all([
      postAdd(app, USER_ID, correction),
      postAdd(app, USER_ID, { ...correction, expenseCategory: category }),
    ]);
    expect(responses.map(r => r.status).sort()).toEqual([201, expectedStatus]);
    const winner = responses.find(r => r.status === 201).body.data;
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0]).toMatchObject({
      expenseId: winner._id, actualCategory: winner.expenseCategory,
      status: winner.expenseCategory === "Travel" ? null : "pending",
    });
  }, 90000);

  it("ignores a missing confidence and does not accept a client-supplied replay marker", async () => {
    const { app, mlFeedbackDocs } = loadApp();
    const first = await postAdd(app, USER_ID, { ...correction, mlConfidence: undefined, mlFeedbackExpected: true });
    expect(first.status).toBe(201);
    expect((await postAdd(app, USER_ID, correction)).body.replayed).toBe(true);
    expect(mlFeedbackDocs).toHaveLength(0);
  }, 90000);

  it("does not invent feedback from a replay of a legacy expense", async () => {
    const { app, ExpenseModelMock, mlFeedbackDocs } = loadApp();
    ExpenseModelMock.__store.set(`${USER_ID}:${correction.id}`, { ...correction, userId: USER_ID, _id: "old" });
    expect((await postAdd(app, USER_ID, correction)).body.replayed).toBe(true);
    expect(mlFeedbackDocs).toHaveLength(0);
  }, 90000);
});

describe("ML-003-T05: POST /expense/add-expense records viewed/accepted/corrected/abstained outcomes", () => {
  it("committed prediction, kept -> outcome 'accepted', abstained false, corrected false", async () => {
    const { app, mlFeedbackDocs } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-accepted-1",
        expenseCategory: "Food",
        mlPredictedCategory: "Food",
        mlConfidence: 0.95,
        mlAbstained: false,
      })
    );

    expect(res.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].abstained).toBe(false);
    expect(mlFeedbackDocs[0].corrected).toBe(false);
    expect(mlFeedbackDocs[0].outcome).toBe("accepted");
    expect(mlFeedbackDocs[0].status).toBeNull();
  }, 90000);

  it("committed prediction, overridden -> outcome 'corrected'", async () => {
    const { app, mlFeedbackDocs } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-corrected-1",
        expenseCategory: "Transport",
        mlPredictedCategory: "Food",
        mlConfidence: 0.7,
        mlAbstained: false,
      })
    );

    expect(res.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].abstained).toBe(false);
    expect(mlFeedbackDocs[0].corrected).toBe(true);
    expect(mlFeedbackDocs[0].outcome).toBe("corrected");
    expect(mlFeedbackDocs[0].status).toBe("pending");
  }, 90000);

  it("abstained suggestion, used as submitted -> outcome 'viewed'", async () => {
    const { app, mlFeedbackDocs } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-viewed-1",
        expenseCategory: "Personal Care",
        mlPredictedCategory: "Personal Care",
        mlConfidence: 0.62,
        mlAbstained: true,
      })
    );

    expect(res.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].abstained).toBe(true);
    expect(mlFeedbackDocs[0].corrected).toBe(false);
    expect(mlFeedbackDocs[0].outcome).toBe("viewed");
    expect(mlFeedbackDocs[0].status).toBeNull();
  }, 90000);

  it("abstained suggestion, overridden by the user's own choice -> outcome 'abstained'", async () => {
    const { app, mlFeedbackDocs } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-abstained-1",
        expenseCategory: "Travel",
        mlPredictedCategory: "Personal Care",
        mlConfidence: 0.62,
        mlAbstained: true,
      })
    );

    expect(res.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].abstained).toBe(true);
    expect(mlFeedbackDocs[0].corrected).toBe(true);
    expect(mlFeedbackDocs[0].outcome).toBe("abstained");
    expect(mlFeedbackDocs[0].status).toBe("pending");
  }, 90000);

  it("a legacy client that omits mlAbstained entirely is treated as a committed (non-abstained) prediction", async () => {
    const { app, mlFeedbackDocs } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-legacy-1",
        expenseCategory: "Food",
        mlPredictedCategory: "Food",
        mlConfidence: 0.95,
      })
    );

    expect(res.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(1);
    expect(mlFeedbackDocs[0].abstained).toBe(false);
    expect(mlFeedbackDocs[0].outcome).toBe("accepted");
  }, 90000);

  it("persists the mirrored wasMlAbstained flag on the expense document itself", async () => {
    const { app, ExpenseModelMock } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-wasmlabstained-1",
        expenseCategory: "Travel",
        mlPredictedCategory: "Personal Care",
        mlConfidence: 0.62,
        mlAbstained: true,
      })
    );

    expect(res.status).toBe(201);
    const stored = ExpenseModelMock.__store.get(`${USER_ID}:outcome-wasmlabstained-1`);
    expect(stored.wasMlAbstained).toBe(true);
  }, 90000);

  it("rejects a non-boolean mlAbstained with a controlled 400, never a 500", async () => {
    const { app } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-invalid-1",
        mlAbstained: "not-a-boolean",
      })
    );

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.errorCode).toBe("INVALID_ML_ABSTAINED");
  }, 90000);

  it("no prediction at all -> no MlFeedbackModel document is created, regardless of mlAbstained", async () => {
    const { app, mlFeedbackDocs } = loadApp();

    const res = await postAdd(
      app,
      USER_ID,
      validAddPayload({
        id: "outcome-no-prediction-1",
        mlAbstained: true,
      })
    );

    expect(res.status).toBe(201);
    expect(mlFeedbackDocs).toHaveLength(0);
  }, 90000);
});
