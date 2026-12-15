"use strict";

const ORCHESTRATOR_PATH = "../Services/PrivacyServices/accountDeletionOrchestrator";
const TIER_A_STEPS_PATH = "../Services/PrivacyServices/accountDeletionTierASteps";
const TIER_B_STEPS_PATH = "../Services/PrivacyServices/accountDeletionTierBSteps";

function matchesFilter(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    const val = key in doc ? doc[key] : null;
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, opVal]) => {
        if (op === "$ne") return val !== opVal;
        if (op === "$gt") return val != null && val > opVal;
        if (op === "$lte") return val != null && new Date(val).getTime() <= new Date(opVal).getTime();
        throw new Error(`Unsupported operator ${op} in test fake store`);
      });
    }
    if (cond instanceof Date) return val instanceof Date && val.getTime() === cond.getTime();
    return val === cond;
  });
}

function makeCollection(seedDocs) {
  const docs = seedDocs.map((d) => ({ ...d }));
  return {
    _docs: docs,
    findOneAndUpdate: jest.fn(async (filter, update) => {
      const doc = docs.find((item) => matchesFilter(item, filter));
      if (!doc) return null;
      Object.assign(doc, update.$set);
      return { ...doc };
    }),
    findById: jest.fn((id) => {
      const query = {
        select: () => query,
        lean: async () => docs.find((doc) => doc._id === id) || null,
      };
      return query;
    }),
    deleteMany: jest.fn(async (filter = {}) => {
      const before = docs.length;
      for (let i = docs.length - 1; i >= 0; i--) {
        if (matchesFilter(docs[i], filter)) docs.splice(i, 1);
      }
      return { deletedCount: before - docs.length };
    }),
    deleteOne: jest.fn(async (filter = {}) => {
      const idx = docs.findIndex((d) => matchesFilter(d, filter));
      if (idx === -1) return { deletedCount: 0 };
      docs.splice(idx, 1);
      return { deletedCount: 1 };
    }),
    updateMany: jest.fn(async (filter = {}, update = {}) => {
      let count = 0;
      for (const doc of docs) {
        if (matchesFilter(doc, filter)) {
          if (update.$set) Object.assign(doc, update.$set);
          count += 1;
        }
      }
      return { matchedCount: count, modifiedCount: count };
    }),
    find: jest.fn((filter = {}) => {
      const matched = docs.filter((d) => matchesFilter(d, filter));
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn(async () => matched.map((d) => ({ ...d }))),
      };
      return query;
    }),
  };
}

const exportPath = (token, format = "csv") =>
  require("path").join(__dirname, "..", "generated-exports", `${token}.${format}`);
const tokenA = "a".repeat(48);
const tokenB = "b".repeat(48);

function seedDatabase() {
  const collections = {
    UserModel: makeCollection([
      { _id: "user-1", email: "u1@example.com", deletionRequestedAt: new Date("2026-09-01"), deletionScheduledPurgeAt: new Date("2026-09-15") },
      { _id: "user-2", email: "u2@example.com", deletionRequestedAt: null, deletionScheduledPurgeAt: null },
    ]),
    ImportSession: makeCollection([
      ...["previewing", "committing", "committed", "expired"].map((status) => ({
        _id: status, userId: "user-1", status, rows: [{ raw: ["2026-09-01", "Cafe", "125"] }],
      })),
      { _id: "other", userId: "user-2", status: "committed" },
    ]),
    ExportRequest: makeCollection([
      { _id: "export1", userId: "user-1", status: "ready", format: "csv", downloadToken: tokenA, filePath: exportPath(tokenA) },
      { _id: "export2", userId: "user-2", status: "ready", format: "csv", downloadToken: tokenB, filePath: exportPath(tokenB) },
    ]),
    NotificationPreference: makeCollection([{ userId: "user-1" }, { userId: "user-2" }]),
    SiaPreference: makeCollection([{ userId: "user-1" }, { userId: "user-2" }]),
    AiSummaryPreference: makeCollection([{ userId: "user-1" }, { userId: "user-2" }]),
    ExpenseModel: makeCollection([{ _id: "e1", userId: "user-1" }, { _id: "e2", userId: "user-2" }]),
    IncomeModel: makeCollection([{ _id: "i1", userId: "user-1" }, { _id: "i2", userId: "user-2" }]),
    BudgetModel: makeCollection([{ _id: "b1", userId: "user-1" }, { _id: "b2", userId: "user-2" }]),
    CategoryBudgetModel: makeCollection([{ _id: "cb1", userId: "user-1" }, { _id: "cb2", userId: "user-2" }]),
    MlFeedbackModel: makeCollection([
      { _id: "f1", userId: "user-1" },
      { _id: "f2", userId: "user-2" },
      { _id: "f3", userId: null },
    ]),
    MerchantCategoryRule: makeCollection([{ _id: "m1", userId: "user-1" }, { _id: "m2", userId: "user-2" }]),
    RecurringExpenseModel: makeCollection([{ _id: "r1", userId: "user-1" }, { _id: "r2", userId: "user-2" }]),
    ReceiptModel: makeCollection([
      { _id: "rc1", userId: "user-1", storageKey: "sk-rc1" },
      { _id: "rc2", userId: "user-2", storageKey: "sk-rc2" },
    ]),
    Notification: makeCollection([{ _id: "n1", userId: "user-1" }, { _id: "n2", userId: "user-2" }]),
    PendingSync: makeCollection([{ _id: "p1", user: "user-1" }, { _id: "p2", user: "user-2" }]),
    FinancialReport: makeCollection([{ _id: "fr1", user: "user-1" }, { _id: "fr2", user: "user-2" }]),
    SiaMessage: makeCollection([{ _id: "sm1", user: "user-1" }, { _id: "sm2", user: "user-2" }]),
    SiaSession: makeCollection([{ _id: "ss1", user: "user-1" }, { _id: "ss2", user: "user-2" }]),
    SiaRequest: makeCollection([{ _id: "sr1", user: "user-1" }, { _id: "sr2", user: "user-2" }]),
    RefreshSession: makeCollection([
      { _id: "rs1", userId: "user-1", revokedAt: null },
      { _id: "rs2", userId: "user-2", revokedAt: null },
    ]),
    DeviceToken: makeCollection([{ _id: "dt1", userId: "user-1" }, { _id: "dt2", userId: "user-2" }]),
  };
  return collections;
}

function loadPipeline(collections) {
  jest.resetModules();

  jest.doMock("../config/Schemas", () => ({
    ExpenseModel: collections.ExpenseModel,
    IncomeModel: collections.IncomeModel,
    BudgetModel: collections.BudgetModel,
    MlFeedbackModel: collections.MlFeedbackModel,
    UserModel: collections.UserModel,
  }));
  jest.doMock("../models/MerchantCategoryRule", () => collections.MerchantCategoryRule);
  jest.doMock("../models/RecurringExpense", () => ({ RecurringExpenseModel: collections.RecurringExpenseModel }));
  jest.doMock("../models/Report", () => collections.FinancialReport);
  jest.doMock("../models/PendingSync", () => collections.PendingSync);
  jest.doMock("../models/Notification", () => collections.Notification);
  jest.doMock("../models/SiaSession", () => collections.SiaSession);
  jest.doMock("../models/SiaMessage", () => collections.SiaMessage);
  jest.doMock("../models/SiaRequest", () => collections.SiaRequest);
  jest.doMock("../models/RefreshSession", () => collections.RefreshSession);
  jest.doMock("../models/DeviceToken", () => collections.DeviceToken);
  jest.doMock("../models/Receipt", () => collections.ReceiptModel);
  jest.doMock("../models/CategoryBudget", () => ({ CategoryBudgetModel: collections.CategoryBudgetModel }));
  jest.doMock("../models/ImportSession", () => collections.ImportSession);
  jest.doMock("../models/ExportRequest", () => collections.ExportRequest);
  jest.doMock("../models/NotificationPreference", () => collections.NotificationPreference);
  jest.doMock("../models/SiaPreference", () => collections.SiaPreference);
  jest.doMock("../models/AiSummaryPreference", () => collections.AiSummaryPreference);
  const unlink = jest.fn(async () => {});
  const deleteReceiptObject = jest.fn(async () => {});
  const runWithLease = jest.fn(async (_job, _ttl, fn) => {
    await fn(heldLease);
    return { ran: true };
  });
  jest.doMock("fs/promises", () => ({ unlink }));
  jest.doMock("../utils/jobLease", () => ({ runWithLease }));
  jest.doMock("../Services/ReceiptServices/receiptStorageAdapter", () => ({ deleteReceiptObject }));
  jest.doMock("../utils/expenseCache", () => ({ clearUserExpenseCache: jest.fn(async () => {}) }));
  jest.doMock("../cache/reportCache", () => ({ invalidate: jest.fn(async () => {}) }));

  jest.doMock("../Services/AuthServices/security.service", () => ({ emitAuthAuditEvent: jest.fn() }));
  const { cancelDeletion } = require("../Controllers/AuthControllers/accountDeletion");
  const { runAccountDeletionPurge } = require(ORCHESTRATOR_PATH);
  const { TIER_A_STEPS } = require(TIER_A_STEPS_PATH);
  const { TIER_B_STEPS } = require(TIER_B_STEPS_PATH);
  const steps = [...TIER_A_STEPS, ...TIER_B_STEPS];

  async function cancel() {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await cancelDeletion({ userId: "user-1" }, res);
    return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
  }
  return { runAccountDeletionPurge, steps, cancel, unlink, deleteReceiptObject, runWithLease };
}

const heldLease = { isHeld: () => true };

afterEach(() => {
  jest.resetModules();
  jest.restoreAllMocks();
});

describe("cancellation and the scheduled purge", () => {
  afterEach(() => jest.useRealTimers());

  test("a cancelled request from a stale batch cannot delete data or a replacement request", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-09-14"));
    const collections = seedDatabase();
    const { runAccountDeletionPurge, steps, cancel } = loadPipeline(collections);
    const user = collections.UserModel._docs[0];
    const stale = { ...user };
    expect(await cancel()).toMatchObject({ status: 200 });
    for (const reschedule of [false, true]) {
      if (reschedule) {
        user.deletionRequestedAt = new Date("2026-09-18");
        user.deletionScheduledPurgeAt = new Date("2026-10-02");
      }
      collections.UserModel.find.mockReturnValueOnce({
        select() { return this; },
        lean: async () => [stale],
      });
      const results = await runAccountDeletionPurge({ steps, lease: heldLease, now: new Date("2026-09-20") });
      expect(results).toEqual([]);
      expect(collections.ExpenseModel.deleteMany).not.toHaveBeenCalled();
      expect(collections.RefreshSession.updateMany).not.toHaveBeenCalled();
    }
  });

  test("at the deadline cancellation fails even before the worker starts", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-09-15"));
    const collections = seedDatabase();
    const { cancel } = loadPipeline(collections);
    expect(await cancel()).toMatchObject({ status: 409, body: { code: "DELETION_WINDOW_CLOSED" } });
    expect(collections.UserModel._docs[0].deletionRequestedAt).toBeTruthy();
  });

  test("once claimed, even a delayed pre-deadline cancellation cannot succeed", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-09-14"));
    const collections = seedDatabase();
    const { runAccountDeletionPurge, steps, cancel } = loadPipeline(collections);
    let response;
    const observe = { name: "observe", run: async () => { response = await cancel(); } };
    const results = await runAccountDeletionPurge({
      steps: [observe, ...steps], lease: heldLease, now: new Date("2026-09-15"),
    });
    expect(response).toMatchObject({ status: 409, body: { code: "DELETION_WINDOW_CLOSED" } });
    expect(results[0].ok).toBe(true);
  });
});

describe("account purge covers imported rows, generated files and preferences", () => {
  function scenario() {
    const db = seedDatabase();
    const pipeline = loadPipeline(db);
    const run = async () => (await pipeline.runAccountDeletionPurge({
      steps: pipeline.steps, lease: heldLease, now: new Date("2026-09-20"),
    }))[0];
    return { ...pipeline, db, run };
  }

  test("cleans every session state and only the selected user's files and preferences", async () => {
    const { db, run, unlink, deleteReceiptObject } = scenario();
    db.ExportRequest._docs.push(
      { _id: "sync", userId: "user-1", status: "ready", filePath: null },
      { _id: "waiting", userId: "user-1", status: "queued" },
      { _id: "expired", userId: "user-1", status: "expired" }
    );
    expect(await run()).toMatchObject({ ok: true });
    for (const model of [db.ImportSession, db.ExportRequest, db.NotificationPreference, db.SiaPreference, db.AiSummaryPreference]) {
      expect(model._docs.map((doc) => doc.userId)).toEqual(["user-2"]);
    }
    expect(unlink.mock.calls).toEqual([[exportPath(tokenA)]]);
    expect(deleteReceiptObject.mock.calls).toEqual([["sk-rc1"]]);
  });

  test("receipt storage failure preserves the pointer and user until the next run", async () => {
    const { db, run, deleteReceiptObject } = scenario();
    deleteReceiptObject.mockRejectedValueOnce(new Error("temporary storage error"));
    expect(await run()).toMatchObject({ ok: false, failedStep: "delete-receipts" });
    expect(db.UserModel._docs.some((doc) => doc._id === "user-1")).toBe(true);
    expect(db.ReceiptModel._docs[0].storageKey).toBe("sk-rc1");
    expect(await run()).toMatchObject({ ok: true });
    expect(deleteReceiptObject.mock.calls).toEqual([["sk-rc1"], ["sk-rc1"]]);
    expect(db.UserModel._docs.map((doc) => doc._id)).toEqual(["user-2"]);
  });

  test("file failure keeps export metadata and an already removed file is safe on retry", async () => {
    const { db, run, unlink } = scenario();
    unlink.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }))
      .mockRejectedValueOnce(Object.assign(new Error("already gone"), { code: "ENOENT" }));
    expect(await run()).toMatchObject({ ok: false, failedStep: "delete-export-requests" });
    expect(db.UserModel._docs).toHaveLength(2);
    expect(db.ExportRequest._docs[0].filePath).toBe(exportPath(tokenA));
    expect(await run()).toMatchObject({ ok: true });
    expect(unlink.mock.calls).toEqual([[exportPath(tokenA)], [exportPath(tokenA)]]);
    expect(db.ExportRequest._docs.map((doc) => doc.userId)).toEqual(["user-2"]);
  });

  test("a mismatched stored path cannot remove another export", async () => {
    const { db, run, unlink } = scenario();
    db.ExportRequest._docs[0].filePath = exportPath(tokenB);
    expect(await run()).toMatchObject({ ok: false, failedStep: "delete-export-requests" });
    expect(unlink).not.toHaveBeenCalled();
    expect(db.UserModel._docs).toHaveLength(2);
  });

  test("defers an active export and retries a crashed write using its generated filename", async () => {
    const { db, run, unlink, runWithLease } = scenario();
    Object.assign(db.ExportRequest._docs[0], { status: "processing", filePath: null, format: "json" });
    runWithLease.mockResolvedValueOnce({ ran: false });
    expect(await run()).toMatchObject({ ok: false, failedStep: "delete-export-requests" });
    expect(runWithLease.mock.calls[0][0]).toBe("exportGeneration");
    expect(db.ExportRequest._docs).toHaveLength(2);
    expect(unlink).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({ ok: true });
    expect(unlink.mock.calls).toEqual([[exportPath(tokenA, "json")]]);
  });
});

describe("PRV-001-T07 reconciliation -- a clean successful run", () => {
  test("purges every Tier A + Tier B collection for the eligible user, leaves every other user's data and the orphan intact", async () => {
    const collections = seedDatabase();
    const { runAccountDeletionPurge, steps } = loadPipeline(collections);

    const results = await runAccountDeletionPurge({ steps, lease: heldLease, now: new Date("2026-09-20") });

    expect(results).toEqual([{ userId: "user-1", ok: true, completed: steps.map((s) => s.name), failedStep: null, error: null }]);

    const deleteBasedCollections = { ...collections };
    delete deleteBasedCollections.RefreshSession;
    for (const col of Object.values(deleteBasedCollections)) {
      const stillOwnedByUser1 = col._docs.some((d) => d.userId === "user-1" || d.user === "user-1" || d._id === "user-1");
      expect(stillOwnedByUser1).toBe(false);
    }

    expect(collections.ExpenseModel._docs.find((d) => d._id === "e2")).toBeDefined();
    expect(collections.UserModel._docs.find((d) => d._id === "user-2")).toBeDefined();
    expect(collections.RefreshSession._docs.find((d) => d._id === "rs2")).toMatchObject({ revokedAt: null });
    expect(collections.DeviceToken._docs.find((d) => d._id === "dt2")).toBeDefined();

    // Feedback with no user ID must survive deletion.
    expect(collections.MlFeedbackModel._docs.map((d) => d._id)).toEqual(["f2", "f3"]);

    const rs1 = collections.RefreshSession._docs.find((d) => d._id === "rs1");
    expect(rs1).toBeDefined();
    expect(rs1.revokedAt).not.toBeNull();
    expect(collections.DeviceToken._docs.find((d) => d._id === "dt1")).toBeUndefined();
  });

  test("a user not yet past their grace period, or with no pending deletion, is never touched", async () => {
    const collections = seedDatabase();
    collections.UserModel._docs[1].deletionRequestedAt = new Date("2026-09-19");
    collections.UserModel._docs[1].deletionScheduledPurgeAt = new Date("2026-10-03");
    const { runAccountDeletionPurge, steps } = loadPipeline(collections);

    const results = await runAccountDeletionPurge({ steps, lease: heldLease, now: new Date("2026-09-20") });

    expect(results.map((r) => r.userId)).toEqual(["user-1"]);
    expect(collections.ExpenseModel._docs.find((d) => d._id === "e2")).toBeDefined();
  });
});

describe("PRV-001-T07 recovery -- a crash mid-run is safely resumed", () => {
  test("a step that throws leaves earlier steps' deletions in place, later steps untouched, and the user still eligible; a second cycle finishes the job", async () => {
    const collections = seedDatabase();
    const { runAccountDeletionPurge, steps } = loadPipeline(collections);

    // Simulate a crash partway through cleanup.
    const failingIndex = steps.findIndex((s) => s.name === "delete-notifications");
    expect(failingIndex).toBeGreaterThan(0);
    expect(failingIndex).toBeLessThan(steps.length - 1);
    const originalRun = steps[failingIndex].run;
    let shouldFail = true;
    steps[failingIndex] = {
      ...steps[failingIndex],
      run: async (userId) => {
        if (shouldFail) throw new Error("simulated crash");
        return originalRun(userId);
      },
    };

    const firstRun = await runAccountDeletionPurge({ steps, lease: heldLease, now: new Date("2026-09-20") });
    expect(firstRun).toEqual([{
      userId: "user-1",
      ok: false,
      completed: steps.slice(0, failingIndex).map((s) => s.name),
      failedStep: "delete-notifications",
      error: "simulated crash",
    }]);

    const rs1AfterCrash = collections.RefreshSession._docs.find((d) => d._id === "rs1");
    expect(rs1AfterCrash).toBeDefined();
    expect(rs1AfterCrash.revokedAt).not.toBeNull();
    expect(collections.DeviceToken._docs.find((d) => d._id === "dt1")).toBeUndefined();
    expect(collections.Notification._docs.find((d) => d._id === "n1")).toBeDefined();
    expect(collections.UserModel._docs.find((d) => d._id === "user-1")).toBeDefined();

    shouldFail = false;
    const secondRun = await runAccountDeletionPurge({ steps, lease: heldLease, now: new Date("2026-09-21") });
    expect(secondRun).toEqual([{ userId: "user-1", ok: true, completed: steps.map((s) => s.name), failedStep: null, error: null }]);

    const deleteBasedCollectionsAfter = { ...collections };
    delete deleteBasedCollectionsAfter.RefreshSession;
    for (const col of Object.values(deleteBasedCollectionsAfter)) {
      expect(col._docs.some((d) => d.userId === "user-1" || d.user === "user-1")).toBe(false);
    }
    const rs1Final = collections.RefreshSession._docs.find((d) => d._id === "rs1");
    expect(rs1Final).toBeDefined();
    expect(rs1Final.revokedAt).not.toBeNull();
    expect(collections.UserModel._docs.find((d) => d._id === "user-1")).toBeUndefined();
    expect(collections.MlFeedbackModel._docs.map((d) => d._id).sort()).toEqual(["f2", "f3"]);
  });
});

describe("PRV-001-T07 audit -- per-user result reporting is accurate across a batch", () => {
  test("onUserResult fires once per user with the real completed-step list", async () => {
    const collections = seedDatabase();
    collections.UserModel._docs.push({
      _id: "user-3",
      email: "u3@example.com",
      deletionRequestedAt: new Date("2026-09-01"),
      deletionScheduledPurgeAt: new Date("2026-09-10"),
    });
    const { runAccountDeletionPurge, steps } = loadPipeline(collections);

    const onUserResult = jest.fn();
    await runAccountDeletionPurge({ steps, lease: heldLease, now: new Date("2026-09-20"), onUserResult });

    expect(onUserResult).toHaveBeenCalledTimes(2);
    const userIds = onUserResult.mock.calls.map((call) => call[0]).sort();
    expect(userIds).toEqual(["user-1", "user-3"]);
    for (const call of onUserResult.mock.calls) {
      expect(call[1]).toMatchObject({ ok: true, completed: steps.map((s) => s.name) });
    }
  });
});
